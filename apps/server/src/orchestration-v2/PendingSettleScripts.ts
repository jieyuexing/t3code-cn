import { EventId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { installThreadHistory } from "./threadHistory.cn.ts";

export interface UnstartedSettleScript {
  readonly threadId: ThreadId;
  readonly settledAt: DateTime.Utc;
  /** The settlement that queued it; null for a row written before settlements were recorded. */
  readonly settlementId: EventId | null;
}

/** The persisted row's settlement. A row's time can repeat, so only this identifies it. */
export interface QueuedSettleScript {
  readonly settlementId: EventId | null;
}

/**
 * Threads whose settle script is queued or running. Settlement closes a thread's terminals before
 * its script gets the server-wide slot, so storage cleanup keeps these worktrees until it does.
 * The queue is persisted until the script's command reaches a shell, so it survives a restart.
 */
export class PendingSettleScripts extends Context.Service<
  PendingSettleScripts,
  {
    readonly has: (threadId: ThreadId) => boolean;
    /** Whether this settlement's script still waits: another thread's script may have covered it. */
    readonly isQueued: (threadId: ThreadId, settlementId: EventId | null) => boolean;
    readonly track: (
      threadId: ThreadId,
    ) => <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    /** Settle scripts that were queued but had not started when the server started. */
    readonly unstarted: ReadonlyArray<UnstartedSettleScript>;
    /**
     * Marks the settlement's script queued if its settlement's write persisted it. A move deletes
     * the row first, and re-inserting it here would run the script in the folder it moved to.
     */
    readonly enqueue: (
      threadId: ThreadId,
      settledAt: DateTime.Utc,
    ) => Effect.Effect<QueuedSettleScript | null, SqlError.SqlError>;
    /** Clears that settlement's queued script once it started or has nothing left to run. */
    readonly settle: (threadId: ThreadId, settlementId: EventId | null) => Effect.Effect<void>;
    /** What the table still queues: a workspace move deletes the row in its own write. */
    readonly persisted: (
      threadId: ThreadId,
    ) => Effect.Effect<QueuedSettleScript | null, SqlError.SqlError>;
  }
>()("t3/orchestration-v2/PendingSettleScripts") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* installThreadHistory.pipe(Effect.orDie);
  // Loaded while the server builds, so storage cleanup sees these before its first sweep.
  const rows = yield* sql<{
    readonly threadId: string;
    readonly settledAt: string;
    readonly settlementId: string | null;
  }>`
    SELECT
      queued.thread_id AS "threadId",
      queued.settled_at AS "settledAt",
      history.script_settlement_id AS "settlementId"
    FROM pending_settle_scripts AS queued
    LEFT JOIN cn_thread_history AS history ON history.thread_id = queued.thread_id
    ORDER BY queued.settled_at
  `.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("reading unstarted settle scripts failed", { cause }).pipe(Effect.as([])),
    ),
  );
  const identity = (id: string | null) => (id === null ? null : EventId.make(id));
  const unstarted = rows.flatMap((row) => {
    const settledAt = DateTime.make(row.settledAt);
    return settledAt._tag === "Some"
      ? [
          {
            threadId: ThreadId.make(row.threadId),
            settledAt: DateTime.toUtc(settledAt.value),
            settlementId: identity(row.settlementId),
          },
        ]
      : [];
  });
  // Mirrors the table, so a queued script keeps its worktree until it is settled, not just while it runs.
  const queued = new Map<ThreadId, EventId | null>(
    unstarted.map((script) => [script.threadId, script.settlementId]),
  );
  const counts = new Map<ThreadId, number>();
  const read = (threadId: ThreadId, settledAt?: DateTime.Utc) =>
    sql<{ readonly settlementId: string | null }>`
      SELECT history.script_settlement_id AS "settlementId"
      FROM pending_settle_scripts AS queued
      LEFT JOIN cn_thread_history AS history ON history.thread_id = queued.thread_id
      WHERE queued.thread_id = ${threadId}
        ${settledAt === undefined ? sql`` : sql`AND queued.settled_at = ${DateTime.formatIso(settledAt)}`}
    `.pipe(
      Effect.map(([row]) =>
        row === undefined ? null : { settlementId: identity(row.settlementId) },
      ),
    );
  return PendingSettleScripts.of({
    has: (threadId) => counts.has(threadId) || queued.has(threadId),
    isQueued: (threadId, settlementId) => queued.get(threadId) === settlementId,
    track: (threadId) => (effect) =>
      Effect.acquireUseRelease(
        Effect.sync(() => counts.set(threadId, (counts.get(threadId) ?? 0) + 1)),
        () => effect,
        () =>
          Effect.sync(() => {
            const count = (counts.get(threadId) ?? 1) - 1;
            if (count === 0) counts.delete(threadId);
            else counts.set(threadId, count);
          }),
      ),
    unstarted,
    enqueue: Effect.fn("PendingSettleScripts.enqueue")(function* (threadId, settledAt) {
      const row = yield* read(threadId, settledAt);
      if (row !== null) queued.set(threadId, row.settlementId);
      return row;
    }),
    // Only the settlement it was queued for: a later settlement of the thread stays queued.
    settle: Effect.fn("PendingSettleScripts.settle")(function* (threadId, settlementId) {
      yield* sql`
        DELETE FROM pending_settle_scripts
        WHERE thread_id = ${threadId} AND ${settlementId} IS (
          SELECT script_settlement_id FROM cn_thread_history WHERE thread_id = ${threadId}
        )
      `.pipe(
        Effect.retry({ times: 2 }),
        // Keep protecting the worktree if the durable dequeue fails.
        Effect.tap(() =>
          Effect.sync(() => {
            if (queued.get(threadId) === settlementId) queued.delete(threadId);
          }),
        ),
        Effect.ignore({ log: true }),
      );
    }),
    persisted: Effect.fn("PendingSettleScripts.persisted")(function* (threadId) {
      return yield* read(threadId);
    }),
  });
});

export const layer = Layer.effect(PendingSettleScripts, make);
