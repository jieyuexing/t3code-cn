import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";

import { placePinnedGroups, threadGroups } from "./threadGroups.ts";
import type { ThreadGroupTree } from "./threadGroupTree.cn.ts";

type Grouped = { readonly group?: ThreadGroup | null | undefined };

// 分组成员和单个会话用同一条规则进出 Working（fork 有意偏离上游“整组留在原位”）：
// 在跑的成员进 Working，其余留在 Active，同一组可以在两个区各有一个组头。
// Pinned 成员仍让整组留在 Pinned，包括它在跑的成员。已休眠、已结案的成员不传入，它们仍按线程各自决定。
// `joinWorking` 为 false 时回到上游做法：分组成员不进 Working，留在 Active（置顶的仍随组留在 Pinned）。
export function placeWorkingGroups<T extends Grouped>(
  pinned: T[],
  active: T[],
  working: T[],
  joinWorking = true,
  tree?: ThreadGroupTree,
) {
  if (!joinWorking) {
    const grouped = working.filter((thread) => thread.group);
    working.splice(0, working.length, ...working.filter((thread) => !thread.group));
    active.push(...grouped);
  }
  placePinnedGroups(pinned, active, tree);
  placePinnedGroups(pinned, working, tree);
}

// Working 里同一组的成员挨在一起，顺序与它们在 Active 里的一致（首条在前、新成员排尾），组位置取发送序里最靠前的成员。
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
