import {
  CommandId,
  MessageId,
  type ScheduledTaskId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  scheduledTaskThreadMode,
  type ScheduledTask,
  type ScheduledTaskError,
} from "@t3tools/contracts/scheduledTask";
import {
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import {
  isDispatchBalancerEnabledCn,
  planScheduledFailoverCn,
} from "../mcp/dispatchBalancer.cn.ts";
import { OrchestratorDispatchError } from "../orchestration-v2/Orchestrator.ts";
import { ThreadLaunchError } from "../orchestration-v2/ThreadLaunchService.ts";
import type { ProjectionLimitRecoveryCandidate } from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { isScheduledFailureEchoCn, isScheduledProviderFailureCn } from "./scheduledFailover.cn.ts";

const isDisabled = Schema.is(ThreadManagement.ThreadManagementProviderInstanceDisabledError);
const isLaunchError = Schema.is(ThreadLaunchError);
const isDispatchError = Schema.is(OrchestratorDispatchError);

export function scheduledFailureCn(
  failure: OrchestrationV2ProviderFailure,
  driver?: string,
): boolean {
  if (failure.class === "usage_limit") return true;
  if (failure.code === "NOT_FOUND") {
    return (
      driver === "antigravity" &&
      failure.class === "provider_error" &&
      failure.message === "Requested entity was not found." &&
      failure.retryable === false
    );
  }
  if (failure.class === "permission_error" || failure.class === "transport_error") return false;
  return (
    isScheduledProviderFailureCn(failure.code ?? "") ||
    isScheduledProviderFailureCn(failure.message)
  );
}

// 定时与手动触发共用同一套回执。Webhook 的重放归投递窗口管理。
const scheduledAttemptCn = (id: string) =>
  /^(scheduled-task-message:.*:\d+:(?:scheduled|manual))(?::retry:(\d+))?$/.exec(id);

export function safeToReplayCn(
  run: OrchestrationV2Run,
  failure: OrchestrationV2ProviderFailure,
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  driver?: string,
): boolean {
  if (
    run.restartContinuationOfRunId ||
    run.manualContinuationOfRunId ||
    run.usageLimitContinuationOfRunId
  )
    return false;
  return (
    items.some(
      (item) => item.type === "error" && item.nodeId === run.rootNodeId && item.status === "failed",
    ) &&
    items.every((item) => {
      if (item.runId !== run.id) return false;
      switch (item.type) {
        case "user_message":
          return item.messageId === run.userMessageId;
        case "command_execution":
          return (
            item.input === "Preparing workspace" &&
            item.nativeItemRef === null &&
            item.providerTurnId === null &&
            item.status === "completed"
          );
        case "assistant_message":
          return (
            !item.streaming &&
            !item.textOmitted &&
            !item.attachments?.length &&
            isScheduledFailureEchoCn(item.text, failure, driver)
          );
        case "checkpoint":
          return !item.filesOmitted && !item.files.length && !item.filesTotal?.count;
        case "error":
          return item.nodeId === run.rootNodeId && scheduledFailureCn(item.failure, driver);
        case "system_notice":
        case "handoff":
          return true;
        default:
          return false;
      }
    })
  );
}

const recoveryContext = Effect.gen(function* () {
  const providerRegistryOpt = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const serverConfig = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const stateDir = Option.getOrUndefined(serverConfig)?.stateDir;
  const threadManagement = yield* ThreadManagement.ThreadManagementService;
  const enabled = () => Option.isSome(providerRegistryOpt) && isDispatchBalancerEnabledCn(stateDir);
  return { providerRegistryOpt, stateDir, threadManagement, enabled };
});

// 定时服务独占这一轮的接管和告警，不能同时自动换号或在额度重置后重放。
export const makeScheduledOwnerCheckCn = Effect.gen(function* () {
  const { threadManagement, enabled } = yield* recoveryContext;
  return Effect.fnUntraced(function* (thread: ProjectionLimitRecoveryCandidate) {
    if (!thread.latestRunId || !enabled()) return false;
    const { runs, messages } = yield* threadManagement.getThreadRecords(
      thread.id,
      ["runs", "messages"],
      {
        runIds: [thread.latestRunId],
        messageRunIds: [thread.latestRunId],
        messageRoles: ["user"],
      },
    );
    return messages.some(
      (message) =>
        message.id === runs[0]?.userMessageId &&
        message.scheduledTaskId &&
        scheduledAttemptCn(message.id),
    );
  });
});

export const makeScheduledRecoveryCn = Effect.fnUntraced(function* (
  findTask: (id: ScheduledTaskId) => Effect.Effect<ScheduledTask | null, ScheduledTaskError>,
  notifyChanged: Effect.Effect<void>,
) {
  const sql = yield* SqlClient.SqlClient;
  const projects = yield* Effect.serviceOption(ProjectService.ProjectService);
  const { threadManagement, providerRegistryOpt, stateDir, enabled } = yield* recoveryContext;

  const recoverScheduledRun = Effect.fn("ScheduledTaskService.recoverScheduledRun")(function* (
    taskId: ScheduledTaskId,
    startedAtIso: string,
    threadId: ThreadId,
    messageId: MessageId,
    run: OrchestrationV2Run,
    failure: OrchestrationV2ProviderFailure,
  ) {
    const attempt = scheduledAttemptCn(messageId);
    const root = attempt?.[1];
    if (!root || Option.isNone(providerRegistryOpt)) return null;
    if (failure.code !== "NOT_FOUND" && !scheduledFailureCn(failure)) return null;
    const providers = yield* providerRegistryOpt.value.getProviders;
    const providerThread = run.providerThreadId
      ? (yield* threadManagement.getThreadRecords(threadId, ["providerThreads"], {
          providerThreadIds: [run.providerThreadId],
        })).providerThreads.find(
          (provider) =>
            provider.id === run.providerThreadId &&
            provider.providerInstanceId === run.providerInstanceId,
        )
      : undefined;
    const driver =
      providerThread?.driver ??
      providers.find((provider) => provider.instanceId === run.providerInstanceId)?.driver;
    if (!scheduledFailureCn(failure, driver)) return null;
    const index = Number(attempt[2] ?? 0);
    const nextId = MessageId.make(`${root}:retry:${index + 1}`);
    const review = "请先核对本轮进度，再重新启用定时任务。";
    const { messages, turnItems, thread } = yield* threadManagement.getThreadRecords(
      threadId,
      ["messages", "turnItems"],
      { messageRoles: ["user"], turnItemRunId: run.id },
    );
    // 命令已经提交但尚未更换观察目标时重启，先认领已落库的替补，不再选人或发送。
    if (messages.some((m) => m.id === nextId && m.scheduledTaskId === taskId)) {
      return { nextId };
    }
    const task = yield* findTask(taskId);
    if (!task?.enabled || task.schedule.type === "webhook") return null;
    const original = messages.find((m) => m.id === root && m.scheduledTaskId === taskId);
    if (
      !original ||
      original.text !== task.prompt ||
      run.userMessageId !== messageId ||
      (task.threadId !== null && task.threadId !== threadId) ||
      !safeToReplayCn(run, failure, turnItems, driver)
    )
      return { warning: review };
    const attempts = messages.filter(
      (m) => m.scheduledTaskId === taskId && scheduledAttemptCn(m.id)?.[1] === root,
    );
    const ids = attempts.flatMap((m) => (m.runId === null ? [] : [m.runId]));
    if (ids.length !== index + 1) return { warning: review };
    const { runs } = yield* threadManagement.getThreadRecords(threadId, ["runs"], {
      runIds: ids,
    });
    const first = runs.find((candidate) => candidate.id === original.runId);
    if (
      !first ||
      runs.length !== ids.length ||
      runs.some((candidate) => candidate.status !== "failed")
    ) {
      return { warning: review };
    }
    const plan = yield* planScheduledFailoverCn({
      thread: { ...thread, modelSelection: first.modelSelection },
      excludedInstanceIds: runs.map((candidate) => candidate.modelSelection.instanceId),
      messageText: original.text,
      threadMessageTexts:
        first.freshContext || scheduledTaskThreadMode(task) === "fresh_session"
          ? [original.text]
          : messages.map((message) => message.text),
      providers,
      projects: Option.getOrUndefined(projects),
      threadManagement,
      stateDir,
    });
    if (!plan) return { warning: "没有可用的合格替补，请确认模型可用后重新启用定时任务。" };
    const latest = yield* threadManagement.getThreadShell(threadId);
    if (
      latest?.latestRunId !== run.id ||
      latest.activeRunId !== null ||
      latest.archivedAt !== null ||
      latest.pendingRuntimeRequest !== null ||
      latest.settledOverride === "settled" ||
      latest.modelSelection.instanceId !== run.modelSelection.instanceId ||
      latest.modelSelection.model !== run.modelSelection.model
    )
      return { warning: review };
    const [owned] = yield* sql`SELECT 1 FROM scheduled_tasks
      WHERE task_id = ${taskId} AND last_run_at = ${startedAtIso} AND enabled = 1
        AND prompt = ${original.text} AND thread_id IS ${task.threadId}
        AND pending_outcome_message_id = ${messageId}`;
    if (!owned) return null;
    const sent = yield* Effect.result(
      threadManagement.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(nextId),
        messageId: nextId,
        threadId,
        scheduledTaskId: taskId,
        text: original.text,
        attachments: [],
        modelSelection: plan.modelSelection,
        ...(first.freshContext ? { freshContext: true } : {}),
        createdBy: original.createdBy,
        creationSource: original.creationSource,
        dispatchMode: { type: "start_immediately" },
      }),
    );
    if (
      Result.isFailure(sent) &&
      !(yield* threadManagement.hasAcceptedReceipt(CommandId.make(nextId)))
    ) {
      return { warning: review };
    }
    return { nextId };
  });

  const recover = Effect.fn("ScheduledTaskService.recoverOutcome")(function* (
    taskId: ScheduledTaskId,
    startedAtIso: string,
    run: OrchestrationV2Run,
    messageId: MessageId,
    failure: OrchestrationV2ProviderFailure,
  ) {
    if (!scheduledAttemptCn(messageId) || !enabled()) return null;
    const threadId = run.threadId;
    const recovery = yield* recoverScheduledRun(
      taskId,
      startedAtIso,
      threadId,
      messageId,
      run,
      failure,
    ).pipe(
      Effect.orElseSucceed(() => ({
        warning: "无法核实本轮进度，请核对后重新启用定时任务。",
      })),
    );
    if (recovery === null) return null;
    if ("nextId" in recovery) {
      const moved = yield* sql`UPDATE scheduled_tasks
        SET pending_outcome_message_id = ${recovery.nextId}, last_run_queued = 0,
          last_run_status = 'succeeded', last_run_error = NULL
        WHERE task_id = ${taskId} AND last_run_at = ${startedAtIso}
          AND pending_outcome_message_id = ${messageId} RETURNING task_id`;
      if (!moved.length) return { nextId: undefined };
      yield* notifyChanged;
      return recovery;
    }
    const paused = yield* sql`UPDATE scheduled_tasks
      SET enabled = 0, next_run_at = NULL, last_run_status = 'failed',
        last_run_error = ${`已暂停。${recovery.warning} ${failure.message}`}, last_run_queued = 0,
        pending_outcome_thread_id = NULL, pending_outcome_message_id = NULL,
        updated_at = ${DateTime.formatIso(yield* DateTime.now)}
      WHERE task_id = ${taskId} AND last_run_at = ${startedAtIso}
        AND pending_outcome_message_id = ${messageId} RETURNING task_id`;
    if (paused.length) yield* notifyChanged;
    return { nextId: undefined };
  });

  // 首轮失败到替补接收之间，原消息仍是观察目标，必须与 markRunning 的写入一起检查。
  const startGuard = (timed: boolean) =>
    enabled()
      ? sql`${timed ? sql`AND enabled = 1` : sql``} AND (pending_outcome_message_id IS NULL OR (
      pending_outcome_message_id NOT GLOB 'scheduled-task-message:*:retry:[0-9]*'
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_messages m
        JOIN orchestration_v2_projection_runs r ON r.run_id = m.run_id
        WHERE m.message_id = scheduled_tasks.pending_outcome_message_id
          AND r.status = 'failed'
      )))`
      : sql``;
  const holds = (id: MessageId | null) => id !== null && scheduledAttemptCn(id)?.[2] !== undefined;
  // 派发前明确拒绝且写库无接收回执时才暂停。未知错误沿用原处理，不重放。
  const providerRefused = (commandId: CommandId, cause: Cause.Cause<unknown>) => {
    if (!enabled()) return false;
    const failure = Option.getOrUndefined(Cause.findErrorOption(cause));
    if (!isDisabled(failure)) {
      const direct =
        (isLaunchError(failure) &&
          (failure.operation === "create-thread" || failure.operation === "dispatch-message")) ||
        (isDispatchError(failure) &&
          (failure.commandType === "message.dispatch" || failure.commandType === "thread.create"));
      if (
        !direct ||
        failure.commandId !== commandId ||
        typeof failure.cause !== "string" ||
        !isScheduledProviderFailureCn(failure.cause)
      )
        return false;
    }
    return true;
  };
  const unaccepted = (commandId: CommandId) =>
    sql`SELECT 1 FROM orchestration_command_receipts
      WHERE command_id = ${commandId} AND status = 'accepted'`.pipe(
      Effect.map((rows) => rows.length === 0),
      Effect.orElseSucceed(() => false),
    );
  return { recover, startGuard, holds, providerRefused, unaccepted };
});

export const followScheduledOutcomeCn = Effect.fn("ScheduledTaskService.followOutcome")(function* <
  E,
>(
  record: (
    taskId: ScheduledTaskId,
    startedAtIso: string,
    threadId: ThreadId,
    messageId: MessageId,
  ) => Effect.Effect<MessageId | void, E>,
  taskId: ScheduledTaskId,
  startedAtIso: string,
  threadId: ThreadId,
  messageId: MessageId,
) {
  let current: MessageId | void = messageId;
  while (current) current = yield* record(taskId, startedAtIso, threadId, current);
});
