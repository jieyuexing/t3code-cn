import { assert, it, vi } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointScopeId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import {
  makeMessage,
  makeProviderThread,
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as Balancer from "../mcp/dispatchBalancer.cn.ts";
import { OrchestratorDispatchError } from "../orchestration-v2/Orchestrator.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";
import { safeToReplayCn, scheduledFailureCn } from "./scheduledRecovery.cn.ts";

it("only treats the Antigravity pre-answer NOT_FOUND as an unavailable model", () => {
  const now = DateTime.makeUnsafe(0);
  const thread = ThreadId.make("thread:404");
  const run = makeRun(thread, RunId.make("run:404"), now, { status: "failed" });
  const missing = {
    class: "provider_error",
    message: "Requested entity was not found.",
    code: "NOT_FOUND",
    retryable: false,
  } as const;
  for (const [driver, failure, expected] of [
    ["antigravity", missing, true],
    ["codex", missing, false],
    ["antigravity", { ...missing, retryable: true }, false],
    ["antigravity", { ...missing, message: "HTTP 404 Not Found" }, false],
    ["antigravity", { ...missing, class: "permission_error" }, false],
    ["antigravity", { ...missing, code: "404" }, false],
  ] as const) {
    const item = makeTurnItem(thread, TurnItemId.make("item:error"), now, {
      type: "error",
      runId: run.id,
      status: "failed",
      failure,
    });
    assert.equal(scheduledFailureCn(failure, driver), expected);
    assert.equal(safeToReplayCn(run, failure, [item], driver), expected);
  }
});

it.effect.each([
  "new_thread",
  "continue",
  "fresh_session",
  "pinned",
  "executed",
  "unknown",
  "exhausted",
] as const)(
  "recovers one scheduled occurrence in its original thread after restart (%s)",
  (scenario) =>
    Effect.gen(function* () {
      const needsReview = scenario === "executed" || scenario === "unknown";
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const time = DateTime.formatIso(now);
      const taskId = ScheduledTaskId.make("task:failover");
      const threadId = ThreadId.make("thread:failover");
      const originalId = MessageId.make(`scheduled-task-message:${taskId}:0:scheduled`);
      const pinned = scenario === "pinned";
      const prompt = pinned ? "强制模型：codex/gpt-5.4" : "Update the notes";
      const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
      const target = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "opus" };
      const fresh = scenario === "fresh_session" || pinned;
      const history = fresh ? "强制模型：codex/old" : "An earlier prompt";
      const providerThread = makeProviderThread(
        threadId,
        ProviderThreadId.make("provider:custom"),
        now,
        {
          driver: ProviderDriverKind.make(fresh ? "antigravity" : "claudeAgent"),
        },
      );
      const failure = fresh
        ? ({
            class: "provider_error",
            code: "402",
            retryable: false,
            message: "insufficient credit balance, add credits to continue",
          } as const)
        : scenario === "continue"
          ? ({
              class: "usage_limit",
              code: "api_error_429",
              retryable: false,
              message: "Usage limit reached",
            } as const)
          : ({
              class: "provider_error",
              message:
                "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly)",
              code: null,
              retryable: false,
            } as const);
      const run = makeRun(threadId, RunId.make("run:failed"), now, {
        userMessageId: originalId,
        providerThreadId: providerThread.id,
        freshContext: fresh,
        status: "failed",
        completedAt: now,
      });
      const scope = { runId: run.id, nodeId: run.rootNodeId };
      const message = makeMessage(threadId, originalId, now, {
        ...scope,
        role: "user",
        scheduledTaskId: taskId,
        text: prompt,
      });
      const adapter = makeCapturingCodexAdapter(yield* Ref.make<ReadonlyArray<CapturedTurn>>([]), {
        response: "ok",
        modelSelection,
      });
      const layer = () =>
        makeScheduledTaskServiceLayer({
          sql,
          adapters: [adapter, { ...adapter, instanceId: target.instanceId }],
        }).pipe(Layer.provide(ProviderRegistry.layerEmpty));
      using enabled = vi.spyOn(Balancer, "isDispatchBalancerEnabledCn").mockReturnValue(true);
      const originalPlan = Balancer.planScheduledFailoverCn;
      using plan = vi.spyOn(Balancer, "planScheduledFailoverCn").mockImplementation((input) =>
        pinned
          ? originalPlan(input)
          : Effect.succeed(
              input.excludedInstanceIds.includes(target.instanceId)
                ? null
                : {
                    modelSelection: target,
                    fromSelection: modelSelection,
                    reason: "provider_failure",
                    resetWaitMinutes: null,
                  },
            ),
      );
      const resetWatch = sql`UPDATE scheduled_tasks SET run_count = 1, last_run_at = ${time},
      last_run_status = 'succeeded',
      pending_outcome_thread_id = ${threadId}, pending_outcome_message_id = ${originalId}
      WHERE task_id = ${taskId}`;
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const projectId = ProjectId.make("project:test");
        const sink = yield* EventSink.EventSinkV2;
        yield* sink.write({
          events: [
            threadCreatedEvent("seed:thread", makeThread(threadId, now, { projectId })),
            providerThreadUpdatedEvent("seed:provider", providerThread),
            messageUpdatedEvent(
              "seed:history",
              makeMessage(threadId, MessageId.make("history"), now, {
                role: "user",
                text: history,
              }),
            ),
            runEvent("seed:failed", "run.created", run),
            messageUpdatedEvent("seed:message", message),
            turnItemUpdatedEvent(
              "seed:command",
              makeTurnItem(threadId, TurnItemId.make("item:command"), now, {
                ...scope,
                type: "command_execution",
                input: scenario === "executed" ? "ship.sh" : "Preparing workspace",
              }),
            ),
            turnItemUpdatedEvent(
              "seed:notice",
              makeTurnItem(threadId, TurnItemId.make("item:notice"), now, {
                ...scope,
                ordinal: 2,
                type: "system_notice",
                message: "Session started",
              }),
            ),
            turnItemUpdatedEvent(
              "seed:echo",
              makeTurnItem(threadId, TurnItemId.make("item:echo"), now, {
                ...scope,
                ordinal: 3,
                type: "assistant_message",
                text:
                  scenario === "unknown"
                    ? "The operation is underway."
                    : fresh
                      ? "⚠ 402 (code 402): insufficient credit balance, add credits to continue"
                      : scenario === "continue"
                        ? "You've hit your session limit · resets 6pm (Asia/Shanghai)"
                        : failure.message,
                streaming: false,
                messageId: MessageId.make("assistant:echo"),
              }),
            ),
            turnItemUpdatedEvent(
              "seed:error",
              makeTurnItem(threadId, TurnItemId.make("item:error"), now, {
                ...scope,
                ordinal: 4,
                type: "error",
                status: "failed",
                failure,
              }),
            ),
            turnItemUpdatedEvent(
              "seed:checkpoint",
              makeTurnItem(threadId, TurnItemId.make("item:checkpoint"), now, {
                ...scope,
                ordinal: 5,
                type: "checkpoint",
                checkpointId: CheckpointId.make("checkpoint"),
                scopeId: CheckpointScopeId.make("scope"),
                files: [],
              }),
            ),
          ],
        });
        yield* service.upsert({
          id: taskId,
          title: "Triage",
          prompt,
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId,
          ...(scenario === "new_thread"
            ? { threadMode: "new_thread" as const }
            : { threadId, threadMode: fresh ? ("fresh_session" as const) : ("continue" as const) }),
          workspaceStrategy: { type: "root" },
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
        });
        if (scenario === "continue") {
          // 原轮已失败，但观察者还没写替补。手动触发说明占用，定时触发只跳过这一轮。
          yield* resetWatch;
          const refused = yield* service.runNow({ id: taskId }).pipe(Effect.flip);
          assert.equal(refused.message, "Schedule task is already running.");
          yield* TestClock.adjust("65 seconds");
          const waiting = (yield* service.list()).tasks[0]!;
          assert.equal(waiting.runCount, 1);
          assert.isTrue(waiting.lastRunInProgress);
          assert.equal(waiting.nextRunAt, DateTime.formatIso(DateTime.makeUnsafe(120_000)));
          yield* TestClock.adjust("10 seconds");
          assert.deepEqual((yield* service.list()).tasks[0], waiting);
        }
      }).pipe(Effect.provide(layer()));
      yield* resetWatch;

      const follow = Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const sink = yield* EventSink.EventSinkV2;
        const settled = service.subscribeList().pipe(
          Stream.map(({ tasks }) => tasks[0]!),
          Stream.filter((task) => !task.lastRunInProgress),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
        if (!needsReview && !pinned) {
          const reached = yield* service.subscribeList().pipe(
            Stream.mapEffect(() => threads.getThreadRecords(threadId, ["runs", "messages"])),
            Stream.filter((records) => records.runs.length > 1),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
          const retry = reached.runs[1]!;
          assert.equal(retry.modelSelection.instanceId, target.instanceId);
          const sent = reached.messages.find((m) => m.id === retry.userMessageId);
          assert.equal(sent?.scheduledTaskId, taskId);
          assert.equal(sent?.text, prompt);
          const refused = yield* service.runNow({ id: taskId }).pipe(Effect.flip);
          assert.equal(refused.message, "Schedule task is already running.");
          yield* TestClock.adjust("2 minutes");
          assert.equal((yield* service.list()).tasks[0]?.runCount, 1);
          const end = yield* DateTime.now;
          if (scenario === "exhausted") {
            yield* sink.write({
              events: [
                turnItemUpdatedEvent(
                  "retry:error",
                  makeTurnItem(threadId, TurnItemId.make("item:retry"), end, {
                    runId: retry.id,
                    nodeId: retry.rootNodeId,
                    type: "error",
                    status: "failed",
                    ordinal: 90,
                    failure: {
                      class: "usage_limit",
                      message: "Blocked",
                      retryable: false,
                      code: null,
                    },
                  }),
                ),
                runEvent(
                  "retry:failed",
                  "run.updated",
                  { ...retry, status: "failed", completedAt: end },
                  end,
                ),
              ],
            });
          } else {
            yield* sink.write({
              events: [
                runEvent(
                  "retry:done",
                  "run.updated",
                  { ...retry, status: "completed", completedAt: end },
                  end,
                ),
              ],
            });
          }
        }
        const task = yield* settled;
        assert.equal(task.runCount, 1);
        if (needsReview || pinned || scenario === "exhausted") {
          assert.isFalse(task.enabled);
          assert.isNull(task.nextRunAt);
          assert.include(task.lastRunError, needsReview ? "核对" : "合格替补");
          yield* TestClock.adjust("5 minutes");
          assert.equal((yield* service.list()).tasks[0]?.runCount, 1);
          assert.isTrue((yield* service.setEnabled({ id: taskId, enabled: true })).task.enabled);
        } else {
          assert.equal(task.lastRunStatus, "succeeded");
          assert.isNull(task.lastRunError);
          assert.equal(task.threadId, scenario === "new_thread" ? null : threadId);
        }
      });
      yield* follow.pipe(Effect.provide(layer()));
      if (scenario === "new_thread") {
        // 模拟命令已提交、pending 指针还没更新就重启。
        yield* resetWatch;
        yield* Effect.gen(function* () {
          const service = yield* ScheduledTaskService.ScheduledTaskService;
          const threads = yield* ThreadManagementService.ThreadManagementService;
          yield* service.subscribeList().pipe(
            Stream.filter(({ tasks }) => !tasks[0]?.lastRunInProgress),
            Stream.runHead,
          );
          assert.lengthOf((yield* threads.getThreadRecords(threadId, ["runs"])).runs, 2);
        }).pipe(Effect.provide(layer()));
      }
      assert.isTrue(enabled.mock.calls.length > 0);
      assert.lengthOf(plan.mock.calls, needsReview ? 0 : scenario === "exhausted" ? 2 : 1);
      if (fresh) assert.deepEqual(plan.mock.calls[0]![0].threadMessageTexts, [prompt]);
      if (scenario === "continue")
        assert.isTrue(plan.mock.calls[0]![0].threadMessageTexts?.includes(history));
      if (scenario === "exhausted") {
        const [input] = plan.mock.calls[1]!;
        assert.deepEqual(input.thread.modelSelection, modelSelection);
        assert.sameMembers([...input.excludedInstanceIds], ["codex", "claudeAgent"]);
        assert.equal(input.messageText, prompt);
        assert.isTrue(input.threadMessageTexts?.includes(prompt));
      }
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each(["disabled", "unavailable", "accepted", "uncertain", "off"] as const)(
  "pauses only for a definite pre-dispatch refusal (%s)",
  (scenario) =>
    Effect.gen(function* () {
      using enabled = vi
        .spyOn(Balancer, "isDispatchBalancerEnabledCn")
        .mockReturnValue(scenario !== "off");
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const projectId = ProjectId.make("project:test");
      const threadId = ThreadId.make("thread:bound");
      const instanceId = ProviderInstanceId.make("codex");
      const modelError = "Model gpt-5.4 is not advertised by provider codex.";
      const bound = scenario !== "disabled" && scenario !== "off";
      const layer = makeScheduledTaskServiceLayer({
        sql,
        decorateLaunch: (real) => ({
          ...real,
          launch: () =>
            Effect.fail(
              new ThreadManagementService.ThreadManagementProviderInstanceDisabledError({
                projectId,
                instanceId,
              }),
            ),
        }),
        decorateThreadManagement: (real) => ({
          ...real,
          sendToThread: ({ commandId }) =>
            Effect.gen(function* () {
              if (scenario === "uncertain") return yield* Effect.die(new Error(modelError));
              if (scenario === "accepted") {
                yield* sql`INSERT INTO orchestration_command_receipts
              (command_id, aggregate_kind, aggregate_id, command_type, accepted_at, result_sequence, status, error)
              VALUES (${commandId}, 'thread', ${threadId}, 'message.dispatch', ${DateTime.formatIso(now)}, 1, 'accepted', NULL)`.pipe(
                  Effect.orDie,
                );
              }
              return yield* new OrchestratorDispatchError({
                commandId,
                commandType: "message.dispatch",
                cause: modelError,
              });
            }),
        }),
      }).pipe(Layer.provide(ProviderRegistry.layerEmpty));
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const sink = yield* EventSink.EventSinkV2;
        if (bound)
          yield* sink.write({
            events: [threadCreatedEvent("seed:thread", makeThread(threadId, now, { projectId }))],
          });
        const id = ScheduledTaskId.make("task:refusal");
        yield* service.upsert({
          id,
          title: "Triage",
          prompt: "Update the notes",
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId,
          ...(bound ? { threadId } : { threadMode: "new_thread" as const }),
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId, model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        });
        const { task } = yield* service.runNow({ id });
        assert.isNotNull(task);
        assert.equal(task.lastRunStatus, "failed");
        assert.include(task.lastRunError, bound ? modelError : "disabled for project");
        if (scenario === "disabled" || scenario === "unavailable") {
          assert.isFalse(task.enabled);
          assert.isNull(task.nextRunAt);
          assert.include(task.lastRunError, "已暂停");
          yield* TestClock.adjust("5 minutes");
          assert.equal((yield* service.list()).tasks[0]?.runCount, 1);
        } else {
          assert.isTrue(task.enabled);
          assert.isNotNull(task.nextRunAt);
        }
      }).pipe(Effect.provide(layer));
      assert.isTrue(enabled.mock.calls.length > 0);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
