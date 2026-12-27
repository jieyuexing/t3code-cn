// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2AppThread,
  type OrchestrationV2CheckpointScope,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { T3_PROJECT_FILE_NAME } from "@t3tools/contracts/t3ProjectFile";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { buildT3ProjectFileJsonSchema, parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as CheckpointCaptureService from "./CheckpointCaptureService.ts";
import { isCheckpointsDisabledCn } from "./checkpointDisabled.cn.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as DelegateLaunches from "./DelegateLaunches.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as RunExecutionService from "./RunExecutionService.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadViewers from "./ThreadViewers.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";

const projectId = ProjectId.make("project:checkpoint-disabled-cn");
const providerInstanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.4",
} as const;

const writeT3Json = (dir: string, contents: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.writeFileString(path.join(dir, T3_PROJECT_FILE_NAME), contents);
  });

const makeTempDir = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "t3-checkpoint-disabled-" });
});

const layerProjectionTest = Layer.mergeAll(
  NodeServices.layer,
  ThreadCommandExecutor.layer,
  ProjectionStore.layer.pipe(
    Layer.provide(NodeCrypto.layer),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  ),
  SqlitePersistence.layerMemory,
);

const seedCaptureState = Effect.fn("seedCaptureState")(function* (input: {
  readonly suffix: string;
  readonly cwd: string;
}) {
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  const threadId = ThreadId.make(`thread:checkpoint-disabled:${input.suffix}`);
  const runId = RunId.make(`run:checkpoint-disabled:${input.suffix}`);
  const scopeId = CheckpointScopeId.make(`scope:checkpoint-disabled:${input.suffix}`);
  const rootNodeId = NodeId.make(`node:checkpoint-disabled:${input.suffix}`);
  const providerThreadId = ProviderThreadId.make(
    `provider-thread:checkpoint-disabled:${input.suffix}`,
  );
  const event = { threadId, occurredAt: now };

  const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
    {
      ...event,
      id: EventId.make(`event:checkpoint-disabled:${input.suffix}:thread`),
      type: "thread.created",
      payload: {
        createdBy: "user",
        creationSource: "web",
        id: threadId,
        projectId,
        title: "Disable checkpoints",
        providerInstanceId,
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: input.cwd,
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: threadId,
        },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
    },
    {
      ...event,
      id: EventId.make(`event:checkpoint-disabled:${input.suffix}:provider-thread`),
      type: "provider-thread.updated",
      driver,
      providerInstanceId,
      payload: {
        id: providerThreadId,
        driver,
        providerInstanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      },
    },
    {
      ...event,
      id: EventId.make(`event:checkpoint-disabled:${input.suffix}:run`),
      type: "run.updated",
      runId,
      payload: {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId,
        modelSelection,
        providerThreadId,
        userMessageId: MessageId.make(`message:checkpoint-disabled:${input.suffix}`),
        rootNodeId,
        activeAttemptId: null,
        status: "waiting",
        requestedAt: now,
        startedAt: now,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      },
    },
    {
      ...event,
      id: EventId.make(`event:checkpoint-disabled:${input.suffix}:node`),
      type: "node.updated",
      runId,
      nodeId: rootNodeId,
      payload: {
        id: rootNodeId,
        threadId,
        runId,
        parentNodeId: null,
        rootNodeId,
        kind: "root_turn",
        status: "waiting",
        countsForRun: true,
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: scopeId,
        startedAt: now,
        completedAt: null,
      },
    },
    {
      ...event,
      id: EventId.make(`event:checkpoint-disabled:${input.suffix}:scope`),
      type: "checkpoint-scope.created",
      runId,
      nodeId: rootNodeId,
      payload: {
        id: scopeId,
        threadId,
        runId,
        nodeId: rootNodeId,
        parentScopeId: null,
        providerThreadId,
        kind: "root_run",
        ordinalWithinParent: 0,
        advancesAppRunCount: true,
        cwd: input.cwd,
        createdAt: now,
      },
    },
  ];
  yield* Effect.forEach(events, (candidate) => projectionStore.apply(candidate));
  return { threadId, runId, scopeId };
});

it.layer(NodeServices.layer)("isCheckpointsDisabledCn and T3ProjectFile schema", (it) => {
  it.effect("returns false when cwd is empty, nullish, missing, or t3.json does not exist", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* makeTempDir;
        assert.equal(yield* isCheckpointsDisabledCn(undefined), false);
        assert.equal(yield* isCheckpointsDisabledCn(null), false);
        assert.equal(yield* isCheckpointsDisabledCn(""), false);
        assert.equal(yield* isCheckpointsDisabledCn(`${dir}/missing-subdir`), false);
        assert.equal(yield* isCheckpointsDisabledCn(dir), false);
      }),
    ),
  );

  it.effect("handles omitted, false, true, JSONC, malformed JSON, and invalid types", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* makeTempDir;

        yield* writeT3Json(dir, `{ "defaultThreadEnvMode": "local" }`);
        assert.equal(yield* isCheckpointsDisabledCn(dir), false);

        yield* writeT3Json(dir, `{ "disableCheckpoints": false }`);
        assert.equal(yield* isCheckpointsDisabledCn(dir), false);

        yield* writeT3Json(dir, `{ "disableCheckpoints": true }`);
        assert.equal(yield* isCheckpointsDisabledCn(dir), true);

        yield* writeT3Json(
          dir,
          `{
            // disable checkpoints for huge repo
            "disableCheckpoints": true,
          }`,
        );
        assert.equal(yield* isCheckpointsDisabledCn(dir), true);

        yield* writeT3Json(dir, `{ not valid json`);
        assert.equal(yield* isCheckpointsDisabledCn(dir), false);

        yield* writeT3Json(dir, `{ "disableCheckpoints": "true" }`);
        assert.equal(yield* isCheckpointsDisabledCn(dir), false);
      }),
    ),
  );

  it("exposes optional boolean disableCheckpoints in T3ProjectFile JSON schema without breaking existing files", () => {
    const schema = buildT3ProjectFileJsonSchema() as {
      properties?: Record<string, { type?: string }>;
      required?: ReadonlyArray<string>;
    };
    assert.equal(schema.properties?.disableCheckpoints?.type, "boolean");
    assert.equal(schema.required?.includes("disableCheckpoints") ?? false, false);
    assert.deepEqual(parseT3ProjectFile(`{ "defaultThreadEnvMode": "worktree" }`), {
      defaultThreadEnvMode: "worktree",
    });
    assert.deepEqual(parseT3ProjectFile(`{ "disableCheckpoints": true }`), {
      disableCheckpoints: true,
    });
  });
});

it.layer(layerProjectionTest)("CheckpointCaptureServiceV2 with disableCheckpoints", (it) => {
  it.effect(
    "skips Git commands and nested repository scanning while committing missing checkpoint",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
          const dir = yield* makeTempDir;
          yield* writeT3Json(dir, `{ "disableCheckpoints": true }`);

          const { threadId, runId, scopeId } = yield* seedCaptureState({
            suffix: "real-checkpoint-service",
            cwd: dir,
          });
          const failOnGitOrScan = () =>
            Effect.die("disableCheckpoints must skip Git and repository scanning");
          const layerCapture = CheckpointCaptureService.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
                CheckpointService.layer.pipe(
                  Layer.provide(
                    Layer.mergeAll(
                      IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
                      NodeCrypto.layer,
                      NodeServices.layer,
                      Layer.mock(WorkspaceFolders.WorkspaceFolders)({
                        forThread: failOnGitOrScan,
                        submodules: failOnGitOrScan,
                      }),
                      Layer.mock(CheckpointStore.CheckpointStore)({
                        isGitRepository: failOnGitOrScan,
                        captureCheckpoint: failOnGitOrScan,
                        hasCheckpointRef: failOnGitOrScan,
                        resolveCleanHead: failOnGitOrScan,
                      }),
                    ),
                  ),
                ),
                Layer.mock(EventSink.EventSinkV2)({
                  commitCommand: (input) =>
                    Effect.forEach(input.events, (committed) =>
                      projectionStore.apply(committed),
                    ).pipe(Effect.as({ committed: true } as never), Effect.orDie),
                }),
              ),
            ),
          );

          yield* CheckpointCaptureService.CheckpointCaptureServiceV2.use((service) =>
            service.execute({ threadId, runId, scopeId }),
          ).pipe(Effect.provide(layerCapture));

          const { checkpoints, runs } = yield* projectionStore.getThreadRecords(threadId, [
            "runs",
            "checkpoints",
          ]);
          assert.equal(runs[0]?.status, "completed");
          const checkpoint = checkpoints.find(
            (candidate) => candidate.id === runs[0]?.checkpointId,
          );
          assert.equal(checkpoint?.status, "missing");
          assert.deepEqual(checkpoint?.files, []);
        }),
      ),
  );

  it.effect(
    "passes forceMissing matching disableCheckpoints and preserves default capture when false",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
          const dirDisabled = yield* makeTempDir;
          const dirDefault = yield* makeTempDir;
          yield* writeT3Json(dirDisabled, `{ "disableCheckpoints": true }`);
          yield* writeT3Json(dirDefault, `{ "disableCheckpoints": false }`);

          const runCaptureWithSpy = (suffix: string, cwd: string) =>
            Effect.gen(function* () {
              const { threadId, runId, scopeId } = yield* seedCaptureState({ suffix, cwd });
              const calls = yield* Ref.make<{
                repositoryScopes: number;
                materializeForceMissing: ReadonlyArray<boolean | undefined>;
                captureForceMissing: ReadonlyArray<boolean | undefined>;
              }>({
                repositoryScopes: 0,
                materializeForceMissing: [],
                captureForceMissing: [],
              });

              const layerCapture = CheckpointCaptureService.layer.pipe(
                Layer.provide(
                  Layer.mergeAll(
                    IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
                    Layer.mock(CheckpointService.CheckpointServiceV2)({
                      repositoryScopes: () =>
                        Ref.update(calls, (prev) => ({
                          ...prev,
                          repositoryScopes: prev.repositoryScopes + 1,
                        })).pipe(Effect.as([])),
                      capturesSoFar: () => Effect.succeed(0),
                      hitSizeLimit: () => Effect.succeed(false),
                      materializeBaselineCheckpoint: (input) =>
                        Ref.update(calls, (prev) => ({
                          ...prev,
                          materializeForceMissing: [
                            ...prev.materializeForceMissing,
                            input.forceMissing,
                          ],
                        })).pipe(
                          Effect.as({
                            id: `checkpoint:baseline:${suffix}` as never,
                            threadId,
                            scopeId,
                            runId: null,
                            nodeId: input.nodeId,
                            parentCheckpointId: null,
                            ordinalWithinScope: input.ordinalWithinScope,
                            appRunOrdinal: null,
                            ref: `refs/t3/test/${suffix}/0` as never,
                            status: input.forceMissing ? "missing" : "ready",
                            files: [],
                            capturedAt: input.capturedAt,
                          }),
                        ),
                      capture: (input) =>
                        Ref.update(calls, (prev) => ({
                          ...prev,
                          captureForceMissing: [...prev.captureForceMissing, input.forceMissing],
                        })).pipe(
                          Effect.as({
                            id: `checkpoint:turn:${suffix}` as never,
                            threadId,
                            scopeId,
                            runId: input.runId,
                            nodeId: input.nodeId,
                            parentCheckpointId: null,
                            ordinalWithinScope: input.ordinalWithinScope,
                            appRunOrdinal: input.appRunOrdinal,
                            ref: `refs/t3/test/${suffix}/1` as never,
                            status: input.forceMissing ? "missing" : "ready",
                            files: [],
                            capturedAt: input.capturedAt,
                          }),
                        ),
                    }),
                    Layer.mock(EventSink.EventSinkV2)({
                      commitCommand: (input) =>
                        Effect.forEach(input.events, (committed) =>
                          projectionStore.apply(committed),
                        ).pipe(Effect.as({ committed: true } as never), Effect.orDie),
                    }),
                  ),
                ),
              );

              yield* CheckpointCaptureService.CheckpointCaptureServiceV2.use((service) =>
                service.execute({ threadId, runId, scopeId }),
              ).pipe(Effect.provide(layerCapture));

              return yield* Ref.get(calls);
            });

          const disabledCalls = yield* runCaptureWithSpy("spy-disabled", dirDisabled);
          assert.equal(disabledCalls.repositoryScopes, 0);
          assert.deepEqual(disabledCalls.materializeForceMissing, [true]);
          assert.deepEqual(disabledCalls.captureForceMissing, [true]);

          const defaultCalls = yield* runCaptureWithSpy("spy-default", dirDefault);
          assert.equal(defaultCalls.repositoryScopes, 1);
          assert.deepEqual(defaultCalls.materializeForceMissing, [false]);
          assert.deepEqual(defaultCalls.captureForceMissing, [false]);
        }),
      ),
  );
});

it.layer(NodeServices.layer)("RunExecutionServiceV2.forkBaseline with disableCheckpoints", (it) => {
  it.effect("skips captureBaseline when t3.json disables checkpoints and runs it otherwise", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dirDisabled = yield* makeTempDir;
        const dirEnabled = yield* makeTempDir;
        yield* writeT3Json(dirDisabled, `{ "disableCheckpoints": true }`);

        const baselineCalls = yield* Ref.make<ReadonlyArray<string>>([]);
        const layerExecution = RunExecutionService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              ThreadViewers.layer,
              McpAppModelContext.layerEmpty,
              PreviewAgentActivity.layer,
              DelegateLaunches.layer.pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty)),
              Layer.mock(CheckpointService.CheckpointServiceV2)({
                captureBaseline: (input) =>
                  Ref.update(baselineCalls, (cwds) => [...cwds, input.scope.cwd]),
              }),
              Layer.mock(TurnItemPositionStore.TurnItemPositionStoreV2)({
                allocate: () => Effect.succeed(1),
              }),
              Layer.mock(EventSink.EventSinkV2)({
                consumeProviderEvents: (source, process, after) =>
                  source.pipe(
                    Stream.mapEffect((event) => process(event).pipe(Effect.andThen(after))),
                    Stream.takeUntil(Boolean),
                    Stream.runDrain,
                  ),
              }),
              IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
              ThreadCommandExecutor.layer,
              Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
                ingestNormalized: () => Effect.succeed([]),
              }),
              ServerSettings.layerTest(),
            ),
          ),
        );

        const now = yield* DateTime.now;
        const runBaseline = (suffix: string, cwd: string) =>
          Effect.gen(function* () {
            const threadId = ThreadId.make(`thread:run-exec-disabled:${suffix}`);
            const runId = RunId.make(`run:run-exec-disabled:${suffix}`);
            const scopeId = CheckpointScopeId.make(`scope:run-exec-disabled:${suffix}`);
            const nodeId = NodeId.make(`node:run-exec-disabled:${suffix}`);
            const providerThreadId = ProviderThreadId.make(
              `provider-thread:run-exec-disabled:${suffix}`,
            );
            const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
            const waitBaseline = yield* runExecution.forkBaseline({
              appThread: {
                id: threadId,
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: threadId,
                },
              } as OrchestrationV2AppThread,
              run: {
                id: runId,
                threadId,
                ordinal: 1,
              } as OrchestrationV2Run,
              checkpointScope: {
                id: scopeId,
                threadId,
                runId,
                nodeId,
                parentScopeId: null,
                providerThreadId,
                kind: "root_run",
                ordinalWithinParent: 0,
                advancesAppRunCount: true,
                cwd,
                createdAt: now,
              } as OrchestrationV2CheckpointScope,
            });
            yield* waitBaseline;
          }).pipe(Effect.provide(layerExecution));

        yield* runBaseline("disabled", dirDisabled);
        assert.deepEqual(yield* Ref.get(baselineCalls), []);

        yield* runBaseline("enabled", dirEnabled);
        assert.deepEqual(yield* Ref.get(baselineCalls), [dirEnabled]);
      }),
    ),
  );
});
