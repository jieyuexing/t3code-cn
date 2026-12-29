import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  PlanId,
  ProjectId,
  ProviderSessionId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2DomainEventJson,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { makeSubagentChildThread } from "@t3tools/provider-core/server/subagentProjection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

const threadId = ThreadId.make("thread:ingest-plan");
const instanceId = ProviderInstanceId.make("acp");
const originRunId = RunId.make("run:ingest-plan:origin");
const laterRunId = RunId.make("run:ingest-plan:later");

const plan: OrchestrationV2PlanArtifact = {
  id: PlanId.make("plan:ingest-plan"),
  threadId,
  runId: originRunId,
  nodeId: NodeId.make("node:ingest-plan"),
  status: "active",
  kind: "todo_list",
  steps: [{ id: "1", text: "Count to three", status: "running" }],
};

const layer = (() => {
  const database = SqlitePersistence.layerMemory;
  const stores = Layer.merge(
    EventStore.layer,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer)),
  ).pipe(Layer.provide(database));
  const git = GitVcsDriver.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ingest-plan-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return ProviderEventIngestor.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        database,
        stores,
        EventSink.layer.pipe(Layer.provide(Layer.mergeAll(stores, database))),
        IdAllocator.layer,
        ThreadCommandExecutor.layer,
        ProviderInstanceRegistry.layerEmpty,
      ).pipe(Layer.provideMerge(git)),
    ),
  );
})();

const reportedBy = (runId: RunId) =>
  Effect.gen(function* () {
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const [event] = yield* ingestor.normalize({
      providerSessionId: ProviderSessionId.make("provider-session:ingest-plan"),
      providerInstanceId: instanceId,
      threadId,
      runId,
      event: { type: "plan.updated", driver: ProviderDriverKind.make("acp"), plan },
    });
    assert(event?.type === "plan.updated" && event.payload.kind === "todo_list");
    assert.equal(event.payload.runId, originRunId);
    return event.payload.reportedByRunId;
  });

const createThread = Effect.gen(function* () {
  const now = yield* DateTime.now;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  yield* eventSink.write({
    events: [
      {
        id: yield* idAllocator.allocate.event({ threadId }),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project:ingest-plan"),
          title: "Plan",
          providerInstanceId: instanceId,
          modelSelection: { instanceId, model: "test" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          branchPullRequest: null,
          activeOrderKey: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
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
    ],
  });
});

describe("ProviderEventIngestor plan updates", () => {
  it.effect("records the run that reported each todo list update", () =>
    Effect.gen(function* () {
      yield* createThread;
      assert.equal(yield* reportedBy(laterRunId), laterRunId);
      assert.equal(yield* reportedBy(originRunId), originRunId);
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProviderEventIngestor progress writes", () => {
  it.effect(
    "stores tool nodes, command items and messages exactly as the JSON event codec encodes them",
    () =>
      Effect.gen(function* () {
        yield* createThread;
        const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
        const eventStore = yield* EventStore.EventStoreV2;
        const sql = yield* SqlClient.SqlClient;
        const driver = ProviderDriverKind.make("acp");
        const startedAt = DateTime.makeUnsafe("2026-03-01T10:00:00.123Z");
        const nativeItemRef = { driver, nativeId: "  call-1  ", strength: "strong" as const };
        const node: OrchestrationV2ExecutionNode = {
          id: NodeId.make("node:ingest-tool"),
          threadId,
          runId: null,
          parentNodeId: null,
          rootNodeId: NodeId.make("node:ingest-root"),
          kind: "tool_call",
          status: "running",
          countsForRun: true,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt,
          completedAt: null,
        };
        const item: OrchestrationV2TurnItem = {
          type: "command_execution",
          id: TurnItemId.make("item:ingest-tool"),
          threadId,
          runId: null,
          nodeId: node.id,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef,
          parentItemId: null,
          ordinal: 4,
          status: "completed",
          title: null,
          toolSource: { key: " shell ", name: "Shell", kind: "integration" },
          input: "ls",
          output: "a\nb",
          exitCode: 0,
          startedAt,
          completedAt: DateTime.makeUnsafe("2026-03-01T10:00:01Z"),
          updatedAt: startedAt,
        };
        const message: OrchestrationV2ConversationMessage = {
          createdBy: "agent",
          creationSource: "provider",
          id: MessageId.make("message:ingest-tool"),
          threadId,
          runId: null,
          nodeId: node.id,
          role: "assistant",
          text: "  partial  ",
          attachments: [],
          streaming: true,
          createdAt: startedAt,
          updatedAt: startedAt,
        };
        // Its notification source encodes to a legacy shape, so it cannot be stringified as decoded.
        const notice: OrchestrationV2ConversationMessage = {
          ...message,
          id: MessageId.make("message:ingest-notice"),
          notification: { source: { kind: "subagent" }, outcome: "completed", summary: "Done" },
        };
        const extraNode = { ...node, extra: "dropped" };
        const ingest = (event: ProviderEventIngestor.ProviderEventIngestInput["event"]) =>
          ingestor.ingestNormalized({
            providerSessionId: ProviderSessionId.make("provider-session:ingest-tool"),
            providerInstanceId: instanceId,
            threadId,
            event,
          });
        const stored = [
          ...(yield* ingest({ type: "node.updated", driver, node: extraNode })),
          ...(yield* ingest({ type: "turn_item.updated", driver, turnItem: item })),
          ...(yield* ingest({ type: "message.updated", driver, message })),
          ...(yield* ingest({ type: "message.updated", driver, message: notice })),
        ];
        assert.deepEqual(yield* ingest({ type: "node.updated", driver, node: extraNode }), []);
        assert.equal(stored.length, 4);
        const encode = Schema.encodeEffect(OrchestrationV2DomainEventJson);
        for (const { event, sequence } of stored) {
          const [row] = yield* sql<{
            readonly event_type: string;
            readonly occurred_at: string;
            readonly payload_json: string;
          }>`SELECT event_type, occurred_at, payload_json FROM orchestration_events WHERE sequence = ${sequence}`;
          const encoded = yield* encode(event);
          assert.deepEqual(row, {
            event_type: encoded.type,
            occurred_at: encoded.occurredAt,
            payload_json: JSON.stringify(encoded.payload),
          });
        }
        const replayed = yield* eventStore
          .read({ threadId, afterSequence: stored[0]!.sequence - 1 })
          .pipe(Stream.runCollect);
        assert.deepEqual(replayed, stored);
      }).pipe(Effect.provide(layer)),
  );
});

const driver = ProviderDriverKind.make("claudeAgent");

const setTags = (id: ThreadId, tags: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const thread = yield* projections.getThread(id);
    const now = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        {
          id: yield* idAllocator.allocate.event({ threadId: id }),
          type: "thread.tags-updated",
          threadId: id,
          occurredAt: now,
          payload: { ...thread, tags, updatedAt: now },
        },
      ],
    });
  });

const setParentTags = (tags: ReadonlyArray<string>) => setTags(threadId, tags);

/** Stores a thread with the given lineage as it is, without the ingestor. */
const store = (
  base: OrchestrationV2AppThread,
  id: string,
  lineage: Partial<OrchestrationV2AppThread["lineage"]>,
  over: Partial<OrchestrationV2AppThread> = {},
) =>
  Effect.gen(function* () {
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const thread = {
      ...base,
      ...over,
      id: ThreadId.make(id),
      lineage: { ...base.lineage, ...lineage },
    };
    yield* eventSink.write({
      events: [
        {
          id: yield* idAllocator.allocate.event({ threadId: thread.id }),
          type: "thread.created",
          threadId: thread.id,
          occurredAt: thread.createdAt,
          payload: thread,
        },
      ],
    });
    return thread;
  });

const subagentOf = (parent: string) => ({
  parentThreadId: ThreadId.make(parent),
  relationshipToParent: "subagent" as const,
});

/** A fork of the root, and a coordinator under it that predates any protection. */
const forkWithCoordinator = Effect.gen(function* () {
  const root = yield* turnStartSnapshot;
  const fork = yield* store(root, "thread:F", {
    parentThreadId: root.id,
    relationshipToParent: "fork",
  });
  const coordinator = yield* nativeChild(fork, "thread:coordinator");
  yield* announce(coordinator);
  return { fork, coordinator };
});

const announceUnder = (parent: OrchestrationV2AppThread, id: string) =>
  Effect.gen(function* () {
    const child = yield* nativeChild(parent, id);
    yield* announce(child);
    return yield* storedTags(child.id);
  });

/** The child an adapter builds from the parent snapshot it holds, however old. */
const nativeChild = (parentThread: OrchestrationV2AppThread, id: string) =>
  Effect.gen(function* () {
    return makeSubagentChildThread({
      parentThread,
      childThreadId: ThreadId.make(id),
      parentNodeId: NodeId.make(`node:${id}`),
      activeProviderThreadId: null,
      providerInstanceId: instanceId,
      modelSelection: { instanceId, model: "test" },
      title: id,
      now: yield* DateTime.now,
      createdBy: "agent",
      creationSource: "provider",
    });
  });

const announce = (appThread: OrchestrationV2AppThread, createOnly?: true) =>
  Effect.gen(function* () {
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    return yield* ingestor.ingestNormalized({
      providerSessionId: ProviderSessionId.make("provider-session:ingest-child"),
      providerInstanceId: instanceId,
      threadId,
      event: {
        type: "app_thread.created",
        driver,
        appThread,
        ...(createOnly === undefined ? {} : { createOnly }),
      },
    });
  });

const storedTags = (id: ThreadId) =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    return (yield* projections.getThread(id)).tags ?? [];
  });

const turnStartSnapshot = Effect.gen(function* () {
  yield* createThread;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  return yield* projections.getThread(threadId);
});

describe("ProviderEventIngestor native child protection", () => {
  it.effect("protects a child and grandchild built from snapshots older than the marker", () =>
    Effect.gen(function* () {
      const snapshot = yield* turnStartSnapshot;
      const child = yield* nativeChild(snapshot, "thread:child");
      const grandchild = yield* nativeChild(child, "thread:grandchild");
      yield* setParentTags(["cn:company"]);

      yield* announce(child);
      yield* announce(grandchild);

      assert.deepEqual(yield* storedTags(child.id), ["cn:company"]);
      assert.deepEqual(yield* storedTags(grandchild.id), ["cn:company"]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("protects a new workflow member when only the root gained protection", () =>
    Effect.gen(function* () {
      const root = yield* turnStartSnapshot;
      const coordinator = yield* nativeChild(root, "thread:coordinator");
      yield* announce(coordinator);
      const member = yield* nativeChild(coordinator, "thread:member");
      yield* setParentTags(["cn:company", "cn:grouped:etech", "other"]);
      yield* announce(member);
      assert.deepEqual(yield* storedTags(member.id), ["cn:company"]);
      assert.deepEqual(yield* storedTags(coordinator.id), []);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("adds only the marker for every historic company signal", () =>
    Effect.gen(function* () {
      const snapshot = yield* turnStartSnapshot;
      yield* setParentTags(["mine"]);
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const before = yield* projections.getThread(threadId);
      for (const [index, signal] of ["ETECH", "cn:auto:etech", "cn:auto-visible:etech"].entries()) {
        const child = yield* nativeChild(before, `thread:legacy-${index}`);
        yield* setParentTags([
          "later",
          signal,
          "cn:grouped:etech",
          "cn:research:abc",
          "cn:auto:other",
        ]);
        // A workflow or nested child can be announced again only to the recovery path.
        yield* announce(child, true);
        assert.deepEqual(yield* storedTags(child.id), ["mine", "cn:company"]);
      }
      assert.deepEqual(snapshot.tags ?? [], []);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps protection through repeated events from the stale snapshot", () =>
    Effect.gen(function* () {
      const snapshot = yield* turnStartSnapshot;
      const child = yield* nativeChild(snapshot, "thread:repeat");
      yield* setParentTags(["cn:company"]);
      yield* announce(child);

      assert.deepEqual(yield* announce(child), []);
      assert.deepEqual(yield* announce(child, true), []);
      yield* announce({ ...child, title: "renamed" });
      assert.deepEqual(yield* storedTags(child.id), ["cn:company"]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("decides at creation and leaves stored children alone", () =>
    Effect.gen(function* () {
      const snapshot = yield* turnStartSnapshot;
      const child = yield* nativeChild(snapshot, "thread:earlier");
      yield* announce(child);
      yield* setParentTags(["cn:company"]);
      yield* announce({ ...child, title: "renamed" });
      assert.deepEqual(yield* storedTags(child.id), []);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("leaves other threads and children without a protected parent unchanged", () =>
    Effect.gen(function* () {
      const snapshot = yield* turnStartSnapshot;
      const unprotected = yield* nativeChild(snapshot, "thread:unprotected");
      yield* announce(unprotected);
      assert.deepEqual(yield* storedTags(unprotected.id), []);

      yield* setParentTags(["cn:company"]);
      const orphan = yield* nativeChild(
        { ...snapshot, id: ThreadId.make("thread:missing") },
        "thread:orphan",
      );
      const native = yield* nativeChild(snapshot, "thread:other");
      const fork = {
        ...native,
        id: ThreadId.make("thread:fork"),
        lineage: { ...native.lineage, relationshipToParent: "fork" as const },
      };
      const root = {
        ...snapshot,
        id: ThreadId.make("thread:root"),
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: ThreadId.make("thread:root"),
        },
      };
      for (const appThread of [orphan, fork, root]) {
        yield* announce(appThread);
        assert.deepEqual(yield* storedTags(appThread.id), []);
      }
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProviderEventIngestor native child protection across lineage", () => {
  it.effect("follows a fork's own protection and stops at the fork", () =>
    Effect.gen(function* () {
      const { fork, coordinator } = yield* forkWithCoordinator;
      yield* setTags(fork.id, ["cn:company"]);
      assert.deepEqual(yield* announceUnder(fork, "thread:direct"), ["cn:company"]);
      assert.deepEqual(yield* announceUnder(coordinator, "thread:member"), ["cn:company"]);
      assert.deepEqual(yield* storedTags(coordinator.id), []);
      assert.deepEqual(yield* storedTags(threadId), []);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("does not cross a fork to its protected source", () =>
    Effect.gen(function* () {
      const { fork, coordinator } = yield* forkWithCoordinator;
      yield* setParentTags(["cn:company"]);
      assert.deepEqual(yield* announceUnder(fork, "thread:direct"), []);
      assert.deepEqual(yield* announceUnder(coordinator, "thread:member"), []);
      assert.deepEqual(yield* storedTags(fork.id), []);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("finds protection held only by a middle layer", () =>
    Effect.gen(function* () {
      const root = yield* turnStartSnapshot;
      const outer = yield* store(root, "thread:outer", subagentOf(root.id));
      const middle = yield* store(root, "thread:A", subagentOf(outer.id), { tags: ["etech"] });
      const inner = yield* store(root, "thread:inner", subagentOf(middle.id));
      assert.deepEqual(yield* announceUnder(inner, "thread:new"), ["cn:company"]);
      assert.deepEqual(yield* storedTags(inner.id), []);
      assert.deepEqual(yield* storedTags(outer.id), []);
      assert.deepEqual(yield* storedTags(root.id), []);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("stops at a missing parent or a cycle", () =>
    Effect.gen(function* () {
      const root = yield* turnStartSnapshot;
      yield* setParentTags(["cn:company"]);
      const gap = yield* store(root, "thread:gap", subagentOf("thread:never-stored"));
      assert.deepEqual(yield* announceUnder(gap, "thread:below-gap"), []);

      const first = yield* store(root, "thread:loop-a", subagentOf("thread:loop-b"));
      yield* store(root, "thread:loop-b", subagentOf("thread:loop-a"), { tags: [] });
      assert.deepEqual(yield* announceUnder(first, "thread:in-loop"), []);
      const itself = yield* store(root, "thread:self", subagentOf("thread:self"), { tags: [] });
      assert.deepEqual(yield* announceUnder(itself, "thread:below-self"), []);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("never resolves a remote parent id to a local thread", () =>
    Effect.gen(function* () {
      const root = yield* turnStartSnapshot;
      yield* setParentTags(["cn:company"]);
      const remote = yield* store(
        root,
        "thread:remote-delegated",
        { rootThreadId: ThreadId.make("thread:remote-delegated") },
        {
          tags: [],
          delegatedFrom: {
            environmentId: EnvironmentId.make("environment:elsewhere"),
            threadId: root.id,
            title: "Remote parent",
          },
        },
      );
      assert.deepEqual(yield* announceUnder(remote, "thread:under-remote"), []);
    }).pipe(Effect.provide(layer)),
  );
});
