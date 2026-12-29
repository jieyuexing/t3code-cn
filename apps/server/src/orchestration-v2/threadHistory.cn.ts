/**
 * fork: 撤回保护和搞定清理要用的事实。事件日志会被压缩，所以在事件写入时另记一份，
 * 由数据库触发器维护：离线压缩不影响，回退到旧服务端期间也照样记。
 * 只认装上触发器后亲眼见到的变化；缺凭据一律当作变过、无权清理。
 * 唯一例外：第一次建表时，认回旧版已经排队、事件日志还能证明归属的搞定脚本。
 */
import { RESEARCH_TAG_PREFIX } from "@t3tools/contracts/threadTags";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { EVENT_LOG_PRUNED_THROUGH } from "../persistence/OrchestrationEventStore.ts";

const TRIGGERS = [
  "cn_thread_history_event",
  "cn_thread_history_queued",
  "cn_thread_history_requeued",
];

/**
 * `settlement_id` 是让会话进入已搞定的那次事件，重复点击不换；离开已搞定或代为搞定就换掉。
 * `script_settlement_id` 是排队的搞定脚本属于哪一次。
 */
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS cn_thread_history (
    thread_id TEXT PRIMARY KEY, title TEXT, mount TEXT,
    title_sequence INTEGER NOT NULL, mount_sequence INTEGER NOT NULL,
    settle_sequence INTEGER NOT NULL,
    settled_event_id TEXT, settlement_id TEXT, keep_resources INTEGER NOT NULL DEFAULT 0,
    script_settlement_id TEXT)`,
  // 触发器缺过一段时间（首次启用、表被迁移重建）就看不全变化，已记的全部作废。
  `DELETE FROM cn_thread_history`,
  // 只有带完整会话对象的事件有 lineage。
  `CREATE TRIGGER cn_thread_history_event AFTER INSERT ON orchestration_events
  WHEN NEW.aggregate_kind = 'thread' AND NEW.application_event_version = 2
    AND NEW.event_type GLOB 'thread.*'
    AND CASE WHEN json_valid(NEW.payload_json)
      THEN json_type(NEW.payload_json, '$.lineage') = 'object' END
  BEGIN
    DELETE FROM cn_thread_history
    WHERE thread_id = NEW.stream_id AND json_extract(NEW.payload_json, '$.deletedAt') IS NOT NULL;
    -- 第一次见到的会话按刚变过记，更早的撤回记录因此无法通过。
    INSERT INTO cn_thread_history
      (thread_id, title, mount, title_sequence, mount_sequence, settle_sequence)
    SELECT NEW.stream_id, json_extract(NEW.payload_json, '$.title'),
      (SELECT value FROM json_each(NEW.payload_json, '$.tags')
        WHERE value LIKE '${RESEARCH_TAG_PREFIX}%' ORDER BY key DESC LIMIT 1),
      NEW.sequence, NEW.sequence, NEW.sequence
    WHERE json_extract(NEW.payload_json, '$.deletedAt') IS NULL
    ON CONFLICT (thread_id) DO UPDATE SET
      title_sequence =
        CASE WHEN title IS excluded.title THEN title_sequence ELSE excluded.title_sequence END,
      mount_sequence =
        CASE WHEN mount IS excluded.mount THEN mount_sequence ELSE excluded.mount_sequence END,
      title = excluded.title,
      mount = excluded.mount;
    UPDATE cn_thread_history SET
      settle_sequence = CASE
        WHEN NEW.event_type IN ('thread.settled', 'thread.unsettled') THEN NEW.sequence
        ELSE settle_sequence END,
      settled_event_id = CASE
        WHEN json_extract(NEW.payload_json, '$.settledOverride') IS NOT 'settled' THEN NULL
        WHEN NEW.event_type = 'thread.settled' THEN NEW.event_id
        ELSE settled_event_id END,
      settlement_id = CASE
        WHEN json_extract(NEW.payload_json, '$.settledOverride') IS NOT 'settled' THEN NULL
        WHEN NEW.event_type <> 'thread.settled' THEN settlement_id
        WHEN settlement_id IS NOT NULL AND keep_resources = 0
          AND json_extract(NEW.metadata_json, '$.keepResources') IS NOT 1 THEN settlement_id
        ELSE NEW.event_id END,
      keep_resources = CASE
        WHEN NEW.event_type = 'thread.settled'
          THEN json_extract(NEW.metadata_json, '$.keepResources') IS 1
        ELSE keep_resources END
    WHERE thread_id = NEW.stream_id;
  END`,
  // 排队行和它的搞定事件同一事务写入，事件在前，这里记下归属。
  `CREATE TRIGGER cn_thread_history_queued AFTER INSERT ON pending_settle_scripts
  BEGIN
    UPDATE cn_thread_history SET script_settlement_id = settlement_id
    WHERE thread_id = NEW.thread_id;
  END`,
  `CREATE TRIGGER cn_thread_history_requeued AFTER UPDATE ON pending_settle_scripts
  BEGIN
    UPDATE cn_thread_history SET script_settlement_id = settlement_id
    WHERE thread_id = NEW.thread_id;
  END`,
];

/**
 * 旧版按搞定时间排队。只认回这些行：会话仍是那次搞定（时间、工作树一致），最新的
 * `thread.settled` 允许清理，之后没有离开已搞定或换过工作树，且压缩没有删过其间的事件
 * （只删分界线以内、不是会话最后一条的）。读不出的一律不认。
 * 序号取现有事件之后，更早的撤回记录因此过不了。
 */
const ADOPT_QUEUED_SCRIPTS = `
  WITH queued AS (
    SELECT pending.thread_id, pending.settled_at, event.event_id, event.sequence,
      CASE WHEN json_valid(thread.payload_json) THEN thread.payload_json END AS thread_json,
      CASE WHEN json_valid(event.payload_json) THEN event.payload_json END AS event_json,
      CASE WHEN json_valid(event.metadata_json) THEN event.metadata_json END AS metadata_json
    FROM pending_settle_scripts AS pending
    JOIN orchestration_v2_projection_threads AS thread
      ON thread.thread_id = pending.thread_id AND thread.deleted_at IS NULL
    JOIN orchestration_events AS event ON event.sequence = (
      SELECT MAX(sequence) FROM orchestration_events
      WHERE aggregate_kind = 'thread' AND stream_id = pending.thread_id
        AND application_event_version = 2 AND event_type = 'thread.settled')
  )
  INSERT INTO cn_thread_history
    (thread_id, title, mount, title_sequence, mount_sequence, settle_sequence,
      settled_event_id, settlement_id, script_settlement_id)
  SELECT thread_id, json_extract(thread_json, '$.title'),
    (SELECT value FROM json_each(thread_json, '$.tags')
      WHERE value LIKE '${RESEARCH_TAG_PREFIX}%' ORDER BY key DESC LIMIT 1),
    next.sequence, next.sequence, next.sequence, event_id, event_id, event_id
  FROM queued,
    (SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence FROM orchestration_events) AS next
  WHERE json_extract(thread_json, '$.settledOverride') = 'settled'
    AND json_extract(thread_json, '$.settledAt') = settled_at
    AND json_extract(event_json, '$.settledAt') = settled_at
    AND json_extract(thread_json, '$.worktreePath') = json_extract(event_json, '$.worktreePath')
    AND metadata_json IS NOT NULL AND json_extract(metadata_json, '$.keepResources') IS NOT 1
    AND (
      queued.sequence > COALESCE((
        SELECT last_sequence FROM orchestration_v2_projection_metadata
        WHERE projection_name = '${EVENT_LOG_PRUNED_THROUGH}'), 0)
      OR NOT EXISTS (
        SELECT 1 FROM orchestration_events
        WHERE aggregate_kind = 'thread' AND stream_id = queued.thread_id
          AND sequence > queued.sequence)
    )
    AND NOT EXISTS (
      SELECT 1 FROM orchestration_events AS later
      WHERE later.aggregate_kind = 'thread' AND later.stream_id = queued.thread_id
        AND later.sequence > queued.sequence AND later.event_type GLOB 'thread.*'
        AND CASE
          WHEN NOT json_valid(later.payload_json) THEN 1
          WHEN json_type(later.payload_json, '$.lineage') = 'object' THEN
            json_extract(later.payload_json, '$.settledOverride') IS NOT 'settled'
            OR json_extract(later.payload_json, '$.worktreePath')
              IS NOT json_extract(queued.event_json, '$.worktreePath')
        END
    )`;

/** 读写这些表的层启动时各调一次；装好后只是一次查询。 */
export const installThreadHistory = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const found = (type: "table" | "trigger", names: ReadonlyArray<string>) =>
    sql`SELECT name FROM sqlite_schema WHERE type = ${type} AND name IN ${sql.in(names)}`.pipe(
      Effect.map((rows) => rows.length === names.length),
    );
  if (yield* found("trigger", TRIGGERS)) return;
  // 没有这两张上游表的库里没有可记的东西。
  if (!(yield* found("table", ["orchestration_events", "pending_settle_scripts"]))) return;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      if (yield* found("trigger", TRIGGERS)) return;
      // 表已经在就是触发器缺过一段时间，不认回任何东西。
      const firstInstall = !(yield* found("table", ["cn_thread_history"]));
      for (const name of TRIGGERS) yield* sql.unsafe(`DROP TRIGGER IF EXISTS ${name}`);
      for (const statement of SCHEMA) yield* sql.unsafe(statement);
      if (!firstInstall) return;
      const projected = [
        "orchestration_v2_projection_threads",
        "orchestration_v2_projection_metadata",
      ];
      if (yield* found("table", projected)) yield* sql.unsafe(ADOPT_QUEUED_SCRIPTS);
    }),
  );
});
