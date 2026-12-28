import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";

import { placePinnedGroups, threadGroups } from "./threadGroups.ts";
import { threadGroupRootIds, type ThreadGroupTree } from "./threadGroupTree.cn.ts";

type Grouped = { readonly group?: ThreadGroup | null | undefined };

// 分组跟着走（fork 有意偏离上游“整组留在原位”）：任一在场成员进 Working，Active 里同一最外层组的
// 其余成员一起过去，最后一条停下后整组回 Active。成员各自的状态不变，等输入的也随组走。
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
  // Working 里的组和置顶组一样，把 Active 里的同组成员带过去。
  placePinnedGroups(working, active, tree);
}

// Working 里同一最外层组的成员挨在一起。组名是平铺的小灰字，所以每个子组（和父组的直接成员）各自相邻。
// 组内顺序与它们在 Active 里的一致（首条在前、新成员排尾），整组位置取发送序里最靠前的成员。
export function adjacentWorkingGroups<T extends Grouped>(
  threads: readonly T[],
  orderMembers: (members: T[]) => T[],
  tree?: ThreadGroupTree,
): readonly T[] {
  if (!threads.some((thread) => thread.group)) return threads;
  const rootId = threadGroupRootIds(threads, tree);
  const families = new Map<string, T[]>();
  for (const thread of threads) {
    if (!thread.group) continue;
    const id = rootId(thread.group);
    const members = families.get(id);
    if (members) members.push(thread);
    else families.set(id, [thread]);
  }
  const result: T[] = [];
  for (const thread of threads) {
    if (!thread.group) result.push(thread);
    else {
      const id = rootId(thread.group);
      const members = families.get(id);
      if (members) result.push(...[...threadGroups(orderMembers(members)).values()].flat());
      families.delete(id);
    }
  }
  return result;
}
