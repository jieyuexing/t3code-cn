import { assert, describe, it } from "@effect/vitest";
import { EventId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PendingSettleScripts from "./PendingSettleScripts.ts";

// Building the layer reads the database as a server start does.
const restart = Effect.service(PendingSettleScripts.PendingSettleScripts).pipe(
  Effect.provide(PendingSettleScripts.layer),
);

const at = "2026-01-02T00:00:00.000Z";

const threadPayload = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    lineage: {},
    title: "t",
    tags: [],
    settledOverride: "settled",
    settledAt: at,
    worktreePath: "/wt",
    deletedAt: null,
    ...overrides,
  });

// What an older server left behind: its events, its projection and its queue, nothing else.
const oldServer = Effect.map(SqlClient.SqlClient, (sql) => {
  let version = 0;
  const event = (threadId: string, type: string, payload = threadPayload(), metadata = "{}") => {
    const eventId = `event:${(version += 1)}`;
    return sql`
      INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version,
        event_type, occurred_at, actor_kind, payload_json, metadata_json, application_event_version)
      VALUES (${eventId}, 'thread', ${threadId}, ${version}, ${type},
        ${at}, 'server', ${payload}, ${metadata}, 2)
    `.pipe(Effect.as(eventId));
  };
  const queue = (threadId: string, payload = threadPayload(), deletedAt: string | null = null) =>
    sql`
      INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title,
        default_provider, runtime_mode, interaction_mode, created_at, updated_at, deleted_at,
        payload_json)
      VALUES (${threadId}, 'project', 't', 'codex', 'full-access', 'default', ${at}, ${at},
        ${deletedAt}, ${payload})
    `.pipe(
      Effect.andThen(sql`
        INSERT INTO pending_settle_scripts (thread_id, settled_at) VALUES (${threadId}, ${at})
      `),
    );
  const prunedThroughHere = sql`
    INSERT INTO orchestration_v2_projection_metadata
      (projection_name, schema_version, last_sequence, updated_at)
    SELECT 'event-log-pruned-through', 2, MAX(sequence), ${at} FROM orchestration_events
  `;
  return { event, queue, prunedThroughHere };
});

const identified = Effect.map(restart, (pending) =>
  pending.unstarted
    .filter((script) => script.settlementId !== null)
    .map((script) => script.threadId as string)
    .toSorted(),
);

describe("PendingSettleScripts", () => {
  it.effect("adopts what an older server queued only where the event log still proves it", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const old = yield* oldServer;
      const settled = (threadId: string, payload?: string, metadata?: string) =>
        old.event(threadId, "thread.settled", payload, metadata);
      const later = (threadId: string, payload?: string) =>
        old.event(threadId, "thread.metadata-updated", payload);

      // At or below the compaction boundary only a stream's last event is sure to be complete.
      yield* settled("head");
      yield* settled("behind");
      yield* later("behind");
      yield* old.prunedThroughHere;

      const mounted = threadPayload({ tags: ["cn:research:thread:main"] });
      yield* settled("intact", mounted);
      yield* settled("renamed");
      yield* later("renamed", threadPayload({ title: "u" }));
      yield* settled("repeated");
      const repeat = yield* settled("repeated");
      for (const threadId of ["head", "behind", "renamed", "repeated"]) yield* old.queue(threadId);
      yield* old.queue("intact", mounted);
      yield* settled("repeat-keeps");
      yield* settled("repeat-keeps", undefined, '{"keepResources":true}');
      yield* old.queue("repeat-keeps");

      yield* later("compacted");
      yield* old.queue("compacted");
      yield* settled("reopened");
      yield* old.queue("reopened", threadPayload({ settledOverride: null }));
      yield* settled("stale-row");
      yield* old.queue("stale-row", threadPayload({ settledAt: "2026-01-03T00:00:00.000Z" }));
      yield* settled("lost-latest", threadPayload({ settledAt: "2026-01-01T00:00:00.000Z" }));
      yield* old.queue("lost-latest");
      yield* settled("moved");
      yield* old.queue("moved", threadPayload({ worktreePath: "/other" }));
      yield* settled("left-and-back");
      yield* later("left-and-back", threadPayload({ settledOverride: "active", settledAt: null }));
      yield* old.queue("left-and-back");
      yield* settled("moved-and-back");
      yield* later("moved-and-back", threadPayload({ worktreePath: "/other" }));
      yield* old.queue("moved-and-back");
      yield* settled("unreadable-later");
      yield* later("unreadable-later", "");
      yield* old.queue("unreadable-later");
      yield* settled("unreadable-event", "");
      yield* old.queue("unreadable-event");
      yield* settled("unreadable-metadata", undefined, "");
      yield* old.queue("unreadable-metadata");
      yield* settled("unreadable-thread");
      yield* old.queue("unreadable-thread", "");
      yield* settled("deleted");
      yield* old.queue("deleted", threadPayload(), at);

      const proven = ["head", "intact", "renamed", "repeated"];
      assert.deepEqual(yield* identified, proven);
      const first = yield* restart;
      assert.equal(
        first.unstarted.find((script) => script.threadId === "repeated")?.settlementId,
        repeat,
      );
      // Changes count from after every old event, so no older record passes; an event that leaves
      // the title and mount alone does not move them.
      const sequences = sql<{ readonly title: number; readonly mount: number }>`
        SELECT title_sequence AS "title", mount_sequence AS "mount"
        FROM cn_thread_history WHERE thread_id = 'intact'
      `;
      const [adopted] = yield* sequences;
      const [head] = yield* sql<{ readonly sequence: number }>`
        SELECT MAX(sequence) AS "sequence" FROM orchestration_events
      `;
      assert.deepEqual(adopted, { title: head!.sequence + 1, mount: head!.sequence + 1 });
      yield* later("unrelated");
      yield* later("intact", mounted);
      assert.deepEqual(yield* sequences, [adopted!]);
      // The next start finds them as the first one left them.
      assert.deepEqual(yield* identified, proven);
      // Triggers that were lost for a while cannot vouch for anything, old rows included.
      yield* sql`DROP TRIGGER cn_thread_history_queued`;
      assert.deepEqual(yield* identified, []);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("starts on a database without the projection it would check old rows against", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO pending_settle_scripts (thread_id, settled_at) VALUES ('bare', ${at})`;
      yield* sql`DROP TABLE orchestration_v2_projection_metadata`;
      assert.deepEqual(yield* identified, []);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("continues protecting a worktree when the durable dequeue fails", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("dequeue-failed");
      const settledAt = DateTime.makeUnsafe("2026-01-02T00:00:00.000Z");
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO pending_settle_scripts (thread_id, settled_at)
        VALUES (${threadId}, ${DateTime.formatIso(settledAt)})`;
      const pending = yield* restart;
      yield* sql`
        CREATE TRIGGER reject_dequeue BEFORE DELETE ON pending_settle_scripts
        BEGIN SELECT RAISE(ABORT, 'dequeue failed'); END
      `;
      yield* pending.settle(threadId, null);
      assert.isNotNull(yield* pending.persisted(threadId));
      assert.isTrue(pending.isQueued(threadId, null));
      assert.isTrue(pending.has(threadId));

      yield* sql`DROP TRIGGER reject_dequeue`;
      yield* pending.settle(threadId, null);
      assert.isNull(yield* pending.persisted(threadId));
      assert.isFalse(pending.has(threadId));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("keeps a queued settle script across restarts until it is settled", () =>
    Effect.gen(function* () {
      const queued = ThreadId.make("queued");
      const started = ThreadId.make("started");
      const resettled = ThreadId.make("resettled");
      const settledAt = DateTime.makeUnsafe("2026-01-02T00:00:00.000Z");
      const first = EventId.make("event:first");
      const second = EventId.make("event:second");
      const sql = yield* SqlClient.SqlClient;
      // The settlement's event records its identity and its projection write queues the script.
      const settle = (threadId: ThreadId, settlementId: EventId) =>
        sql`
          INSERT INTO cn_thread_history
            (thread_id, title_sequence, mount_sequence, settle_sequence, settlement_id)
          VALUES (${threadId}, 0, 0, 0, ${settlementId})
          ON CONFLICT (thread_id) DO UPDATE SET settlement_id = excluded.settlement_id
        `.pipe(
          Effect.andThen(sql`
            INSERT INTO pending_settle_scripts (thread_id, settled_at)
            VALUES (${threadId}, ${DateTime.formatIso(settledAt)})
            ON CONFLICT (thread_id) DO UPDATE SET settled_at = excluded.settled_at
          `),
        );
      const pending = yield* restart;
      for (const threadId of [queued, started, resettled]) {
        yield* settle(threadId, first);
        assert.deepEqual(yield* pending.enqueue(threadId, settledAt), { settlementId: first });
      }
      // Reopened and settled again within the same millisecond: only the identity differs.
      yield* settle(resettled, second);
      assert.deepEqual(yield* pending.enqueue(resettled, settledAt), { settlementId: second });
      // A move deleted the row before its settlement was handled: it must not be queued again.
      const moved = ThreadId.make("moved");
      assert.isNull(yield* pending.enqueue(moved, settledAt));
      assert.isFalse(pending.has(moved));
      yield* pending.settle(started, first);
      // A run for the older settlement must not clear the newer one.
      yield* pending.settle(resettled, first);

      const afterRestart = yield* restart;
      assert.deepEqual(
        afterRestart.unstarted.map((script) => [script.threadId, script.settlementId]).toSorted(),
        [
          [queued, first],
          [resettled, second],
        ],
      );
      assert.isTrue(afterRestart.has(queued));
      assert.isFalse(afterRestart.has(started));
      assert.isTrue(afterRestart.isQueued(resettled, second));
      assert.isFalse(afterRestart.isQueued(resettled, first));

      // A run that ends without starting the script keeps the worktree until a run settles it.
      yield* afterRestart.track(queued)(Effect.void);
      assert.isTrue(afterRestart.has(queued));
      yield* afterRestart.settle(queued, first);
      assert.isFalse(afterRestart.has(queued));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});
