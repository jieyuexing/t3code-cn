import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { makeScheduledOwnerCheckCn } from "../scheduledTasks/scheduledRecovery.cn.ts";
import { planUsageLimitFailoverCn } from "../mcp/dispatchBalancer.cn.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { routineSpan } from "@t3tools/shared/observability";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providerRegistryOpt = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const projectServiceOpt = yield* Effect.serviceOption(ProjectService.ProjectService);
  const serverConfigOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const scheduledOwns = yield* makeScheduledOwnerCheckCn;
  const due = DueHint.make();
  const tryUsageLimitFailover = (
    threadId: ProjectionStore.ProjectionLimitRecoveryCandidate["id"],
    commandId: CommandId,
    recovery: NonNullable<
      Extract<
        ReturnType<typeof limitRecoveryCommand>,
        { readonly type: "thread.metadata.update" }
      >["limitRecovery"]
    >,
    nowMs: number,
  ) => {
    if (Option.isNone(providerRegistryOpt)) return Effect.succeed(false);
    return Effect.gen(function* () {
      const projection = yield* orchestrator.getThreadRecords(threadId, ["messages"], {
        messageRoles: ["user"],
      });
      const providers = yield* providerRegistryOpt.value.getProviders;
      const failover = yield* planUsageLimitFailoverCn({
        thread: projection.thread,
        providers,
        resetAt: recovery.resetAt,
        threadMessageTexts: projection.messages.map((message) => message.text),
        threadManagement: threads,
        projects: Option.getOrUndefined(projectServiceOpt),
        stateDir: Option.isSome(serverConfigOpt) ? serverConfigOpt.value.stateDir : undefined,
        nowMs,
      });
      if (failover === null) return false;
      const waitLabel =
        failover.resetWaitMinutes !== null
          ? `约 ${Number((failover.resetWaitMinutes / 60).toFixed(1))} 小时`
          : "较长时间";
      // 单条原子 message.dispatch 同时切换 modelSelection 并立即续跑：
      // 既避开 Orchestrator 对 usageLimitContinuationOfRunId 的同实例/已到期门禁，也杜绝两步拆分的状态撕裂。
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${commandId}:failover-resume`),
        messageId: MessageId.make(`${commandId}:failover-resume`),
        threadId,
        modelSelection: failover.modelSelection,
        text:
          `原模型 ${failover.fromSelection.instanceId}/${failover.fromSelection.model} 触发限流（重置等待${waitLabel}），` +
          `已自动切换至 ${failover.modelSelection.instanceId}/${failover.modelSelection.model}，请继续上一轮未尽工作。`,
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
      });
      return true;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("orchestration-v2.limit-recovery.failover-failed-open", {
          threadId,
          cause,
        }).pipe(Effect.as(false)),
      ),
    );
  };
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
    });
    let acted = false;
    for (const thread of candidates) {
      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
      );
      if (command === null) continue;
      yield* Effect.gen(function* () {
        if (yield* scheduledOwns(thread)) return;
        acted = true;
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          const failedOver = preferences.autoResumeLimitedThreads
            ? yield* tryUsageLimitFailover(
                thread.id,
                command.commandId,
                command.limitRecovery,
                nowMs,
              )
            : false;
          if (!failedOver) {
            yield* orchestrator.autoArmLimitRecovery({
              commandId: command.commandId,
              threadId: thread.id,
              limitRecovery: command.limitRecovery,
            });
          }
        } else {
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, wakeAt ?? Infinity, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
