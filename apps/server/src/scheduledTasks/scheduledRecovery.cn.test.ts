import { assert, it, vi } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointScopeId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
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
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as Balancer from "../mcp/dispatchBalancer.cn.ts";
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

it.effect.each(["new_thread", "continue", "executed", "unknown", "exhausted"] as const)(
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
      const prompt = "Update the notes";
      const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
      const target = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "opus" };
      const failure = {
        class: "provider_error",
        message:
          "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly)",
        code: null,
        retryable: false,
      } as const;
      const run = makeRun(threadId, RunId.make("run:failed"), now, {
        userMessageId: originalId,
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
      using plan = vi.spyOn(Balancer, "planScheduledFailoverCn").mockImplementation((input) =>
        Effect.succeed(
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
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const projectId = ProjectId.make("project:test");
        const sink = yield* EventSink.EventSinkV2;
        yield* sink.write({
          events: [
            threadCreatedEvent("seed:thread", makeThread(threadId, now, { projectId })),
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
                text: scenario === "unknown" ? "The operation is underway." : failure.message,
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
          ...(scenario === "new_thread" ? { threadMode: "new_thread" as const } : { threadId }),
          workspaceStrategy: { type: "root" },
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
        });
      }).pipe(Effect.provide(layer()));
      const resetWatch = sql`UPDATE scheduled_tasks SET run_count = 1, last_run_at = ${time},
      last_run_status = 'succeeded',
      pending_outcome_thread_id = ${threadId}, pending_outcome_message_id = ${originalId}
      WHERE task_id = ${taskId}`;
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
        if (!needsReview) {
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
        if (needsReview || scenario === "exhausted") {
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
      if (scenario === "exhausted") {
        const [input] = plan.mock.calls[1]!;
        assert.deepEqual(input.thread.modelSelection, modelSelection);
        assert.sameMembers([...input.excludedInstanceIds], ["codex", "claudeAgent"]);
        assert.equal(input.messageText, prompt);
        assert.isTrue(input.threadMessageTexts?.includes(prompt));
      }
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
