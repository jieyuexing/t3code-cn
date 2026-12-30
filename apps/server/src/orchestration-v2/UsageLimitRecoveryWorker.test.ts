// oxlint-disable effecttsgo/node-builtin-import -- test fixture setup uses sync fs/path for cn-dispatch-balancer.json.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterEach, assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type OrchestrationV2ServerCommand,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import { type ServerProvider } from "@t3tools/contracts/server";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ServerConfig from "../config.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import {
  CN_DISPATCH_BALANCER_FILE,
  resetDispatchBalancerStateForTests,
} from "../mcp/dispatchBalancer.cn.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as EventSink from "./EventSink.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import {
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const startAt = DateTime.makeUnsafe(startMs);
    const queries = yield* Queue.unbounded<number>();
    const settings = {
      autoResumeLimitedThreads: true,
      snoozeLimitedThreads: false,
    };

    const databaseLayer = SqlitePersistence.layerMemory;
    const baseRuntime = ProviderReplayHarness.layerWithRegistry(
      { name: "usage-limit-recovery-worker" },
      ProviderAdapterRegistry.layerFromAdapters([]),
      { databaseLayer, runEffectWorker: false, settings },
    );
    const observedProjectionStore = Layer.effect(
      ProjectionStore.ProjectionStoreV2,
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        return ProjectionStore.ProjectionStoreV2.of({
          ...store,
          getLimitRecoveryCandidates: (now) =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
              Effect.andThen(store.getLimitRecoveryCandidates(now)),
            ),
        });
      }),
    ).pipe(Layer.provide(baseRuntime));

    const workerDeps = Layer.mergeAll(
      baseRuntime,
      observedProjectionStore,
      Scheduler.layer,
      ServerSettings.layerTest(settings),
    );

    const threadId = ThreadId.make("thread:limit-recovery-idle-sweep");
    const armedRunId = RunId.make("run:limit-recovery-armed");
    const failedRunId = RunId.make("run:limit-recovery-failed");

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      // Seed one armed thread whose resetAt is 60s ahead so SQLite reports a 60s wake time.
      const thread = makeThread(threadId, startAt, {
        limitRecovery: {
          runId: armedRunId,
          resetAt: DateTime.formatIso(DateTime.makeUnsafe(startMs + 60_000)),
          autoResume: true,
        },
      });
      yield* sink.write({
        events: [
          threadCreatedEvent("event:limit-sweep:thread", thread, startAt),
          runEvent(
            "event:limit-sweep:armed-run",
            "run.created",
            makeRun(threadId, armedRunId, startAt, {
              status: "completed",
              completedAt: startAt,
            }),
            startAt,
          ),
        ],
      });

      yield* Layer.build(UsageLimitRecoveryWorker.layer);

      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);

      const streamingEvent: OrchestrationV2DomainEvent = turnItemUpdatedEvent(
        "event:limit-sweep:assistant-delta",
        {
          id: TurnItemId.make("item:limit-sweep:assistant"),
          threadId,
          runId: armedRunId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "running",
          title: null,
          startedAt: DateTime.makeUnsafe(startMs + 60_000),
          completedAt: null,
          updatedAt: DateTime.makeUnsafe(startMs + 60_000),
          type: "assistant_message",
          messageId: MessageId.make("message:limit-sweep:assistant"),
          text: "working",
          streaming: true,
        },
        DateTime.makeUnsafe(startMs + 60_000),
      );
      yield* sink.write({ events: [streamingEvent] });
      yield* TestClock.adjust("30 seconds");

      const failedAt = DateTime.makeUnsafe(startMs + 90_000);
      yield* sink.write({
        events: [
          runEvent(
            "event:limit-sweep:failed-run",
            "run.updated",
            makeRun(threadId, failedRunId, failedAt, {
              ordinal: 2,
              status: "failed",
              completedAt: failedAt,
            }),
            failedAt,
          ),
        ],
      });
      yield* TestClock.adjust("5 seconds");
      // A streaming item does not wake the worker; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(workerDeps));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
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

  it.effect.each([
    { cancel: "after its limit", cancelStatus: "failed", resumed: false },
    { cancel: "as its limit lands", cancelStatus: "cancel_requested", resumed: false },
    { cancel: "never", cancelStatus: null, resumed: true },
  ] as const)(
    "a delegated child whose task is cancelled $cancel resumes at the reset: $resumed",
    ({ cancel, cancelStatus, resumed }) =>
      Effect.gen(function* () {
        const driver = ProviderDriverKind.make("claudeAgent");
        const instanceId = ProviderInstanceId.make("claudeAgent");
        const modelSelection = { instanceId, model: "claude-test" };
        const cwd = yield* checkpointWorkspace("task-cancel-usage-limit");
        let limitInFlight: Effect.Effect<void> = Effect.void;
        const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
        const adapter = McpToolkitSupport.makeScriptedProviderAdapter({
          instanceId,
          driver,
          model: modelSelection.model,
          cwd,
          capabilities: ClaudeProviderCapabilities,
          turns,
          onInterrupt: () => Effect.suspend(() => limitInFlight),
        });
        const sweeps = new Map<string, Effect.Effect<void>>();
        const base = McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "t3-task-cancel-usage-limit-",
          name: "task-cancel-usage-limit",
          adapterRegistry: ProviderAdapterRegistry.layerSingle(adapter),
          settings: { autoResumeLimitedThreads: true },
          environmentDescriptor: descriptorOf(
            EnvironmentId.make("environment:task-cancel-limit"),
            "Task Cancel Limit",
          ),
        });
        const layerTest = Layer.merge(
          OrchestratorMcpService.layer,
          UsageLimitRecoveryWorker.layer.pipe(
            Layer.provide(
              Layer.succeed(Scheduler.Scheduler, {
                register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
                  Effect.gen(function* () {
                    const context = yield* Effect.context<R>();
                    sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
                  }),
              }),
            ),
          ),
        ).pipe(Layer.provideMerge(base));

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const parentThreadId = ThreadId.make("thread:task-cancel-limit-parent");
          // Read the cursor before forking: `streamDomainEvents` reads it only once the fiber
          // runs, so an event committed in between would be missed and the join would hang.
          const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
            eventSink
              .latestSequence()
              .pipe(
                Effect.flatMap((afterSequence) =>
                  orchestrator
                    .streamDomainEventsFrom(afterSequence)
                    .pipe(
                      Stream.filter(predicate),
                      Stream.take(1),
                      Stream.runDrain,
                      Effect.forkScoped,
                    ),
                ),
              );
          const turnRunning = () =>
            watch(
              (event) =>
                event.type === "provider-turn.updated" && event.payload.status === "running",
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-parent"),
            threadId: parentThreadId,
            projectId: ProjectId.make("project:task-cancel-limit"),
            title: "Parent",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          const parentRunning = yield* turnRunning();
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("start-parent"),
            threadId: parentThreadId,
            messageId: MessageId.make("message:start-parent"),
            text: "Delegate a review",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          yield* Fiber.join(parentRunning);
          const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
          const childRunning = yield* turnRunning();
          const delegation = {
            type: "delegated_task.request",
            commandId: CommandId.make("delegate"),
            parentThreadId,
            parentRunId: parentRun.id,
            parentNodeId: parentRun.rootNodeId!,
            task: "Review the change",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            completionWake: "always",
            createdBy: "agent",
            creationSource: "mcp",
          } as const;
          yield* orchestrator.dispatch(delegation);
          yield* worker.drain();
          yield* Fiber.join(childRunning);
          const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
          const childThreadId = task.childThreadId!;
          const child = turns.find((entry) => entry.turn.threadId === childThreadId)!;
          const childTurn = (yield* orchestrator.getThreadProjection(childThreadId))
            .providerTurns[0]!;
          const sweep = Effect.andThen(
            Effect.suspend(() => sweeps.get("usage-limit-recovery")!),
            worker.drain(),
          );
          const scope: McpInvocationScope = {
            environmentId: EnvironmentId.make("environment:task-cancel-limit"),
            requestNamespace: "provider-session:task-cancel-limit",
            thread: {
              threadId: parentThreadId,
              providerSessionId: "provider-session:task-cancel-limit",
              providerInstanceId: instanceId,
            },
            client: undefined,
            capabilities: new Set(["orchestration"]),
            issuedAt: 1,
          };
          const cancelTask = Effect.gen(function* () {
            const result = yield* service.cancelTask(scope, {
              taskId: task.id,
              clientRequestId: "cancel-task",
            });
            yield* worker.drain();
            return result.status;
          });
          const now = yield* DateTime.now;
          const childFailed = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === child.turn.runId &&
              event.payload.status === "failed",
          );
          const hitLimit = Effect.forEach(
            [
              {
                type: "provider_turn.updated",
                driver,
                providerTurn: { ...childTurn, status: "failed", completedAt: now },
              },
              {
                type: "turn.terminal",
                driver,
                providerThreadId: childTurn.providerThreadId,
                providerTurnId: childTurn.id,
                runOrdinal: child.turn.runOrdinal,
                failureItemOrdinal: 1,
                status: "failed",
                failure: {
                  class: "usage_limit",
                  message: "Claude usage limit reached.",
                  code: null,
                  retryable: null,
                  resetAt: DateTime.formatIso(DateTime.add(now, { minutes: 1 })),
                },
                threadDisposition: "reusable",
              },
            ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>,
            (event) => Queue.offer(child.events, event),
            { discard: true },
          );
          let cancelled: string | null = null;
          if (cancel === "as its limit lands") {
            limitInFlight = hitLimit;
            cancelled = yield* cancelTask;
          } else {
            yield* hitLimit;
          }
          yield* Fiber.join(childFailed);
          yield* worker.drain();
          yield* sweep;
          if (cancel === "after its limit") cancelled = yield* cancelTask;
          if (cancel === "never") {
            const sibling = { ...delegation, commandId: CommandId.make("waiting-sibling") };
            yield* orchestrator.dispatch(sibling);
            const siblings = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents;
            const parked = yield* Deferred.make<void>();
            const start = yield* worker
              .runOnce({
                launchSlot: { capacity: 1, release: Deferred.succeed(parked, undefined) },
              })
              .pipe(Effect.forkScoped);
            yield* Deferred.await(parked);
            yield* TestClock.adjust("59 seconds");
            yield* orchestrator.dispatch(sibling);
            assert.deepEqual(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.map(
                (item) => item.id,
              ),
              siblings.map((item) => item.id),
            );
            assert.lengthOf(turns, 2);
            yield* service.cancelTask(scope, {
              taskId: siblings.find((item) => item.id !== task.id)!.id,
              clientRequestId: "cancel-waiting",
            });
            yield* Fiber.join(start);
            yield* TestClock.adjust("1 second");
            assert.lengthOf(turns, 2);
          }
          assert.equal(cancelled, cancelStatus);
          if (cancel !== "never") yield* TestClock.adjust("1 minute");
          yield* sweep;
          const childAfter = yield* orchestrator.getThreadProjection(childThreadId);
          assert.deepEqual(
            childAfter.messages.flatMap((message) =>
              message.role === "user" ? [message.text] : [],
            ),
            resumed ? ["Review the change", "Continue where you left off."] : ["Review the change"],
          );
        }).pipe(Effect.provide(layerTest));
      }),
  );
});

const MODELPACE_ENTRY = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../../../../../..",
  "modelpace/src/index.mjs",
);

afterEach(() => {
  resetDispatchBalancerStateForTests();
});

function setupFailoverStateDir(dir: string, enabled: boolean) {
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
}

function makeHealthyProviders(
  nowIso: string,
  resetIso: string,
  usedPercent: number,
): Array<ServerProvider> {
  return [
    {
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "codex",
      enabled: true,
      status: "ready",
      auth: { status: "authenticated" },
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
            usedPercent,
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
      auth: { status: "authenticated" },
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
  it.effect.each([
    {
      name: "switches model and dispatches continuation immediately on long reset instead of arming sleep",
      enabled: true,
      resetOffsetMs: 5 * 24 * HOUR_MS,
      failover: true,
      checkBoundary: false,
    },
    {
      name: "leaves scheduled failures to the scheduled outcome watcher without arming or resuming",
      enabled: true,
      resetOffsetMs: 5 * 24 * HOUR_MS,
      failover: false,
      checkBoundary: false,
      scheduled: true,
    },
    {
      name: "falls back to native autoArmLimitRecovery on short reset",
      enabled: true,
      resetOffsetMs: 20 * 60_000,
      failover: false,
      checkBoundary: false,
    },
    {
      name: "falls back to native autoArmLimitRecovery when balancer is disabled",
      enabled: false,
      resetOffsetMs: 5 * 24 * HOUR_MS,
      failover: false,
      checkBoundary: false,
    },
    {
      name: "manual next turn switches after a persisted usage limit even if the snapshot still shows 1%",
      enabled: true,
      resetOffsetMs: 5 * 24 * HOUR_MS,
      failover: false,
      checkBoundary: false,
      boundaryAfterLimit: 99,
    },
    {
      name: "manual next turn switches after a usage limit even before the provider refreshes quota",
      enabled: true,
      resetOffsetMs: 5 * 24 * HOUR_MS,
      failover: false,
      checkBoundary: false,
      boundaryAfterLimit: 50,
    },
    {
      name: "real OrchestratorV2 integration: usage_limit failover and Web-echoed turn_boundary failover both switch provider and start a new run",
      enabled: true,
      resetOffsetMs: 5 * 24 * HOUR_MS,
      failover: true,
      checkBoundary: true,
    },
  ])("$name", (scenario) =>
    Effect.gen(function* () {
      const baseMs = Date.parse("2026-12-09T02:00:00.000Z");
      yield* TestClock.setTime(baseMs);
      const resetIso = DateTime.formatIso(DateTime.makeUnsafe(baseMs + scenario.resetOffsetMs));
      const checkedIso = DateTime.formatIso(DateTime.makeUnsafe(baseMs - 60_000));
      const config = yield* ProviderReplayHarness.makeReplayServerConfig("cn-failover").pipe(
        Effect.provide(NodeServices.layer),
      );
      setupFailoverStateDir(config.stateDir, scenario.enabled);
      const dispatched: Array<OrchestrationV2ServerCommand> = [];
      const armed: Array<unknown> = [];
      const cwd = yield* checkpointWorkspace("usage-limit-failover-e2e");

      const makeTestAdapter = (
        instanceIdStr: string,
        driverStr: string,
        defaultModel: string,
        onTurnStart?: (
          turn: ProviderAdapter.ProviderAdapterTurnInput,
          events: Queue.Queue<ProviderAdapter.ProviderAdapterEvent>,
        ) => Effect.Effect<void>,
      ): ProviderAdapter.ProviderAdapter["Service"] => {
        const instId = ProviderInstanceId.make(instanceIdStr);
        const drv = ProviderDriverKind.make(driverStr);
        return {
          instanceId: instId,
          driver: drv,
          getCapabilities: () => Effect.succeed(ClaudeProviderCapabilities),
          planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
          openSession: (input) =>
            Effect.gen(function* () {
              const now = yield* DateTime.now;
              const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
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
                  capabilities: ClaudeProviderCapabilities,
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

      const codexTurns: Array<ProviderAdapter.ProviderAdapterTurnInput> = [];
      const agyTurns: Array<ProviderAdapter.ProviderAdapterTurnInput> = [];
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
      const providersLayer = Layer.effect(
        ProviderRegistry.ProviderRegistry,
        ProviderRegistry.ProviderRegistry.use((registry) =>
          Effect.succeed({
            ...registry,
            getProviders: Effect.succeed(
              makeHealthyProviders(checkedIso, resetIso, scenario.boundaryAfterLimit ?? 100),
            ),
          }),
        ),
      ).pipe(Layer.provide(ProviderRegistry.layerEmpty));
      const configLayer = ServerConfig.layer(config);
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
        Layer.updateService(ThreadManagement.ThreadManagementService, (service) => ({
          ...service,
          dispatch: (command) => {
            dispatched.push(command);
            return service.dispatch(command);
          },
        })),
        Layer.updateService(Orchestrator.OrchestratorV2, (service) => ({
          ...service,
          autoArmLimitRecovery: (input) => {
            armed.push(input);
            return service.autoArmLimitRecovery(input);
          },
        })),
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

        // 先让真实编排器记录限流，再按重置时间和调度开关检查恢复动作。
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
          ...("scheduled" in scenario
            ? {
                messageId: MessageId.make("scheduled-task-message:task:1:scheduled"),
                scheduledTaskId: ScheduledTaskId.make("task"),
              }
            : { messageId: MessageId.make("msg:1") }),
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

        if ("boundaryAfterLimit" in scenario) {
          yield* threads.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd:continue:after-limit"),
            threadId: threadId1,
            messageId: MessageId.make("msg:continue:after-limit"),
            text: "Continue after the provider reported a limit",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          const resumed = yield* orchestrator.getThreadProjection(threadId1);
          assert.lengthOf(resumed.runs, 2);
          assert.equal(resumed.runs[1]?.modelSelection.model, "gemini-4-neon");
          assert.lengthOf(codexTurns, 1);
          assert.lengthOf(agyTurns, 1);
          return;
        }

        const sweep = sweeps.get("usage-limit-recovery");
        assert.isDefined(sweep);
        yield* sweep!;
        yield* worker.drain();

        const afterFailover = yield* orchestrator.getThreadProjection(threadId1);
        if ("scheduled" in scenario) {
          assert.isEmpty(armed);
          assert.isEmpty(dispatched);
          assert.lengthOf(afterFailover.runs, 1);
          return;
        }
        if (!scenario.failover) {
          assert.equal(armed.length, 1);
          assert.equal(dispatched.length, 0);
          assert.equal(afterFailover.thread.limitRecovery?.runId, afterFail.runs[0]?.id);
          assert.equal(afterFailover.thread.limitRecovery?.resetAt, resetIso);
          assert.equal(afterFailover.runs.length, 1);
          return;
        }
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
        assert.equal(afterFailover.thread.providerInstanceId, "antigravity");
        assert.equal(afterFailover.thread.modelSelection.model, "gemini-4-neon");
        assert.isUndefined(afterFailover.thread.limitRecovery);
        assert.equal(afterFailover.runs.length, 2);
        assert.equal(afterFailover.runs[1]?.providerInstanceId, "antigravity");
        assert.equal(afterFailover.runs[1]?.modelSelection.model, "gemini-4-neon");
        assert.notEqual(afterFailover.runs[1]?.status, "failed");
        assert.equal(agyTurns.length, 1);

        if (!scenario.checkBoundary) return;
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
