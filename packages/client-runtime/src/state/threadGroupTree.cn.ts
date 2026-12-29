// fork: 嵌套分组。分组没有独立记录，层级由成员副本的 `group.parents` 拼出来。
import {
  isThreadGroupLead,
  sameThreadGroup,
  sameThreadGroupPlacement,
} from "@t3tools/contracts/orchestrationV2";

import type { EnvironmentThreadShell } from "./models.ts";

type ThreadGroup = NonNullable<EnvironmentThreadShell["group"]>;
type Entry = NonNullable<ThreadGroup["parents"]>[number];
export type ThreadGroupTree = ReadonlyMap<string, ThreadGroup> & {
  /** 与另一处的移动互相嵌套、因而没放进所记父级的组。 */
  readonly conflictIds: ReadonlySet<string>;
};
type Grouped = {
  readonly group?: ThreadGroup | null | undefined;
  readonly archivedAt?: string | null | undefined;
  readonly groupLeadId?: string | null | undefined;
};
type Listed = Grouped & {
  readonly archivedAt: string | null;
  readonly settledOverride: "settled" | "active" | null;
};

// 与契约里 `parents` 最多四层对应。
export const MAX_THREAD_GROUP_DEPTH = 5;

const entryOf = ({ id, name, icon, placedAt }: Entry): Entry => ({
  id,
  name,
  ...(icon ? { icon } : {}),
  ...(placedAt ? { placedAt } : {}),
});

type Link = { parentId: string | undefined; placedAt: number; own: boolean };
const linkRank = (a: Link, b: Link) =>
  a.placedAt - b.placedAt ||
  Number(a.parentId !== undefined) - Number(b.parentId !== undefined) ||
  Number(a.own) - Number(b.own) ||
  // 各设备加载会话的先后不同，时间相同也要选出同一个父级。
  ((a.parentId ?? "") < (b.parentId ?? "") ? -1 : Number(a.parentId !== b.parentId));

/**
 * 每个分组 ID（含只剩子组的外层组）在树里的位置。成员副本可能不一致：离线环境的旧副本，或旧客户端
 * 加入的成员。每个组认 `placedAt` 最新的父级；时间相同时有父级的优先。会成环时丢掉较旧的链接。
 * 归档会话不参与。
 */
export function threadGroupTree(threads: readonly Grouped[]): ThreadGroupTree {
  const own = new Map<string, Entry>();
  const above = new Map<string, Entry>();
  const links = new Map<string, Link>();
  const claim = (entry: Entry, parentId: string | undefined, isOwn: boolean) => {
    const entries = isOwn ? own : above;
    const held = entries.get(entry.id);
    if (!held || (!held.icon && entry.icon)) entries.set(entry.id, entry);
    const link = { parentId, placedAt: entry.placedAt ?? 0, own: isOwn };
    const best = links.get(entry.id);
    if (!best || linkRank(link, best) > 0) links.set(entry.id, link);
  };
  for (const { group, archivedAt } of threads) {
    if (!group || archivedAt != null) continue;
    const parents = group.parents ?? [];
    parents.forEach((parent, index) => claim(parent, parents[index - 1]?.id, false));
    claim(group, parents.at(-1)?.id, true);
  }
  const ids = [...links.keys()].sort(
    (a, b) => links.get(b)!.placedAt - links.get(a)!.placedAt || (a < b ? -1 : 1),
  );
  const parentIds = new Map<string, string>();
  const conflictIds = new Set<string>();
  for (const id of ids) {
    const { parentId } = links.get(id)!;
    let at = parentId;
    while (at !== undefined && at !== id) at = parentIds.get(at);
    if (at !== undefined) conflictIds.add(id);
    else if (parentId !== undefined) parentIds.set(id, parentId);
  }
  const entry = (id: string) =>
    entryOf({ ...(own.get(id) ?? above.get(id)!), placedAt: links.get(id)!.placedAt });
  const tree = new Map(
    ids.map((id): [string, ThreadGroup] => {
      const ancestors: Entry[] = [];
      for (let at = parentIds.get(id); at !== undefined; at = parentIds.get(at)) {
        ancestors.unshift(entry(at));
      }
      // 超出层数的组从下面截，保证父组的链始终是子组链的前缀。
      const parents = ancestors.slice(0, MAX_THREAD_GROUP_DEPTH - 1);
      return [id, parents.length > 0 ? { ...entry(id), parents } : entry(id)];
    }),
  );
  return Object.assign(tree, { conflictIds });
}

/** 从最外层到分组自身。 */
export function threadGroupChain(tree: ThreadGroupTree, group: ThreadGroup): readonly Entry[] {
  const node = tree.get(group.id) ?? group;
  return [...(node.parents ?? []), node];
}

export function threadGroupPathLabel(group: ThreadGroup) {
  return [...(group.parents ?? []), group].map((entry) => entry.name).join(" / ");
}

/** 每个分组连同子组下的全部会话。 */
export function threadGroupSubtrees<T extends Grouped>(
  threads: readonly T[],
  tree: ThreadGroupTree = threadGroupTree(threads),
) {
  const groups = new Map<string, T[]>();
  for (const thread of threads) {
    if (!thread.group) continue;
    for (const { id } of threadGroupChain(tree, thread.group)) {
      const members = groups.get(id);
      if (members) members.push(thread);
      else groups.set(id, [thread]);
    }
  }
  return groups;
}

/** 最外层组的 ID；置顶按整棵树走。 */
export function threadGroupRootIds(
  threads: readonly Grouped[],
  tree: ThreadGroupTree = threadGroupTree(threads),
) {
  return (group: ThreadGroup) => threadGroupChain(tree, group)[0]!.id;
}

/**
 * 有嵌套时的相邻排序：每一层里子组按最靠前的成员占位，和直接会话保持原有先后。
 * 拖放按“组的首行就是组的位置”推排序键，不能把直接会话提前。
 */
export function adjacentNestedMembers<T extends Grouped>(
  threads: readonly T[],
  groupsFirst: boolean,
  tree: ThreadGroupTree,
): readonly T[] {
  const paths = new Map(
    threads.map((thread) => [
      thread,
      thread.group ? threadGroupChain(tree, thread.group).map((entry) => entry.id) : [],
    ]),
  );
  const order = (list: readonly T[], depth: number): T[] => {
    const units = new Map<string | T, T[]>();
    for (const thread of list) {
      const key = paths.get(thread)![depth] ?? thread;
      const unit = units.get(key);
      if (unit) unit.push(thread);
      else units.set(key, [thread]);
    }
    let entries = [...units];
    if (groupsFirst && depth === 0) {
      entries = entries
        .filter(([key]) => typeof key === "string")
        .concat(entries.filter(([key]) => typeof key !== "string"));
    }
    if (depth > 0) {
      entries.sort(
        ([a], [b]) =>
          Number(typeof b !== "string" && isThreadGroupLead(b)) -
          Number(typeof a !== "string" && isThreadGroupLead(a)),
      );
    }
    return entries.flatMap(([key, unit]) =>
      typeof key === "string" ? order(unit, depth + 1) : unit,
    );
  };
  return order(threads, 0);
}

// 写回时总是带上 `parents`（顶层为空数组）：服务端把缺省当作旧客户端，会保留原父级。
export function memberGroup(chain: readonly Entry[]): ThreadGroup {
  return { ...entryOf(chain.at(-1)!), parents: chain.slice(0, -1).map(entryOf) };
}

/** 输入的名字只认同一父组下的同名组；省略 `parent` 时只认顶层，不会落进别人的子组。 */
export function threadGroupNamed(
  groups: readonly ThreadGroup[],
  name: string,
  parent?: ThreadGroup | null,
) {
  const wanted = name.toLowerCase();
  return groups.find(
    (group) => group.parents?.at(-1)?.id === parent?.id && group.name.toLowerCase() === wanted,
  );
}

/** `groups` 里 `group` 当前的那一项，层数未满时可以在它下面建子组。 */
export function threadSubgroupParent(
  groups: readonly ThreadGroup[],
  group: ThreadGroup | null | undefined,
) {
  const parent = groups.find((candidate) => candidate.id === group?.id);
  return parent && (parent.parents?.length ?? 0) + 1 < MAX_THREAD_GROUP_DEPTH ? parent : null;
}

/** 各级父组，最近的在前。 */
export function threadGroupAncestors(group: ThreadGroup): ThreadGroup[] {
  return (group.parents ?? [])
    .map((entry, index, parents) =>
      index > 0 ? { ...entry, parents: parents.slice(0, index) } : entry,
    )
    .reverse();
}

/** 这些会话的机器是否都能保存嵌套分组。 */
export function threadGroupNestingSupported(
  configs: ReadonlyMap<
    EnvironmentThreadShell["environmentId"],
    { readonly environment: { readonly capabilities: { readonly threadGroupNesting?: boolean } } }
  >,
  threads: ReadonlyArray<Pick<EnvironmentThreadShell, "environmentId">>,
) {
  return threads.every(
    (thread) =>
      configs.get(thread.environmentId)?.environment.capabilities.threadGroupNesting === true,
  );
}

/** 这次写入换了会话的位置且带父级；旧服务器保存时会静默丢掉父级。 */
export function joinsThreadSubgroup(
  thread: { readonly group?: ThreadGroup | null | undefined },
  group: ThreadGroup | null,
) {
  return !!group?.parents?.length && !sameThreadGroupPlacement(group, thread.group);
}

/**
 * 这次写入新进入、且本机还有别的会话在用的最内层组。服务端据此拒绝途中已解散的组；只在其他机器上
 * 有成员的组服务端查不到，返回 undefined。`threads` 是这台机器最近同步到的会话。
 */
export function requiredThreadGroupId(
  threads: ReadonlyArray<{
    readonly id: string;
    readonly archivedAt: unknown;
    readonly group?: ThreadGroup | null | undefined;
  }>,
  threadId: string,
  group: ThreadGroup | null,
) {
  if (!group) return undefined;
  const pathIds = (value: ThreadGroup | null | undefined) =>
    value ? [...(value.parents ?? []), value].map(({ id }) => id) : [];
  const before = new Set(pathIds(threads.find(({ id }) => id === threadId)?.group));
  const held = new Set(
    threads.flatMap((thread) =>
      thread.id === threadId || thread.archivedAt !== null ? [] : pathIds(thread.group),
    ),
  );
  return pathIds(group).findLast((id) => !before.has(id) && held.has(id));
}

/** 在 `parent` 下新建子组时成员要存的值。 */
export function threadSubgroup(parent: ThreadGroup, child: Entry): ThreadGroup {
  return memberGroup([...(parent.parents ?? []), parent, child]);
}

/**
 * 保存前按当前成员重新确认的目标组：带着现在的名称和位置；组已解散时为 null。
 * `created` 表示目标是刚新建、还没有任何成员的组，这时父组必须还在、且放得下一层子组。
 */
export function threadGroupTarget(
  threads: readonly Grouped[],
  target: ThreadGroup,
  created?: { readonly parent: ThreadGroup | undefined },
): ThreadGroup | null {
  const tree = threadGroupTree(threads);
  const live = tree.get(target.id);
  if (live || !created) return live ?? null;
  if (!created.parent) return target;
  const parent = threadSubgroupParent([...tree.values()], created.parent);
  return parent && threadSubgroup(parent, target);
}

/** 改名或换图标后各成员要存的值：直接成员改自身，子组成员只改 `parents` 里的那一项。 */
export function threadGroupReplacements<T extends Grouped>(
  threads: readonly T[],
  groupId: string,
  replace: <E extends Entry>(entry: E) => E,
) {
  return threads.flatMap((thread) => {
    const live = thread.group;
    if (!live) return [];
    if (live.id === groupId) return [{ thread, group: replace(live) }];
    if (!live.parents?.some((parent) => parent.id === groupId)) return [];
    const parents = live.parents.map((parent) =>
      parent.id === groupId ? entryOf(replace(parent)) : parent,
    );
    return [{ thread, group: { ...live, parents } }];
  });
}

/**
 * 保存编辑表单时要写的会话。`from` 是打开表单时显示的名称和图标，`to` 是提交时的。各会话的副本可能不同，
 * 所以只写用户改过的那一项，另一项保留会话自己的；写了也没有变化的会话不列出。
 */
export function threadGroupLabelEdits<T extends Grouped>(
  threads: readonly T[],
  groupId: string,
  from: Pick<Entry, "name" | "icon">,
  to: Pick<Entry, "name" | "icon">,
) {
  const keepsName = to.name === from.name;
  const keepsIcon = sameThreadGroup(
    { id: groupId, name: to.name, icon: to.icon },
    { id: groupId, name: to.name, icon: from.icon },
  );
  return threadGroupReplacements(threads, groupId, (entry) => {
    const { icon: held, ...kept } = entry;
    const icon = keepsIcon ? held : to.icon;
    const name = keepsName ? entry.name : to.name;
    return { ...kept, name, ...(icon ? { icon } : {}) } as typeof entry;
  }).filter(({ thread, group }) => !sameThreadGroup(thread.group, group));
}

/** 会话按 `chain` 的位置和时间存；它自己已有的各级保留自己的名称和图标，别处的改名可能只写到了它。 */
function placedGroup(group: ThreadGroup, chain: readonly Entry[]) {
  const held = [...(group.parents ?? []), group];
  return memberGroup(
    chain.map((entry) => {
      const { name, icon } = held.find(({ id }) => id === entry.id) ?? entry;
      return { ...entry, name, icon };
    }),
  );
}

function rewriteSubtree<T extends Grouped, G>(
  threads: readonly T[],
  groupId: string,
  rewrite: (group: ThreadGroup, chain: readonly Entry[], at: number) => G,
) {
  const tree = threadGroupTree(threads);
  return threads.flatMap((thread) => {
    if (!thread.group) return [];
    const chain = threadGroupChain(tree, thread.group);
    const at = chain.findIndex((entry) => entry.id === groupId);
    return at < 0 ? [] : [{ thread, group: rewrite(thread.group, chain, at) }];
  });
}

// 比这些会话里见过的时间都大，时钟慢的设备后做的移动也能生效。
function nextPlacement(threads: readonly Grouped[]) {
  let latest = 0;
  for (const { group } of threads) {
    if (!group) continue;
    for (const { placedAt } of [...(group.parents ?? []), group]) {
      latest = Math.max(latest, placedAt ?? 0);
    }
  }
  // oxlint-disable-next-line effecttsgo/global-date -- 菜单和拖放同步调用，不在 Effect 运行时里。
  return Math.max(Date.now(), latest + 1);
}

/**
 * 整组已显示在新父级下，这些成员存的却还是旧父级：移动时没保存成功，或由旧客户端加入。补成树里的位置，
 * 沿用那次移动的时间，因此不会压过别处之后的移动。
 */
function threadGroupCatchUps<T extends Grouped>(threads: readonly T[], groupId: string) {
  const tree = threadGroupTree(threads);
  if (tree.conflictIds.has(groupId)) return [];
  return threads.flatMap((thread) => {
    if (!thread.group || thread.archivedAt != null) return [];
    const held = [...(thread.group.parents ?? []), thread.group];
    const chain = threadGroupChain(tree, thread.group);
    const from = held.findIndex((entry) => entry.id === groupId);
    const at = chain.findIndex((entry) => entry.id === groupId);
    if (from < 0 || at < 0 || held[from - 1]?.id === chain[at - 1]?.id) return [];
    return [{ thread, group: placedGroup(thread.group, chain) }];
  });
}

/**
 * `groupId` 整棵子树移到 `parent` 下；`null` 是移回顶层。归档会话客户端不加载，恢复后仍带旧
 * 位置，靠 `placedAt` 比较挡住。`parent` 只用来认 ID：菜单打开后这两个组可能已经变了，
 * 组已不存在、目标不再能放或已经在那里时返回 null。目标就是当前父级时只补没跟上的成员。
 */
export function threadGroupMoves<T extends Listed>(
  threads: readonly T[],
  groupId: string,
  parent: ThreadGroup | null,
) {
  const { groups, parentId, topLevel } = threadGroupMoveTargets(threads, groupId);
  const target = parent && groups.find((group) => group.id === parent.id);
  if (target === undefined || (target === null && !topLevel)) return null;
  if (target?.id === parentId) {
    const behind = threadGroupCatchUps(threads, groupId);
    if (behind.length > 0) return behind;
  }
  const above = target ? [...(target.parents ?? []), target] : [];
  const placedAt = nextPlacement(threads);
  const moves = rewriteSubtree(threads, groupId, (group, chain, at) =>
    placedGroup(group, [...above, { ...chain[at]!, placedAt }, ...chain.slice(at + 1)]),
  );
  return moves.length > 0 ? moves : null;
}

/** 解散一个组：直接会话回到父组（顶层组则移出），子组整体上移一层。 */
export function threadGroupDissolves<T extends Grouped>(threads: readonly T[], groupId: string) {
  const placedAt = nextPlacement(threads);
  const changes = rewriteSubtree(threads, groupId, (group, chain, at) => {
    const rest = [
      ...chain.slice(0, at),
      // 只有紧挨着的子组换了父级。
      ...chain.slice(at + 1).map((entry, index) => (index === 0 ? { ...entry, placedAt } : entry)),
    ];
    return rest.length > 0 ? placedGroup(group, rest) : null;
  });
  return changes.map((change) => ({ ...change, dissolved: groupId }));
}

/**
 * `groupId` 可以移到哪里：排除自己、后代和会超过层数的组，以及整组已结束的组。有成员没跟上时可以再选
 * 一次当前位置，否则当前父级也排除。
 */
export function threadGroupMoveTargets(threads: readonly Listed[], groupId: string) {
  const live = threads.filter((thread) => thread.archivedAt === null);
  const tree = threadGroupTree(live);
  let height = 1;
  let parentId: string | undefined;
  for (const { group } of live) {
    if (!group) continue;
    const chain = threadGroupChain(tree, group);
    const at = chain.findIndex((entry) => entry.id === groupId);
    if (at < 0) continue;
    height = Math.max(height, chain.length - at);
    parentId = chain[at - 1]?.id;
  }
  const behind = threadGroupCatchUps(live, groupId).length > 0;
  const groups = [...threadGroupSubtrees(live, tree)]
    .filter(([, members]) => members.some((thread) => thread.settledOverride !== "settled"))
    .map(([id]) => tree.get(id)!)
    .filter((group) => {
      const chain = threadGroupChain(tree, group);
      return (
        (group.id !== parentId || behind) &&
        !chain.some((entry) => entry.id === groupId) &&
        chain.length + height <= MAX_THREAD_GROUP_DEPTH
      );
    })
    .sort((a, b) => threadGroupPathLabel(a).localeCompare(threadGroupPathLabel(b)));
  // 移到顶层会写下更新的位置，循环嵌套随之消除。
  const conflict = tree.conflictIds.has(groupId);
  return { topLevel: parentId !== undefined || conflict || behind, conflict, parentId, groups };
}
