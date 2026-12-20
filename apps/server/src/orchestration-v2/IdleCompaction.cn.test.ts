// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): mirrors upstream IdleCompaction.test.ts Layer.mock setup; not in its legacy allowlist.
import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EventId,
  IDLE_COMPACTION_TEXT,
  MessageId,
  type OrchestrationV2ThreadProjection,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ScheduledTaskId,
  type ScheduledTask,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as TestClock from "effect/testing/TestClock";

import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BackgroundCompactionService from "./BackgroundCompactionService.ts";
import * as IdleCompactionService from "./IdleCompactionService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { idleCompactionWindow, type IdleCompactionRecords } from "./IdleCompaction.ts";

const COMPLETED_MS = Date.parse("2026-10-19T12:00:00.000Z");
const MINUTE_MS = 60_000;
const at = (offset = 0) => DateTime.makeUnsafe(COMPLETED_MS + offset);
const threadId = ThreadId.make("agy-idle-thread");
const runId = RunId.make("run-1");
const antigravityInstanceId = ProviderInstanceId.make("antigravity");
const claudeInstanceId = ProviderInstanceId.make("claudeAgent");
const providerThreadId = ProviderThreadId.make("provider-thread");

function makeRecords(
  options: {
    readonly driver?: "antigravity" | "claudeAgent";
    readonly instanceId?: ProviderInstanceId;
    readonly usedTokens?: number | null;
    readonly claudeCacheExpiresInMs?: number;
    readonly completedOffsetMs?: number;
  } = {},
): { -readonly [Key in keyof IdleCompactionRecords]: IdleCompactionRecords[Key] } {
  const driver = ProviderDriverKind.make(options.driver ?? "antigravity");
  const instanceId =
    options.instanceId ?? (driver === "antigravity" ? antigravityInstanceId : claudeInstanceId);
  const modelSelection = {
    instanceId,
    model: driver === "antigravity" ? "gemini-4-neon" : "claude-opus-5-5",
  };
  const messageId = MessageId.make("message-1");
  const nodeId = NodeId.make("root-node");
  const completedAt = at(options.completedOffsetMs ?? 0);
  return {
    thread: {
      id: threadId,
      projectId: ProjectId.make("project"),
      title: "Antigravity idle thread",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThreadId,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdAt: at(-MINUTE_MS),
      updatedAt: completedAt,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: completedAt,
      deletedAt: null,
    },
    runs: [
      {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId,
        userMessageId: messageId,
        rootNodeId: nodeId,
        activeAttemptId: null,
        status: "completed",
        requestedAt: at(-MINUTE_MS),
        startedAt: at(-MINUTE_MS),
        completedAt,
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    messages: [
      {
        id: messageId,
        threadId,
        runId,
        nodeId,
        role: "user",
        text: "Continue working",
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: at(-MINUTE_MS),
        updatedAt: at(-MINUTE_MS),
      },
    ],
    providerThreads: [
      {
        id: providerThreadId,
        driver,
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: nodeId,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        contextUsage:
          driver === "antigravity"
            ? options.usedTokens === null
              ? null
              : { usedTokens: options.usedTokens ?? 250_000 }
            : null,
        createdAt: at(-MINUTE_MS),
        updatedAt: completedAt,
      },
    ],
    providerTurns:
      driver === "claudeAgent"
        ? [
            {
              id: ProviderTurnId.make("provider-turn-1"),
              providerThreadId,
              nodeId,
              runAttemptId: null,
              nativeTurnRef: null,
              ordinal: 1,
              status: "completed",
              startedAt: at(-MINUTE_MS),
              completedAt,
              tokenUsage: {
                usedTokens: options.usedTokens ?? 250_000,
                ...(options.claudeCacheExpiresInMs === undefined
                  ? {}
                  : {
                      promptCacheExpiresAt: DateTime.formatIso(at(options.claudeCacheExpiresInMs)),
                    }),
                updatedAt: DateTime.formatIso(completedAt),
              },
            },
          ]
        : [],
    runtimeRequests: [],
    turnItems: [],
    contextTransfers: [],
  };
}

function toProjection(base: ReturnType<typeof makeRecords>): OrchestrationV2ThreadProjection {
  return {
    ...base,
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    plans: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    visibleTurnItems: [],
    updatedAt: base.thread.updatedAt,
  };
}

describe("idleCompactionWindow (antigravity)", () => {
  it("computes the 55-60 minute window from completedAt and providerThread.contextUsage", () => {
    const records = makeRecords({ usedTokens: 200_000 });
    const expectedWindow = {
      runId,
      startMs: COMPLETED_MS + 55 * MINUTE_MS,
      endMs: COMPLETED_MS + 60 * MINUTE_MS,
    };

    // Before 55m: returns window with nowMs < startMs so service waits rather than dispatching.
    const before55m = idleCompactionWindow(records, COMPLETED_MS + 54 * MINUTE_MS + 59_999);
    expect(before55m).toEqual(expectedWindow);
    expect(COMPLETED_MS + 54 * MINUTE_MS + 59_999 < before55m!.startMs).toBe(true);

    // Within 55-60m: nowMs is inside [startMs, endMs).
    expect(idleCompactionWindow(records, COMPLETED_MS + 55 * MINUTE_MS)).toEqual(expectedWindow);
    expect(idleCompactionWindow(records, COMPLETED_MS + 59 * MINUTE_MS + 59_999)).toEqual(
      expectedWindow,
    );

    // At or after 60m: cache expired, skips compaction.
    expect(idleCompactionWindow(records, COMPLETED_MS + 60 * MINUTE_MS)).toBeNull();
    expect(idleCompactionWindow(records, COMPLETED_MS + 65 * MINUTE_MS)).toBeNull();
  });

  it("skips when Antigravity contextUsage is missing or below 200K tokens", () => {
    const at56m = COMPLETED_MS + 56 * MINUTE_MS;
    expect(idleCompactionWindow(makeRecords({ usedTokens: 199_999 }), at56m)).toBeNull();
    expect(idleCompactionWindow(makeRecords({ usedTokens: null }), at56m)).toBeNull();
  });

  it("shares upstream guards with Claude and preserves Claude behavior", () => {
    const at56m = COMPLETED_MS + 56 * MINUTE_MS;

    const archived = makeRecords();
    archived.thread = { ...archived.thread, archivedAt: at() };
    expect(idleCompactionWindow(archived, at56m)).toBeNull();

    const compacted = makeRecords();
    compacted.messages = [{ ...compacted.messages[0]!, text: " /compact " }];
    expect(idleCompactionWindow(compacted, at56m)).toBeNull();

    const switched = makeRecords();
    switched.thread = {
      ...switched.thread,
      providerInstanceId: ProviderInstanceId.make("codex"),
    };
    expect(idleCompactionWindow(switched, at56m)).toBeNull();

    // Claude still reads providerTurns.tokenUsage.promptCacheExpiresAt (endMs - 2m).
    const claude = makeRecords({
      driver: "claudeAgent",
      usedTokens: 250_000,
      claudeCacheExpiresInMs: 60 * MINUTE_MS,
    });
    expect(idleCompactionWindow(claude, COMPLETED_MS + 58 * MINUTE_MS)).toEqual({
      runId,
      startMs: COMPLETED_MS + 58 * MINUTE_MS,
      endMs: COMPLETED_MS + 60 * MINUTE_MS,
    });
  });
});

describe("IdleCompactionService (antigravity)", () => {
  const setupService = (input: {
    readonly data: OrchestrationV2ThreadProjection;
    readonly idleCompaction: "off" | "onReturn" | "beforeCacheExpires";
    readonly driver?: "antigravity" | "claudeAgent";
    readonly instanceId?: ProviderInstanceId;
    readonly projectDisabled?: boolean;
    readonly scheduledTask?: ScheduledTask | null;
  }) =>
    Effect.gen(function* () {
      const instanceId =
        input.instanceId ??
        ProviderInstanceId.make(input.driver === "claudeAgent" ? "claudeAgent" : "antigravity");
      const driver = ProviderDriverKind.make(input.driver ?? "antigravity");
      let historyReads = 0;
      const dispatched: Array<{ readonly text: string; readonly idleCompaction?: string }> = [];
      const serviceDone = yield* Deferred.make<void>();
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          const end = span.end.bind(span);
          span.end = (...args) => {
            end(...args);
            if (span.name === "IdleCompactionService.compactWhenDue") {
              Deferred.doneUnsafe(serviceDone, Effect.void);
            }
          };
          return span;
        },
      });
      const dependencies = Layer.mergeAll(
        BackgroundCompactionService.layer,
        Layer.mock(Orchestrator.OrchestratorV2)({
          streamReactorEvents: () =>
            Stream.make({
              id: EventId.make("idle-completed"),
              type: "run.updated",
              threadId,
              runId,
              occurredAt: input.data.thread.updatedAt,
              payload: input.data.runs[0]!,
            }),
          dispatch: (command) =>
            Effect.sync(() => {
              if (command.type === "message.dispatch") {
                dispatched.push({
                  text: command.text,
                  ...(command.idleCompaction === undefined
                    ? {}
                    : { idleCompaction: command.idleCompaction }),
                });
              }
              return { sequence: 1, storedEvents: [] };
            }),
          hasUnsettledCheckpointCapture: () => Effect.succeed(false),
        }),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          findSettled: () => Effect.succeed(input.scheduledTask ?? null),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThread: () => Effect.succeed(input.data.thread),
          getMessagesById: () =>
            Effect.succeed(new Map(input.data.messages.map((message) => [message.id, message]))),
          getThreadRecords: () =>
            Effect.sync(() => {
              historyReads++;
              return input.data;
            }),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            idleCompaction: input.idleCompaction,
            providerInstances: {
              [instanceId]: {
                driver,
                enabled: true,
                config: {},
              },
            },
            projectSettingsOverrides: input.projectDisabled
              ? {
                  [input.data.thread.projectId]: {
                    providerInstances: { [instanceId]: { enabled: false } },
                  },
                }
              : {},
          }),
        }),
      );

      yield* Effect.gen(function* () {
        const service = yield* IdleCompactionService.make;
        yield* service.start();
      }).pipe(Effect.provide(dependencies), Effect.withTracer(tracer));

      return {
        serviceDone,
        getHistoryReads: () => historyReads,
        dispatched,
      };
    });

  it.effect(
    "waits 55 minutes before dispatching /compact for Antigravity when global mode is beforeCacheExpires",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(COMPLETED_MS);
        const customInstance = ProviderInstanceId.make("agy_work");
        const data = toProjection(makeRecords({ instanceId: customInstance, usedTokens: 210_000 }));
        const { serviceDone, getHistoryReads, dispatched } = yield* setupService({
          data,
          idleCompaction: "beforeCacheExpires",
          instanceId: customInstance,
        });

        // Wait for the initial check to enter the 55m sleep, then advance to 54m (still early).
        yield* TestClock.adjust(54 * MINUTE_MS);
        expect(getHistoryReads()).toBe(1);
        expect(dispatched).toEqual([]);

        // Advancing the final minute crosses 55m and triggers /compact.
        yield* TestClock.adjust(1 * MINUTE_MS);
        yield* Deferred.await(serviceDone);
        expect(dispatched).toEqual([
          { text: IDLE_COMPACTION_TEXT, idleCompaction: "beforeCacheExpires" },
        ]);
      }),
  );

  it.effect("does not read history or trigger for Antigravity when global mode is onReturn", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(COMPLETED_MS);
      const customInstance = ProviderInstanceId.make("agy_work");
      const data = toProjection(makeRecords({ instanceId: customInstance, usedTokens: 250_000 }));
      const { serviceDone, getHistoryReads, dispatched } = yield* setupService({
        data,
        idleCompaction: "onReturn",
        instanceId: customInstance,
      });

      yield* Deferred.await(serviceDone);
      expect(getHistoryReads()).toBe(0);
      expect(dispatched).toEqual([]);
    }),
  );

  it.effect("does not trigger when 60 minutes have already elapsed", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(COMPLETED_MS + 60 * MINUTE_MS);
      const data = toProjection(makeRecords({ usedTokens: 250_000 }));
      const { serviceDone, getHistoryReads, dispatched } = yield* setupService({
        data,
        idleCompaction: "beforeCacheExpires",
      });

      yield* Deferred.await(serviceDone);
      expect(getHistoryReads()).toBe(1);
      expect(dispatched).toEqual([]);
    }),
  );

  it.effect("does not trigger when context is below 200K tokens", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(COMPLETED_MS);
      const data = toProjection(makeRecords({ usedTokens: 199_999 }));
      const { serviceDone, getHistoryReads, dispatched } = yield* setupService({
        data,
        idleCompaction: "beforeCacheExpires",
      });

      yield* Deferred.await(serviceDone);
      expect(getHistoryReads()).toBe(1);
      expect(dispatched).toEqual([]);
    }),
  );

  it.effect("does not read history or trigger when global idleCompaction is off", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(COMPLETED_MS);
      const data = toProjection(makeRecords({ usedTokens: 250_000 }));
      const { serviceDone, getHistoryReads, dispatched } = yield* setupService({
        data,
        idleCompaction: "off",
      });

      yield* Deferred.await(serviceDone);
      expect(getHistoryReads()).toBe(0);
      expect(dispatched).toEqual([]);
    }),
  );

  it.effect("does not trigger when project disables the Antigravity instance", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(COMPLETED_MS);
      const data = toProjection(makeRecords({ usedTokens: 250_000 }));
      const { serviceDone, getHistoryReads, dispatched } = yield* setupService({
        data,
        idleCompaction: "beforeCacheExpires",
        projectDisabled: true,
      });

      yield* Deferred.await(serviceDone);
      expect(getHistoryReads()).toBe(0);
      expect(dispatched).toEqual([]);
    }),
  );

  it.effect.each([
    { label: "fresh_session", threadMode: "fresh_session", enabled: true },
    { label: "paused fresh_session", threadMode: "fresh_session", enabled: false },
    { label: "new_thread", threadMode: "new_thread", enabled: true },
  ] as const)(
    "skips Antigravity idle compaction for $label scheduled run even under beforeCacheExpires",
    ({ threadMode, enabled }) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(COMPLETED_MS);
        const taskId = ScheduledTaskId.make("sched-skip");
        const base = makeRecords({ usedTokens: 250_000 });
        const data = toProjection({
          ...base,
          messages: [{ ...base.messages[0]!, scheduledTaskId: taskId }],
        });
        const { serviceDone, getHistoryReads, dispatched } = yield* setupService({
          data,
          idleCompaction: "beforeCacheExpires",
          scheduledTask: {
            id: taskId,
            title: "Scheduled check",
            sendMode: "queue",
            prompt: "Check status",
            enabled,
            schedule: { type: "interval", everyMs: 2 * 60 * MINUTE_MS },
            projectId: data.thread.projectId,
            threadId: threadMode === "new_thread" ? null : threadId,
            threadMode,
            workspaceStrategy: { type: "root" },
            modelSelection: data.thread.modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            createdBy: "user",
            creationSource: "web",
            createdAt: DateTime.formatIso(at(-MINUTE_MS)),
            updatedAt: DateTime.formatIso(at()),
            lastRunAt: DateTime.formatIso(at(-MINUTE_MS)),
            nextRunAt: DateTime.formatIso(at(2 * 60 * MINUTE_MS)),
            lastRunStatus: "succeeded",
            lastRunError: null,
            runCount: 1,
          },
        });

        yield* Deferred.await(serviceDone);
        expect(getHistoryReads()).toBe(0);
        expect(dispatched).toEqual([]);
      }),
  );

  it.effect(
    "still compacts a thread under beforeCacheExpires when a completed one-time scheduled task was deleted",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(COMPLETED_MS);
        const taskId = ScheduledTaskId.make("sched-once-deleted");
        const base = makeRecords({
          driver: "claudeAgent",
          usedTokens: 250_000,
          claudeCacheExpiresInMs: 60 * MINUTE_MS,
        });
        const data = toProjection({
          ...base,
          messages: [{ ...base.messages[0]!, scheduledTaskId: taskId }],
        });
        const { serviceDone, getHistoryReads, dispatched } = yield* setupService({
          data,
          idleCompaction: "beforeCacheExpires",
          driver: "claudeAgent",
          scheduledTask: null,
        });

        yield* TestClock.adjust("58 minutes");
        yield* Deferred.await(serviceDone);
        expect(getHistoryReads()).toBeGreaterThanOrEqual(1);
        expect(dispatched).toEqual([
          { text: IDLE_COMPACTION_TEXT, idleCompaction: "beforeCacheExpires" },
        ]);
      }),
  );

  it.effect("continues compacting Antigravity scheduled runs in continue mode", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(COMPLETED_MS);
      const taskId = ScheduledTaskId.make("sched-continue");
      const base = makeRecords({ usedTokens: 250_000 });
      const data = toProjection({
        ...base,
        messages: [{ ...base.messages[0]!, scheduledTaskId: taskId }],
      });
      const { serviceDone, getHistoryReads, dispatched } = yield* setupService({
        data,
        idleCompaction: "beforeCacheExpires",
        scheduledTask: {
          id: taskId,
          title: "Scheduled continue",
          sendMode: "queue",
          prompt: "Continue check",
          enabled: true,
          schedule: { type: "interval", everyMs: 2 * 60 * MINUTE_MS },
          projectId: data.thread.projectId,
          threadId,
          threadMode: "continue",
          workspaceStrategy: { type: "root" },
          modelSelection: data.thread.modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "user",
          creationSource: "web",
          createdAt: DateTime.formatIso(at(-MINUTE_MS)),
          updatedAt: DateTime.formatIso(at()),
          lastRunAt: DateTime.formatIso(at(-MINUTE_MS)),
          nextRunAt: DateTime.formatIso(at(2 * 60 * MINUTE_MS)),
          lastRunStatus: "succeeded",
          lastRunError: null,
          runCount: 1,
        },
      });

      yield* Deferred.await(serviceDone);
      expect(getHistoryReads()).toBe(1);
      expect(dispatched).toEqual([
        { text: IDLE_COMPACTION_TEXT, idleCompaction: "beforeCacheExpires" },
      ]);
    }),
  );

  it.effect(
    "keeps Claude idleCompaction behavior unchanged on onReturn and beforeCacheExpires",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(COMPLETED_MS);
        const onReturnData = toProjection(
          makeRecords({
            driver: "claudeAgent",
            usedTokens: 250_000,
            claudeCacheExpiresInMs: 60 * MINUTE_MS,
          }),
        );
        const onReturnRun = yield* setupService({
          data: onReturnData,
          idleCompaction: "onReturn",
          driver: "claudeAgent",
        });
        yield* Deferred.await(onReturnRun.serviceDone);
        expect(onReturnRun.getHistoryReads()).toBe(0);
        expect(onReturnRun.dispatched).toEqual([]);

        const beforeExpiryData = toProjection(
          makeRecords({
            driver: "claudeAgent",
            usedTokens: 250_000,
            claudeCacheExpiresInMs: 2 * MINUTE_MS,
          }),
        );
        const beforeExpiryRun = yield* setupService({
          data: beforeExpiryData,
          idleCompaction: "beforeCacheExpires",
          driver: "claudeAgent",
        });
        yield* Deferred.await(beforeExpiryRun.serviceDone);
        expect(beforeExpiryRun.getHistoryReads()).toBe(1);
        expect(beforeExpiryRun.dispatched).toEqual([
          { text: IDLE_COMPACTION_TEXT, idleCompaction: "beforeCacheExpires" },
        ]);
      }),
  );
});
