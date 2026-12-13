// oxlint-disable effecttsgo/node-builtin-import -- test fixture setup uses sync fs/path for cn-dispatch-balancer.json.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterEach, assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadProjection,
  type ServerProvider,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import {
  CN_DISPATCH_BALANCER_FILE,
  resetDispatchBalancerStateForTests,
} from "../mcp/dispatchBalancer.cn.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ClaudeProviderCapabilitiesV2 } from "./Adapters/ClaudeAdapterV2.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    const queries = yield* Queue.unbounded<number>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
                Effect.as([]),
              ),
            // One armed thread resets at 60s.
            getLimitRecoveryWakeAt: (now) =>
              Effect.succeed(
                DateTime.toEpochMillis(now) < startMs + 60_000 ? startMs + 60_000 : null,
              ),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);
      yield* Queue.offer(events, {
        type: "turn-item.updated",
        payload: { type: "assistant_message" },
      } as never);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* TestClock.adjust("5 seconds");
      // A streaming item at 90s does not wake it; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(layer));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });
});

const MODELPACE_ENTRY = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../../../../..",
  "modelpace/src/index.mjs",
);

const tempDirs: Array<string> = [];

afterEach(() => {
  resetDispatchBalancerStateForTests();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

function setupFailoverStateDir(enabled: boolean): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-limit-failover-"));
  tempDirs.push(dir);
  const policyPath = NodePath.join(dir, "dispatch.json");
  NodeFS.writeFileSync(
    policyPath,
    JSON.stringify({
      schemaVersion: 2,
      tiers: ["T0", "T1", "T2", "T3"],
      defaultTier: "T1",
      taskToSlot: { general: "lead", slice: "lead", long: "lead" },
      instances: {
        codex: {
          driver: "codex",
          enabled: true,
          modelTiers: { "gpt-6.3-astra": "T1" },
        },
        antigravity: {
          driver: "antigravity",
          enabled: true,
          modelTiers: { "gemini-4-neon": "T1" },
        },
      },
      slots: {
        lead: {
          balanceMode: "quality-first",
          maxTier: "T1",
          candidates: [
            {
              id: "codex-astra-lead",
              instanceId: "codex",
              model: "gpt-6.3-astra",
              effort: "high",
              priority: 1,
            },
            {
              id: "antigravity-neon-lead",
              instanceId: "antigravity",
              model: "gemini-4-neon",
              pool: "gemini",
              effort: "high",
              priority: 1,
            },
          ],
        },
      },
      pacing: { paceMarginPercent: 10, concurrencyPenaltyPercent: 8 },
      scoring: { mode: "demote", minPassRate: 0.85, minSamples: 5 },
    }),
    "utf8",
  );
  NodeFS.writeFileSync(
    NodePath.join(dir, CN_DISPATCH_BALANCER_FILE),
    JSON.stringify({
      version: 1,
      enabled,
      modelpaceEntry: MODELPACE_ENTRY,
      configPath: policyPath,
    }),
    "utf8",
  );
  return dir;
}

function makeHealthyProviders(nowIso: string, resetIso: string): Array<ServerProvider> {
  return [
    {
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "codex",
      enabled: true,
      status: "ready",
      authStatus: "authenticated",
      models: [],
      capabilities: { sessionModelSwitch: "in-session" },
      checkedAt: nowIso,
      usageLimits: {
        status: "available",
        checkedAt: nowIso,
        windows: [
          {
            id: "weekly",
            label: "Weekly",
            usedPercent: 100,
            resetsAt: resetIso,
            windowDurationMins: 10080,
          },
        ],
      },
    } as unknown as ServerProvider,
    {
      instanceId: ProviderInstanceId.make("antigravity"),
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "antigravity",
      enabled: true,
      status: "ready",
      authStatus: "authenticated",
      models: [],
      capabilities: { sessionModelSwitch: "in-session" },
      checkedAt: nowIso,
      usageLimits: {
        status: "available",
        checkedAt: nowIso,
        windows: [
          {
            id: "gemini-weekly",
            label: "Gemini Weekly",
            usedPercent: 15,
            resetsAt: resetIso,
            windowDurationMins: 10080,
          },
        ],
      },
    } as unknown as ServerProvider,
  ];
}

describe("UsageLimitRecoveryWorker CN failover", () => {
  it.effect(
    "switches model and dispatches continuation immediately on long reset instead of arming sleep",
    () =>
      Effect.gen(function* () {
        const baseMs = Date.parse("2026-12-09T02:00:00.000Z");
        yield* TestClock.setTime(baseMs);
        const resetIso = DateTime.formatIso(DateTime.makeUnsafe(baseMs + 5 * 24 * HOUR_MS));
        const checkedIso = DateTime.formatIso(DateTime.makeUnsafe(baseMs - 60_000));
        const stateDir = setupFailoverStateDir(true);
        const dispatched: Array<OrchestrationV2Command> = [];
        const armed: Array<unknown> = [];
        const done = yield* Queue.unbounded<void>();

        const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
          id: ThreadId.make("thread:long-limit"),
          status: "failed",
          lastErrorClass: "usage_limit",
          usageLimitResetAt: resetIso,
          latestRunId: RunId.make("run:long-limit"),
          latestRunCompletedAt: DateTime.makeUnsafe(baseMs - 10_000),
          updatedAt: DateTime.makeUnsafe(baseMs - 10_000),
          archivedAt: null,
          settledOverride: null,
          pendingRuntimeRequest: null,
          limitRecovery: null,
          snoozedUntil: null,
        };

        const layer = UsageLimitRecoveryWorker.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Scheduler.layer,
              Layer.mock(ServerConfig.ServerConfig)({ stateDir } as never),
              Layer.mock(ProviderRegistry.ProviderRegistry)({
                getProviders: Effect.succeed(makeHealthyProviders(checkedIso, resetIso)),
              }),
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getLimitRecoveryCandidates: () => Effect.succeed([candidate]),
                getLimitRecoveryWakeAt: () => Effect.succeed(null),
              }),
              Layer.mock(ThreadManagement.ThreadManagementService)({
                listActiveShellIndex: () => Effect.succeed([]),
                dispatch: (command) =>
                  Effect.sync(() => {
                    dispatched.push(command as OrchestrationV2Command);
                    if (command.type === "message.dispatch") {
                      Queue.offerUnsafe(done, undefined);
                    }
                    return { sequence: dispatched.length, storedEvents: [] } as never;
                  }),
              }),
              Layer.mock(Orchestrator.OrchestratorV2)({
                streamDomainEvents: Stream.never,
                getThreadRecords: () =>
                  Effect.succeed({
                    thread: {
                      id: candidate.id,
                      projectId: ProjectId.make("project:failover"),
                      title: "Long limit thread",
                      tags: [],
                      worktreePath: null,
                      lineage: { relationshipToParent: "standalone" },
                      delegatedFrom: undefined,
                      modelSelection: {
                        instanceId: ProviderInstanceId.make("codex"),
                        model: "gpt-6.3-astra",
                      },
                    },
                    messages: [],
                  } as unknown as OrchestrationV2ThreadProjection),
                autoArmLimitRecovery: (input) =>
                  Effect.sync(() => {
                    armed.push(input);
                  }),
              }),
              Layer.mock(ServerSettings.ServerSettingsService)({
                getSettings: Effect.succeed({
                  autoResumeLimitedThreads: true,
                  snoozeLimitedThreads: false,
                } as never),
                streamChanges: Stream.never,
              }),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          yield* Queue.take(done);
          assert.equal(armed.length, 0);
          assert.equal(dispatched.length, 1);
          assert.equal(dispatched[0]?.type, "message.dispatch");
          if (dispatched[0]?.type === "message.dispatch") {
            assert.isUndefined(dispatched[0].usageLimitContinuationOfRunId);
            assert.equal(dispatched[0].modelSelection?.instanceId, "antigravity");
            assert.equal(dispatched[0].modelSelection?.model, "gemini-4-neon");
            assert.deepEqual(dispatched[0].modelSelection?.options, [
              { id: "thought_level", value: "high" },
            ]);
            assert.equal(dispatched[0].dispatchMode.type, "start_immediately");
            assert.isTrue(dispatched[0].text.includes("antigravity/gemini-4-neon"));
          }
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "falls back to native autoArmLimitRecovery on short reset or when balancer is disabled",
    () =>
      Effect.gen(function* () {
        const baseMs = Date.parse("2026-12-09T02:00:00.000Z");
        yield* TestClock.setTime(baseMs);
        const checkedIso = DateTime.formatIso(DateTime.makeUnsafe(baseMs - 60_000));

        for (const scenario of [
          { enabled: true, resetOffsetMs: 20 * 60_000 },
          { enabled: false, resetOffsetMs: 5 * 24 * HOUR_MS },
        ]) {
          resetDispatchBalancerStateForTests();
          const resetIso = DateTime.formatIso(DateTime.makeUnsafe(baseMs + scenario.resetOffsetMs));
          const stateDir = setupFailoverStateDir(scenario.enabled);
          const dispatched: Array<OrchestrationV2Command> = [];
          const armed = yield* Queue.unbounded<unknown>();

          const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
            id: ThreadId.make("thread:fallback-limit"),
            status: "failed",
            lastErrorClass: "usage_limit",
            usageLimitResetAt: resetIso,
            latestRunId: RunId.make("run:fallback-limit"),
            latestRunCompletedAt: DateTime.makeUnsafe(baseMs - 10_000),
            updatedAt: DateTime.makeUnsafe(baseMs - 10_000),
            archivedAt: null,
            settledOverride: null,
            pendingRuntimeRequest: null,
            limitRecovery: null,
            snoozedUntil: null,
          };

          const layer = UsageLimitRecoveryWorker.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Scheduler.layer,
                Layer.mock(ServerConfig.ServerConfig)({ stateDir } as never),
                Layer.mock(ProviderRegistry.ProviderRegistry)({
                  getProviders: Effect.succeed(makeHealthyProviders(checkedIso, resetIso)),
                }),
                Layer.mock(ProjectionStore.ProjectionStoreV2)({
                  getLimitRecoveryCandidates: () => Effect.succeed([candidate]),
                  getLimitRecoveryWakeAt: () => Effect.succeed(null),
                }),
                Layer.mock(ThreadManagement.ThreadManagementService)({
                  listActiveShellIndex: () => Effect.succeed([]),
                  dispatch: (command) =>
                    Effect.sync(() => {
                      dispatched.push(command as OrchestrationV2Command);
                      return { sequence: dispatched.length, storedEvents: [] } as never;
                    }),
                }),
                Layer.mock(Orchestrator.OrchestratorV2)({
                  streamDomainEvents: Stream.never,
                  getThreadRecords: () =>
                    Effect.succeed({
                      thread: {
                        id: candidate.id,
                        projectId: ProjectId.make("project:failover"),
                        title: "Fallback thread",
                        tags: [],
                        worktreePath: null,
                        lineage: { relationshipToParent: "standalone" },
                        delegatedFrom: undefined,
                        modelSelection: {
                          instanceId: ProviderInstanceId.make("codex"),
                          model: "gpt-6.3-astra",
                        },
                      },
                      messages: [],
                    } as unknown as OrchestrationV2ThreadProjection),
                  autoArmLimitRecovery: (input) => Queue.offer(armed, input).pipe(Effect.asVoid),
                }),
                Layer.mock(ServerSettings.ServerSettingsService)({
                  getSettings: Effect.succeed({
                    autoResumeLimitedThreads: true,
                    snoozeLimitedThreads: false,
                  } as never),
                  streamChanges: Stream.never,
                }),
              ),
            ),
          );

          yield* Effect.gen(function* () {
            yield* Queue.take(armed);
            assert.equal(dispatched.length, 0);
          }).pipe(Effect.provide(layer));
        }
      }),
  );

  it.effect(
    "real OrchestratorV2 integration: usage_limit failover and Web-echoed turn_boundary failover both switch provider and start a new run",
    () =>
      Effect.gen(function* () {
        const baseMs = Date.parse("2026-12-09T02:00:00.000Z");
        yield* TestClock.setTime(baseMs);
        const resetIso = DateTime.formatIso(DateTime.makeUnsafe(baseMs + 5 * 24 * HOUR_MS));
        const checkedIso = DateTime.formatIso(DateTime.makeUnsafe(baseMs - 60_000));
        const stateDir = setupFailoverStateDir(true);
        const cwd = yield* checkpointWorkspace("usage-limit-failover-e2e");

        const makeTestAdapter = (
          instanceIdStr: string,
          driverStr: string,
          defaultModel: string,
          onTurnStart?: (
            turn: ProviderAdapter.ProviderAdapterV2TurnInput,
            events: Queue.Queue<ProviderAdapter.ProviderAdapterV2Event>,
          ) => Effect.Effect<void>,
        ): ProviderAdapter.ProviderAdapterV2["Service"] => {
          const instId = ProviderInstanceId.make(instanceIdStr);
          const drv = ProviderDriverKind.make(driverStr);
          return {
            instanceId: instId,
            driver: drv,
            getCapabilities: () => Effect.succeed(ClaudeProviderCapabilitiesV2),
            planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
            openSession: (input) =>
              Effect.gen(function* () {
                const now = yield* DateTime.now;
                const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
                return {
                  instanceId: instId,
                  driver: drv,
                  providerSessionId: input.providerSessionId,
                  providerSession: {
                    id: input.providerSessionId,
                    driver: drv,
                    providerInstanceId: instId,
                    status: "ready",
                    cwd,
                    model: defaultModel,
                    capabilities: ClaudeProviderCapabilitiesV2,
                    createdAt: now,
                    updatedAt: now,
                    lastError: null,
                  },
                  events: Stream.fromQueue(events),
                  ensureThread: ({ threadId }) =>
                    Effect.succeed({
                      id: ProviderThreadId.make(`provider-thread:${instanceIdStr}:${threadId}`),
                      driver: drv,
                      providerInstanceId: instId,
                      providerSessionId: input.providerSessionId,
                      appThreadId: threadId,
                      ownerNodeId: null,
                      nativeThreadRef: {
                        driver: drv,
                        nativeId: `native:${instanceIdStr}:${threadId}`,
                        strength: "strong",
                      },
                      nativeConversationHeadRef: null,
                      status: "idle",
                      firstRunOrdinal: null,
                      lastRunOrdinal: null,
                      handoffIds: [],
                      forkedFrom: null,
                      createdAt: now,
                      updatedAt: now,
                    }),
                  resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
                  startTurn: (turn) =>
                    Effect.gen(function* () {
                      const startedAt = yield* DateTime.now;
                      yield* Queue.offer(events, {
                        type: "provider_turn.updated",
                        driver: drv,
                        providerTurn: {
                          id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                          providerThreadId: turn.providerThread.id,
                          nodeId: turn.rootNodeId,
                          runAttemptId: turn.attemptId,
                          nativeTurnRef: null,
                          ordinal: turn.providerTurnOrdinal,
                          status: "running",
                          startedAt,
                          completedAt: null,
                        },
                      });
                      if (onTurnStart) {
                        yield* onTurnStart(turn, events);
                      }
                    }),
                  steerTurn: () => Effect.die("unused"),
                  interruptTurn: () => Effect.void,
                  respondToRuntimeRequest: () => Effect.die("unused"),
                  readThreadSnapshot: () => Effect.die("unused"),
                  rollbackThread: () => Effect.die("unused"),
                  forkThread: () => Effect.die("unused"),
                };
              }),
          };
        };

        const codexTurns: Array<ProviderAdapter.ProviderAdapterV2TurnInput> = [];
        const agyTurns: Array<ProviderAdapter.ProviderAdapterV2TurnInput> = [];
        const codexAdapter = makeTestAdapter("codex", "codex", "gpt-6.3-astra", (turn, events) =>
          Effect.gen(function* () {
            codexTurns.push(turn);
            const now = yield* DateTime.now;
            const turnId = ProviderTurnId.make(`provider-turn:${turn.attemptId}`);
            yield* Queue.offer(events, {
              type: "provider_turn.updated",
              driver: ProviderDriverKind.make("codex"),
              providerTurn: {
                id: turnId,
                providerThreadId: turn.providerThread.id,
                nodeId: turn.rootNodeId,
                runAttemptId: turn.attemptId,
                nativeTurnRef: null,
                ordinal: turn.providerTurnOrdinal,
                status: "failed",
                startedAt: now,
                completedAt: now,
              },
            });
            yield* Queue.offer(events, {
              type: "turn.terminal",
              driver: ProviderDriverKind.make("codex"),
              providerThreadId: turn.providerThread.id,
              providerTurnId: turnId,
              runOrdinal: turn.runOrdinal,
              failureItemOrdinal: 1,
              status: "failed",
              failure: {
                class: "usage_limit",
                message: "Weekly usage limit reached",
                code: null,
                retryable: null,
                resetAt: resetIso,
              },
              threadDisposition: "reusable",
            });
          }),
        );
        const agyAdapter = makeTestAdapter("antigravity", "antigravity", "gemini-4-neon", (turn) =>
          Effect.sync(() => {
            agyTurns.push(turn);
          }),
        );

        const sweeps = new Map<string, Effect.Effect<void>>();
        const layerAdapters = ProviderAdapterRegistry.layerFromAdapters([codexAdapter, agyAdapter]);
        const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
          { name: "cn-failover-e2e" },
          layerAdapters,
          { runEffectWorker: false },
        );
        const providersLayer = Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed(makeHealthyProviders(checkedIso, resetIso)),
        });
        const configLayer = Layer.mock(ServerConfig.ServerConfig)({ stateDir } as never);
        const projectsLayer = Layer.mock(ProjectService.ProjectService)({});
        const settingsLayer = ServerSettings.layerTest({
          autoResumeLimitedThreads: true,
          providerInstances: {
            [ProviderInstanceId.make("codex")]: {
              driver: ProviderDriverKind.make("codex"),
              displayName: "Codex",
              enabled: true,
              config: {},
            } as never,
            [ProviderInstanceId.make("antigravity")]: {
              driver: ProviderDriverKind.make("antigravity"),
              displayName: "Antigravity",
              enabled: true,
              config: {},
            } as never,
          },
        });
        const sqliteLayer = SqlitePersistence.layerMemory;
        const layerOrchestration = Layer.merge(
          layerOrchestrator,
          ThreadManagement.layer.pipe(
            Layer.provide(layerOrchestrator),
            Layer.provide(settingsLayer),
            Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(sqliteLayer))),
          ),
        );
        const layerRecovery = UsageLimitRecoveryWorker.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(Scheduler.Scheduler, {
                register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
                  Effect.gen(function* () {
                    const context = yield* Effect.context<R>();
                    sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
                  }),
              }),
              settingsLayer,
            ),
          ),
        );
        const fullLayer = layerRecovery.pipe(
          Layer.provideMerge(layerOrchestration),
          Layer.provide(
            Layer.mergeAll(
              layerAdapters,
              providersLayer,
              configLayer,
              projectsLayer,
              NodeServices.layer,
              NodeCrypto.layer,
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const projectId = ProjectId.make("project:e2e");
          const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
            orchestrator.streamDomainEvents.pipe(
              Stream.filter(predicate),
              Stream.take(1),
              Stream.runDrain,
              Effect.forkScoped,
            );

          // Scenario 1: usage_limit failure with 5-day reset -> real Orchestrator switches & starts run #2 on antigravity
          const threadId1 = ThreadId.make("thread:e2e-usage-limit");
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("cmd:create:1"),
            threadId: threadId1,
            projectId,
            title: "E2E Usage Limit Thread",
            modelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-6.3-astra",
            },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          const run1Failed = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.threadId === threadId1 &&
              event.payload.status === "failed",
          );
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd:msg:1"),
            threadId: threadId1,
            messageId: MessageId.make("msg:1"),
            text: "Start task on codex",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          yield* Fiber.join(run1Failed);
          yield* worker.drain();

          const afterFail = yield* orchestrator.getThreadProjection(threadId1);
          assert.equal(afterFail.runs.length, 1);
          assert.equal(afterFail.runs[0]?.status, "failed");

          const sweep = sweeps.get("usage-limit-recovery");
          assert.isDefined(sweep);
          yield* sweep!;
          yield* worker.drain();

          const afterFailover = yield* orchestrator.getThreadProjection(threadId1);
          assert.equal(afterFailover.thread.providerInstanceId, "antigravity");
          assert.equal(afterFailover.thread.modelSelection.model, "gemini-4-neon");
          assert.isUndefined(afterFailover.thread.limitRecovery);
          assert.equal(afterFailover.runs.length, 2);
          assert.equal(afterFailover.runs[1]?.providerInstanceId, "antigravity");
          assert.equal(afterFailover.runs[1]?.modelSelection.model, "gemini-4-neon");
          assert.notEqual(afterFailover.runs[1]?.status, "failed");
          assert.equal(agyTurns.length, 1);

          // Scenario 2: idle Codex thread at turn boundary with Web-echoed modelSelection -> atomically switches to antigravity
          const threadId2 = ThreadId.make("thread:e2e-turn-boundary");
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("cmd:create:2"),
            threadId: threadId2,
            projectId,
            title: "E2E Turn Boundary Thread",
            modelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-6.3-astra",
            },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          yield* threads.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd:msg:2"),
            threadId: threadId2,
            messageId: MessageId.make("msg:2"),
            modelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-6.3-astra",
            },
            text: "Continue on next turn",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();

          const afterBoundary = yield* orchestrator.getThreadProjection(threadId2);
          assert.equal(afterBoundary.thread.providerInstanceId, "antigravity");
          assert.equal(afterBoundary.thread.modelSelection.model, "gemini-4-neon");
          assert.equal(afterBoundary.runs.length, 1);
          assert.equal(afterBoundary.runs[0]?.providerInstanceId, "antigravity");
          assert.equal(afterBoundary.runs[0]?.modelSelection.model, "gemini-4-neon");
          assert.equal(codexTurns.length, 1);
          assert.equal(agyTurns.length, 2);
        }).pipe(Effect.provide(fullLayer));
      }),
  );
});
