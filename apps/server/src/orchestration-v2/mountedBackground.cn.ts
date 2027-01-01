/**
 * fork: 被照看会话自己派出的后台任务汇总。只看应用委派记录（原生子代理不计），
 * 一个执行会话算一项，对外只给数量。
 */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DelegatedCompletionTaskDeliveryState,
  OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";

const STATES = ["running", "waitingForUser", "blocked", "failed", "unreceived"] as const;
type State = (typeof STATES)[number];

export type MountedBackgroundCounts = Record<State, number> & {
  /** 有的任务超出本轮权限或模式，没计在内。 */
  readonly partial?: true;
};

export interface DelegatedTaskRow {
  readonly childThreadId: ThreadId | null;
  /** 在链接环境执行时的“环境:会话”。 */
  readonly remoteKey: string | null;
  readonly status: OrchestrationV2Subagent["status"];
  readonly delivery: OrchestrationV2DelegatedCompletionTaskDeliveryState | null;
  readonly cancelled: boolean;
  readonly openQuestions: boolean;
}

/** 执行会话对调用方的样子；看不到时只区分是否仅因权限或模式。 */
export type DelegatedSession =
  | { readonly access: "visible"; readonly waitsForUser: boolean; readonly stalled: boolean }
  | { readonly access: "mode" | "denied" };

const isOpen = (row: DelegatedTaskRow) =>
  row.status === "pending" ||
  row.status === "running" ||
  row.status === "waiting" ||
  row.status === "idle";

/** 已结束的任务现在还要不要报；用户停掉或取消的不算失败。 */
function endedState(row: DelegatedTaskRow): State | null {
  if (row.status === "cancelled") return null;
  if (row.status === "failed" || row.status === "interrupted") return "failed";
  if (row.openQuestions) return "blocked";
  return row.delivery === "pending" || row.delivery === "claimed" ? "unreceived" : null;
}

/** 同一执行会话的多条记录只算一项：有没结束的取它，否则取最后一条。 */
function perSession(rows: ReadonlyArray<DelegatedTaskRow>) {
  const sessions = new Map<string, DelegatedTaskRow>();
  for (const row of rows) {
    const key = row.childThreadId ?? row.remoteKey;
    if (key === null) continue;
    const kept = sessions.get(key);
    if (kept === undefined || !isOpen(kept) || isOpen(row)) sessions.set(key, row);
  }
  return sessions;
}

export interface MountedBackground {
  /** 看得到的项，写作“状态:执行会话”。 */
  readonly entries: ReadonlyArray<string>;
  /** 计数时读过的本机会话，交出前须仍然可见且没改过。 */
  readonly related: ReadonlyArray<ThreadId>;
  /** 这次看不到的执行会话；游标保留它们原来的状态。 */
  readonly hidden: ReadonlySet<string>;
  readonly partial: boolean;
}

/**
 * 逐层汇总 `root` 派出的任务。某一层看不到时，它和它下面的都不计。
 * 链接环境里的任务读不到那边的权限，只在调用方没有任何收窄时按本地记录计。
 */
export const collectBackground = Effect.fn("MountedBackground.collect")(function* <
  E1,
  R1,
  E2,
  R2,
>(input: {
  readonly root: ThreadId;
  readonly tasks: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<DelegatedTaskRow>, E1, R1>;
  readonly session: (threadId: ThreadId) => Effect.Effect<DelegatedSession, E2, R2>;
  readonly remote: "visible" | "mode" | "denied";
}) {
  const entries: Array<string> = [];
  const related: Array<ThreadId> = [];
  const hidden = new Set<string>();
  let partial = false;
  const seen = new Set<string>([input.root]);
  const parents = [input.root];
  for (const parent of parents) {
    for (const [key, row] of perSession(yield* input.tasks(parent))) {
      if (seen.has(key)) continue;
      seen.add(key);
      const open = isOpen(row);
      const ended = open ? null : endedState(row);
      if (row.cancelled || (!open && ended === null)) continue;
      const child = row.childThreadId;
      const session: DelegatedSession =
        child !== null
          ? yield* input.session(child)
          : input.remote === "visible"
            ? { access: "visible", waitsForUser: false, stalled: false }
            : { access: input.remote };
      if (session.access !== "visible") {
        hidden.add(key);
        partial ||= session.access === "mode";
        continue;
      }
      if (child !== null) {
        related.push(child);
        if (open) parents.push(child);
      }
      const state =
        ended ??
        (session.waitsForUser
          ? "waitingForUser"
          : session.stalled || row.status === "idle"
            ? "blocked"
            : "running");
      entries.push(`${state}:${key}`);
    }
  }
  return { entries, related, hidden, partial } satisfies MountedBackground;
});

const sessionOfEntry = (entry: string) => entry.slice(entry.indexOf(":") + 1);

/** 记进游标的内容：看得到的项，加上这次看不到、原来就记着的项。 */
export const backgroundSnapshot = (
  background: MountedBackground,
  previous: ReadonlyArray<string> | undefined,
): ReadonlyArray<string> =>
  [
    ...background.entries,
    ...(previous ?? []).filter((entry) => background.hidden.has(sessionOfEntry(entry))),
  ].toSorted();

/** 新出现的失败或等用户。 */
export const addedUrgentBackground = (
  previous: ReadonlyArray<string> | undefined,
  next: ReadonlyArray<string> | undefined,
) =>
  (next ?? []).some(
    (entry) =>
      (entry.startsWith("failed:") || entry.startsWith("waitingForUser:")) &&
      previous?.includes(entry) !== true,
  );

export function backgroundCounts(background: MountedBackground): MountedBackgroundCounts {
  const count = (state: State) =>
    background.entries.filter((entry) => entry.startsWith(`${state}:`)).length;
  return {
    running: count("running"),
    waitingForUser: count("waitingForUser"),
    blocked: count("blocked"),
    failed: count("failed"),
    unreceived: count("unreceived"),
    ...(background.partial ? { partial: true as const } : {}),
  };
}
