import {
  CommandId,
  IDLE_COMPACTION_TEXT,
  MessageId,
  resolveProjectProviderInstanceEnabled,
  scheduledTaskThreadMode,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { BackgroundCompactions } from "./BackgroundCompactionService.ts";
import { idleCompactionWindow } from "./IdleCompaction.ts";
import { isAntigravityInstanceCn, resolveIdleCompactionCn } from "./IdleCompaction.cn.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/**
 * Sends `/compact` to an idle Claude thread shortly before its prompt cache expires, or right
 * away when its scheduled task fires again after expiry (Codex's cache never expires). Timers
 * live in memory, so a restart skips compactions still waiting.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const backgroundCompactions = yield* BackgroundCompactions;

  /** Resolves whether a scheduled run will reuse this session or should skip idle compaction. */
  const resolveScheduledRunPolicy = Effect.fn("IdleCompactionService.resolveScheduledRunPolicy")(
    function* (threadId: ThreadId, userMessageId: MessageId) {
      const message = (yield* projections.getMessagesById(threadId, [userMessageId])).get(
        userMessageId,
      );
      if (message?.scheduledTaskId === undefined) return { kind: "not_scheduled" as const };
      const task = yield* scheduledTasks.findSettled(message.scheduledTaskId);
      if (task !== null && scheduledTaskThreadMode(task) !== "continue") {
        return { kind: "skip" as const };
      }
      if (task === null || !task.enabled || task.threadId !== threadId) {
        return { kind: "not_scheduled" as const };
      }
      const nextRunMs = task.nextRunAt === null ? null : Date.parse(task.nextRunAt);
      return {
        kind: "continue" as const,
        nextRunMs: nextRunMs !== null && Number.isFinite(nextRunMs) ? nextRunMs : null,
      };
    },
  );

  const compactWhenDue = Effect.fn("IdleCompactionService.compactWhenDue")(
    function* (
      threadId: ThreadId,
      completedRun: { readonly id: RunId; readonly userMessageId: MessageId },
    ) {
      let run = completedRun;
      // Cache per run so sleeping across a one-time task's auto-deletion does not flip its policy.
      let cachedPolicy:
        | {
            readonly runId: RunId;
            readonly policy:
              | { readonly kind: "not_scheduled" }
              | { readonly kind: "skip" }
              | { readonly kind: "continue"; readonly nextRunMs: number | null };
          }
        | undefined;
      // Loops after the wait or a retarget: the thread may have moved on.
      while (true) {
        const current = yield* settings.getSettings;
        const thread = yield* projections.getThread(threadId);
        const claudeInstance = Object.hasOwn(current.providerInstances, thread.providerInstanceId)
          ? current.providerInstances[thread.providerInstanceId]?.driver === "claudeAgent"
          : thread.providerInstanceId === "claudeAgent";
        const mode = resolveIdleCompactionCn(current, thread.providerInstanceId);
        if (
          (!claudeInstance && !isAntigravityInstanceCn(current, thread.providerInstanceId)) ||
          mode === "off" ||
          !resolveProjectProviderInstanceEnabled(
            current,
            thread.projectId,
            thread.providerInstanceId,
          )
        )
          return;
        const scheduledPolicy =
          cachedPolicy?.runId === run.id
            ? cachedPolicy.policy
            : yield* resolveScheduledRunPolicy(threadId, run.userMessageId);
        cachedPolicy = { runId: run.id, policy: scheduledPolicy };
        if (scheduledPolicy.kind === "skip") return;
        const nextRunMs = scheduledPolicy.kind === "continue" ? scheduledPolicy.nextRunMs : null;
        if (mode !== "beforeCacheExpires" && nextRunMs === null) return;
        const activeProviderThreadIds =
          thread.activeProviderThreadId === null ? [] : [thread.activeProviderThreadId];
        const records = yield* projections.getThreadRecords(
          threadId,
          [
            "runs",
            "messages",
            "providerThreads",
            "providerTurns",
            "runtimeRequests",
            "turnItems",
            "contextTransfers",
          ],
          {
            messageRunIds: [run.id],
            turnItemStatuses: ["pending", "running", "waiting"],
            // The latest run, active runs that hold background work, and rolled-back runs whose
            // items it ignores.
            runStatuses: ["preparing", "starting", "running", "rolled_back"],
            includeLatestRun: true,
            // Without an active provider thread there is no session to compact.
            providerThreadIds: activeProviderThreadIds,
            providerTurnThreadIds: activeProviderThreadIds,
            latestProviderTurnUsageOnly: true,
            runtimeRequestStatuses: ["pending"],
            contextTransferStatuses: ["pending"],
          },
        );
        const recordsMode = resolveIdleCompactionCn(current, records.thread.providerInstanceId);
        if (
          recordsMode === "off" ||
          (recordsMode !== "beforeCacheExpires" && nextRunMs === null) ||
          !resolveProjectProviderInstanceEnabled(
            current,
            records.thread.projectId,
            records.thread.providerInstanceId,
          )
        )
          return;
        const latestRun = records.runs
          .filter((run) => run.status !== "cancelled" || run.startedAt !== null)
          .reduce<(typeof records.runs)[number] | undefined>(
            (latest, run) => (latest === undefined || run.ordinal > latest.ordinal ? run : latest),
            undefined,
          );
        // A late update for an earlier run replaced the latest run's timer, so take it over.
        if (latestRun?.status === "completed" && latestRun.id !== run.id) {
          run = latestRun;
          continue;
        }
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        const window = idleCompactionWindow(records, nowMs);
        if (window?.runId !== run.id) return;
        // The next scheduled run would miss the cache, so compact while it is warm.
        const compactNow = nextRunMs !== null && nextRunMs > window.endMs;
        if (!compactNow && recordsMode !== "beforeCacheExpires") return;
        if (!compactNow && nowMs < window.startMs) {
          yield* Effect.sleep(Duration.millis(window.startMs - nowMs));
          continue;
        }
        // Dispatch treats the run as busy until its turn-end capture commits, and that commit
        // reports the run again, with its checkpoint, before the capture effect settles.
        if (
          !latestRun?.checkpointId &&
          (yield* orchestrator.hasUnsettledCheckpointCapture(threadId))
        )
          return;
        // A copy still being prepared answers this /compact once ready; a second compaction now
        // would discard it. If it is dropped instead, the next pass sends a plain /compact.
        // Past the cache expiry the window closes, so a copy that never settles sends nothing.
        if (records.thread.activeProviderThreadId !== null) {
          const waited = yield* backgroundCompactions
            .settled(records.thread.activeProviderThreadId)
            .pipe(Effect.timeoutOption(Duration.millis(window.endMs - nowMs)));
          if (Option.isNone(waited) || waited.value) continue;
        }
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          // One compaction per completed run, even across duplicate events.
          commandId: CommandId.make(`server:idle-compact:${threadId}:${run.id}`),
          messageId: MessageId.make(`idle-compact:${threadId}:${run.id}`),
          threadId,
          text: IDLE_COMPACTION_TEXT,
          attachments: [],
          createdBy: "agent",
          creationSource: "server",
          idleCompaction: "beforeCacheExpires",
          dispatchMode: { type: "start_immediately" },
        });
        return;
      }
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) => Effect.logWarning("idle compaction skipped", { threadId, cause })),
      ),
  );

  const start = Effect.fn("IdleCompactionService.start")(function* () {
    // Keyed by thread: a newer completed run replaces the waiting timer.
    const timers = yield* FiberMap.make<ThreadId>();
    yield* forkParked(
      Stream.runForEach(orchestrator.streamReactorEvents("lifecycle"), (event) =>
        event.type === "run.updated" && event.payload.status === "completed"
          ? FiberMap.run(timers, event.threadId, compactWhenDue(event.threadId, event.payload))
          : Effect.void,
      ),
    );
  });
  return { start };
});
