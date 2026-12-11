import type { ThreadGroup } from "@t3tools/contracts";

import type { EnvironmentThreadShell } from "./models.ts";
import { placePinnedGroups, threadGroups } from "./threadGroups.ts";
import { hasUnseenRunFailure } from "./threadSettled.ts";

type Grouped = { readonly group?: ThreadGroup | null | undefined };

type AttentionThread = Grouped &
  Pick<
    EnvironmentThreadShell,
    | "hasActionableProposedPlan"
    | "hasPendingApprovals"
    | "hasPendingUserInput"
    | "interactionMode"
    | "latestRun"
    | "pendingSubagentRequest"
    | "runtime"
  > & {
    readonly pendingGuestMessageCount?: number | undefined;
    readonly lastVisitedAt?: string | null | undefined;
  };

function needsAttention(thread: AttentionThread) {
  return (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null ||
    (thread.pendingGuestMessageCount ?? 0) > 0 ||
    hasUnseenRunFailure(thread) ||
    // A usage limit, or a failure with no failed run to date it, stays until the user acts.
    (thread.runtime?.status === "failed" &&
      (thread.runtime.lastErrorClass === "usage_limit" || thread.latestRun?.status !== "failed")) ||
    (thread.interactionMode === "plan" && thread.hasActionableProposedPlan)
  );
}

// 分组整组一起进出 Working（fork 有意偏离上游“整组留在原位”）。
// Pinned 成员让整组留在 Pinned；其余按“组内有成员在跑且无人需要处理”决定整组去 Working。
// 已休眠、已结案的成员不传入，它们仍按线程各自决定。
// `joinWorking` 为 false 时回到上游做法：分组成员不进 Working，留在 Active（置顶的仍随组留在 Pinned）。
export function placeWorkingGroups<T extends AttentionThread>(
  pinned: T[],
  active: T[],
  working: T[],
  joinWorking = true,
) {
  if (!joinWorking) {
    const grouped = working.filter((thread) => thread.group);
    working.splice(0, working.length, ...working.filter((thread) => !thread.group));
    active.push(...grouped);
  }
  placePinnedGroups(pinned, active);
  if (!joinWorking) return;
  const pinnedGroups = new Set(threadGroups(pinned).keys());
  const workingGroups = new Set<string>();
  for (const thread of working) {
    if (thread.group && !pinnedGroups.has(thread.group.id)) workingGroups.add(thread.group.id);
  }
  for (const shelf of [active, working]) {
    for (const thread of shelf) {
      if (thread.group && needsAttention(thread)) workingGroups.delete(thread.group.id);
    }
  }
  const shelves = [pinned, active, working];
  for (const [index, threads] of shelves.map((shelf) => shelf.splice(0)).entries()) {
    for (const thread of threads) {
      const id = thread.group?.id;
      const shelf =
        id === undefined
          ? shelves[index]!
          : pinnedGroups.has(id)
            ? pinned
            : workingGroups.has(id)
              ? working
              : active;
      shelf.push(thread);
    }
  }
}

// Working 里整组成员的顺序与它们在 Active 里的一致（首条在前、新成员排尾），整组位置仍取发送序里最靠前的成员。
export function adjacentWorkingGroups<T extends Grouped>(
  threads: readonly T[],
  orderMembers: (members: T[]) => T[],
): readonly T[] {
  const groups = threadGroups(threads);
  if (groups.size === 0) return threads;
  const result: T[] = [];
  for (const thread of threads) {
    if (!thread.group) result.push(thread);
    else {
      const members = groups.get(thread.group.id);
      if (members) result.push(...orderMembers(members));
      groups.delete(thread.group.id);
    }
  }
  return result;
}
