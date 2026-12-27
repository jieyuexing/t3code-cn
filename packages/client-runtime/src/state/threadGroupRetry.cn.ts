// fork: 嵌套分组。写入逐会话进行，可能只成功一部分；这里只算还要补哪些会话、补成什么。
import { sameThreadGroup, sameThreadGroupPlacement } from "@t3tools/contracts/orchestrationV2";
import { type M, msg } from "gt-i18n";

import { thrownErrorMessage } from "../errors/index.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import {
  type AtomCommandResult,
  isAtomCommandOutcomeUnknown,
  isEnvironmentRpcUnavailable,
  squashAtomCommandFailure,
} from "./runtime.ts";
import {
  MAX_THREAD_GROUP_DEPTH,
  memberGroup,
  threadGroupChain,
  threadGroupMoveTargets,
  threadGroupTree,
  type ThreadGroupTree,
} from "./threadGroupTree.cn.ts";

type Thread = Pick<
  EnvironmentThreadShell,
  "id" | "environmentId" | "title" | "group" | "archivedAt" | "settledOverride"
>;
type ThreadGroup = NonNullable<Thread["group"]>;
type Entry = NonNullable<ThreadGroup["parents"]>[number];

/** 一次操作的对照依据，整批写入共用一份，连续重试一直带着。 */
interface ThreadGroupBase {
  /** 首次提交前的各会话。 */
  readonly threads: readonly Thread[];
  /** 提交时自己还有在途改动的会话，服务器已确认的那一份；在途的失败后会退回这里，不算改过。 */
  readonly confirmed?: readonly Thread[];
  /** 这次操作已经保存成功的写入。 */
  readonly saved?: readonly Pick<ThreadGroupWrite, "thread" | "group">[];
  /** 会话提交后才有的各级，重试时首次读到的样子。 */
  readonly joined?: ReadonlyMap<string, readonly Entry[]>;
  /** 重试时读到过别处改动的项，见 `editKey`。之后改回原值，或恰好和要写的值相等，也算改过。 */
  readonly edited?: ReadonlySet<string>;
}

export interface ThreadGroupWrite<T extends Thread = Thread> {
  /** 发起写入时读到的会话；重试前要核对它还在原位。 */
  readonly thread: T;
  readonly group: ThreadGroup | null;
  readonly base: ThreadGroupBase;
  /** 首次提交时要写的组，也记下了首次选过哪些层级。重试按它算出新的 `group`，自己不变。 */
  readonly wanted: ThreadGroup | null;
  /** 这批重试里有名称或图标后来改过，保留了现值，要让用户核对。 */
  readonly kept?: boolean;
  /** 这批重试里有组的名称或图标在各成员间不一致，用了其中一个现有的，要让用户核对。 */
  readonly unclear?: boolean;
  /** 换位置的组、它的新父级和这次移动的时间。重试沿用，后来的移动因此总是更新。 */
  readonly move?: { readonly id: string; readonly parentId?: string; readonly placedAt: number };
  /** 这次解散的组。会话只是离开它，留下的各级沿用自己的名称和图标，与手动加入父组不同。 */
  readonly dissolved?: string;
  /** 目标组写入前还不存在，且确定没有会话写成功过。 */
  readonly fresh?: boolean;
}
/** 附在一批重试写入上：因为分不清新增父级的名称或图标，整条没写的会话。 */
interface Skipped {
  readonly skipped?: readonly Thread[];
}
/** 要发送的一项改动。 */
export type ThreadGroupChange<T extends Thread = Thread> = Pick<
  ThreadGroupWrite<T>,
  "thread" | "group" | "dissolved"
>;

const pathOf = (group: ThreadGroup | null | undefined): readonly Entry[] =>
  group ? [...(group.parents ?? []), group] : [];
const samePlace = (a: Entry, b: Entry) => a.id === b.id && (a.placedAt ?? 0) === (b.placedAt ?? 0);

function moveOf(thread: Thread, group: ThreadGroup | null): ThreadGroupWrite["move"] {
  if (!group || group.id !== thread.group?.id || sameThreadGroupPlacement(group, thread.group))
    return undefined;
  const path = pathOf(group);
  // 移动时间比见过的都大，所以链上时间最新的那一项就是换了父级的组。
  const at = path.reduce(
    (best, { placedAt }, index) => ((placedAt ?? 0) > (path[best]!.placedAt ?? 0) ? index : best),
    0,
  );
  const parentId = path[at - 1]?.id;
  return {
    id: path[at]!.id,
    placedAt: path[at]!.placedAt ?? 0,
    ...(parentId === undefined ? {} : { parentId }),
  };
}

type Label = "name" | "icon";
const LABELS = ["name", "icon"] as const;
const threadKey = ({ environmentId, id }: Thread) => `${environmentId}:${id}`;
const valueKey = (value: unknown) => JSON.stringify(value) ?? "";
const sameValue = (a: unknown, b: unknown) => valueKey(a) === valueKey(b);
const entryIn = (path: readonly Entry[] | undefined, id: string) =>
  path?.find((entry) => entry.id === id);

const fieldKey = (id: string, label: Label) => `${label}:${id}`;
const labelKey = (entry: Entry, label: Label) =>
  `${fieldKey(entry.id, label)}:${valueKey(entry[label])}`;
const editKey = (thread: Thread, id: string, label: Label) =>
  `${threadKey(thread)}:${fieldKey(id, label)}`;

/** 出现过的每个名称和图标。 */
const labelKeys = (held: readonly Pick<Thread, "group">[]) =>
  new Set(
    held.flatMap(({ group }) =>
      pathOf(group).flatMap((entry) => LABELS.map((label) => labelKey(entry, label))),
    ),
  );

/** 首次没带 `parents` 的顶层组照旧不带。 */
const storedGroup = (path: readonly Entry[], first: ThreadGroup | null) =>
  path.length === 1 && !first?.parents ? path[0]! : memberGroup(path);

/**
 * 用户按界面选的组里，把别的会话在途改动带来的位置、名称和图标换成已确认的。会话自己的在途改动保留：写入会
 * 核对它，失败了服务端就拒绝。用户新输入的名称、图标，以及还没确认存在的组也保留。
 */
function confirmGroups(
  threads: readonly Thread[],
  shown: readonly Thread[],
  tree: ThreadGroupTree,
) {
  const confirmed = labelKeys(threads);
  const seen = labelKeys(shown);
  return (thread: Thread, group: ThreadGroup, move: ThreadGroupWrite["move"]) => {
    const own = pathOf(thread.group);
    const path = pathOf(group);
    // 移动的组和它下面的各级是用户要的位置，只核对它上面的。
    const above = move ? path.findIndex(({ id }) => id === move.id) : path.length;
    const from = path.findIndex((entry, index) => {
      const held = own[index];
      return index >= above || !held || !samePlace(entry, held);
    });
    const at = path.findLastIndex(
      ({ id }, index) => from >= 0 && index >= from && index < above && tree.has(id),
    );
    const placed = at < 0 ? path : [...pathOf(tree.get(path[at]!.id)), ...path.slice(at + 1)];
    const fits =
      placed.length <= MAX_THREAD_GROUP_DEPTH &&
      new Set(placed.map(({ id }) => id)).size === placed.length;
    const labels = (fits ? placed : path).map((entry) => {
      const { icon: _, ...rest } = entry;
      const wanted = entryIn(path, entry.id) ?? entry;
      const held = entryIn(own, entry.id);
      const pick = <K extends Label>(label: K): Entry[K] => {
        const key = labelKey(wanted, label);
        const mine = held && sameValue(held[label], wanted[label]);
        const saved = !mine && seen.has(key) && !confirmed.has(key) && tree.get(entry.id);
        return (saved || wanted)[label];
      };
      const icon = pick("icon");
      return { ...rest, name: pick("name"), ...(icon ? { icon } : {}) };
    });
    return storedGroup(labels, group);
  };
}

/**
 * 写入前调用，记下重试时要核对的位置。`threads` 是服务器已确认的分组，`changes` 按界面显示的 `shown` 算出；
 * 没有在途改动时两者是同一份。
 */
export function threadGroupWrites<T extends Thread>(
  threads: readonly Thread[],
  changes: readonly ThreadGroupChange<T>[],
  shown: readonly Thread[] = threads,
): ThreadGroupWrite<T>[] {
  const tree = threadGroupTree(threads);
  const shownTree = shown === threads ? tree : threadGroupTree(shown);
  const confirm = shown === threads ? undefined : confirmGroups(threads, shown, tree);
  // 没有在途改动的会话，两份列表里是同一个对象。
  const settled = new Set(shown);
  const changing = new Set(changes.map(({ thread }) => threadKey(thread)));
  const confirmed = threads.filter(
    (thread) => !settled.has(thread) && changing.has(threadKey(thread)),
  );
  const base = {
    threads: [...threads, ...changes.map(({ thread }) => thread)],
    ...(confirmed.length > 0 ? { confirmed } : {}),
  };
  return changes.map((change) => {
    const { thread } = change;
    const move = moveOf(thread, change.group);
    const group = change.group && (confirm?.(thread, change.group, move) ?? change.group);
    return {
      ...change,
      group,
      base,
      wanted: group,
      ...(move ? { move } : {}),
      ...(group && !tree.has(group.id) && !shownTree.has(group.id) ? { fresh: true } : {}),
    };
  });
}

/**
 * 只留没保存的。新建的组只要有一个会话写成功过，之后消失就是被解散了，重试不能再建；`unsure` 是没收到
 * 答复、可能已经保存的写入，按写成功过处理。
 */
export function unsavedThreadGroupWrites<T extends Thread>(
  writes: readonly ThreadGroupWrite<T>[],
  saved: (index: number) => boolean,
  unsure = false,
): ThreadGroupWrite<T>[] {
  const unsaved = writes.filter((_, index) => !saved(index));
  if (unsaved.length === writes.length && !unsure) return unsaved;
  // 一次可能传来几批写入，每批各有一份。
  const bases = new Map(
    [...new Set(writes.map(({ base }) => base))].map((base) => {
      const done = writes
        .filter((write, index) => write.base === base && saved(index))
        .map(({ thread, group }) => ({ thread, group }));
      return [base, { ...base, saved: [...(base.saved ?? []), ...done] }];
    }),
  );
  return unsaved.map(({ fresh: _, ...write }) => ({ ...write, base: bases.get(write.base)! }));
}

/**
 * 重试前先读一遍现在的会话，记下哪些项后来改过，再看要写什么。每一项和会话自己的对照值比：已保存的是写入的值，
 * 其他是提交前的原值，后来才有的是首次读到的值。后来才有的若和提交前、这次写入的值都不同，读到就算改过。
 */
function readLabels(base: ThreadGroupBase, live: readonly Thread[]) {
  const saved = base.saved ?? [];
  const pathsOf = (threads: readonly Thread[]) =>
    threads.map((thread) => [threadKey(thread), pathOf(thread.group)] as const);
  const own = new Map(pathsOf(base.threads));
  const confirmed = new Map(pathsOf(base.confirmed ?? []));
  for (const { thread, group } of saved) {
    own.set(threadKey(thread), pathOf(group));
    confirmed.delete(threadKey(thread));
  }
  const known = labelKeys([...base.threads, ...saved]);
  const joined = new Map(base.joined);
  const edited = new Set(base.edited);
  type Value = { readonly entry: Entry; holders: number; later: boolean };
  const values = new Map<string, Map<string, Value>>();
  for (const thread of live) {
    const path = own.get(threadKey(thread));
    const seen = base.joined?.get(threadKey(thread)) ?? [];
    const added: Entry[] = [];
    for (const entry of pathOf(thread.group)) {
      const from = [path, confirmed.get(threadKey(thread)), seen].flatMap(
        (held) => entryIn(held, entry.id) ?? [],
      );
      if (from.length === 0) added.push(entry);
      for (const label of LABELS) {
        const field = fieldKey(entry.id, label);
        const key = valueKey(entry[label]);
        const edit = editKey(thread, entry.id, label);
        const unchanged =
          from.length > 0
            ? from.some((held) => valueKey(held[label]) === key)
            : known.has(labelKey(entry, label));
        if (!unchanged) edited.add(edit);
        const held = values.get(field) ?? new Map<string, Value>();
        values.set(field, held);
        const value = held.get(key) ?? { entry, holders: 0, later: false };
        held.set(key, value);
        value.holders += 1;
        value.later ||= edited.has(edit);
      }
    }
    if (added.length > 0) joined.set(threadKey(thread), [...seen, ...added]);
  }
  const valuesOf = (id: string, label: Label) => [...(values.get(fieldKey(id, label)) ?? [])];
  return {
    /** 带着这次读到的改动，交给下一次重试。 */
    base: { ...base, joined, edited },
    own,
    edited,
    /** 这一项提交后出现过的值，各取一个持有它的副本。 */
    later: (id: string, label: Label) =>
      valuesOf(id, label).flatMap(([, value]) => (value.later ? [value.entry] : [])),
    /** 除了持有 `mine` 的这条会话，其他会话现在的值。 */
    others: (id: string, label: Label, mine: Entry | undefined) =>
      valuesOf(id, label).flatMap(([key, { entry, holders }]) =>
        holders > (mine && key === valueKey(mine[label]) ? 1 : 0) ? [entry] : [],
      ),
  };
}

/**
 * 逐项决定会话将要存下的名称和图标，不看侧栏显示的合并值。会话已有的那几级只写这次改过、它自己还是原值的
 * 项；别的会话上又出现了第三个值时，分不清先后，保留现值。
 *
 * 会话还没有的那几级，和加入别的组时会话已有但没改过的那几级，取目标组现在的值：提交后只出现过一个新值就用它，
 * 没有就用各成员一致的值。不一致时只用还有会话持有的值，不把已经离开的会话的旧值写回来。
 */
function resolvedLabels(
  path: readonly Entry[],
  write: ThreadGroupWrite,
  live: ThreadGroup | null | undefined,
  { own, edited, later, others }: ReturnType<typeof readLabels>,
) {
  const from = own.get(threadKey(write.thread));
  const to = pathOf(write.wanted);
  const joining = joins(write);
  let kept = false;
  let unclear = false;
  let skipped = false;
  const pick = <K extends Label>(entry: Entry, label: K): Entry[K] => {
    const was = entryIn(from, entry.id);
    const held = entryIn(pathOf(live), entry.id);
    const next = entryIn(to, entry.id);
    // 首次没选过、后来才多出来的父级：会话已有就保留自己的，没有又不止一个值就整条不写。
    if (!next) {
      const current = others(entry.id, label, held);
      if (held) {
        if ((joining || write.move) && current.some((o) => !sameValue(o[label], held[label])))
          unclear = true;
        return held[label];
      }
      if (current.length > 1) skipped = true;
      return (current[0] ?? entry)[label];
    }
    const changed = edited.has(editKey(write.thread, entry.id, label));
    const newer = later(entry.id, label);
    if (!held || joining) {
      const current = others(entry.id, label, held);
      const only = newer.length === 1 ? newer[0] : current.length === 1 ? current[0] : undefined;
      if (held && changed) {
        if (!only || !sameValue(only[label], held[label])) kept = true;
        return held[label];
      }
      if (only) return only[label];
      if (current.length === 0) return (held ?? next)[label];
      const inUse = current.some((other) => sameValue(other[label], next[label]));
      if (newer.length > 0 || !inUse) unclear = true;
      else return next[label];
      return (held ?? (inUse ? next : entry))[label];
    }
    if (!was || sameValue(was[label], next[label]) || sameValue(held[label], next[label]))
      return held[label];
    if (!changed && newer.every((other) => sameValue(other[label], next[label])))
      return next[label];
    kept = true;
    return held[label];
  };
  const labels = path.map((entry) => {
    const { icon: _, ...rest } = entry;
    const icon = pick(entry, "icon");
    return { ...rest, name: pick(entry, "name"), ...(icon ? { icon } : {}) };
  });
  return skipped ? undefined : { labels, kept, unclear };
}

function retriedMove(
  write: ThreadGroupWrite,
  move: NonNullable<ThreadGroupWrite["move"]>,
  live: ThreadGroup,
  threads: readonly Thread[],
  tree: ThreadGroupTree,
  shown: readonly Thread[],
): readonly Entry[] | null {
  const path = threadGroupChain(tree, live);
  const at = path.findIndex(({ id }) => id === move.id);
  if (at < 0) return null;
  const placedAt = path[at]!.placedAt ?? 0;
  if (placedAt > move.placedAt) return null;
  // 其他成员已经带着这次移动保存成功，树里就是新位置，照着补齐。
  if (placedAt === move.placedAt) return path[at - 1]?.id === move.parentId ? path : null;
  const { topLevel, groups } = threadGroupMoveTargets(threads, move.id);
  const parent =
    move.parentId === undefined
      ? null
      : path.slice(0, at).some(({ id }) => id === move.parentId)
        ? tree.get(move.parentId)
        : (tree.has(move.parentId) ? groups : threadGroupMoveTargets(shown, move.id).groups).find(
            ({ id }) => id === move.parentId,
          );
  if (parent === undefined || (parent === null && !topLevel)) return null;
  return [...pathOf(parent), { ...path[at]!, placedAt: move.placedAt }, ...path.slice(at + 1)];
}

/** 重试后会话所在的各级，移出分组为 null，不该再写为 undefined。名称和图标另外决定。 */
function retriedPath(
  write: ThreadGroupWrite,
  live: ThreadGroup | null | undefined,
  threads: readonly Thread[],
  tree: ThreadGroupTree,
  shown: readonly Thread[],
  shownTree: ThreadGroupTree,
): readonly Entry[] | null | undefined {
  const { group, move, fresh, dissolved } = write;
  if (live && dissolved !== undefined) {
    const path = threadGroupChain(tree, live);
    const at = path.findIndex(({ id }) => id === dissolved);
    // 要解散的组后来又换了父级，以那次移动为准。
    if (at >= 0 && path[at - 1]?.id !== (move ? move.parentId : group?.id)) return undefined;
    if (!move) return group && path.slice(0, at);
  }
  if (group === null) return null;
  if (joins(write)) {
    const joined = tree.get(group.id);
    if (joined) return pathOf(joined);
    if (!fresh && !shownTree.has(group.id)) return undefined;
    const parentId = group.parents?.at(-1)?.id;
    if (parentId === undefined) return [group];
    const parents = pathOf(tree.get(parentId) ?? shownTree.get(parentId));
    return parents.length > 0 && parents.length < MAX_THREAD_GROUP_DEPTH
      ? [...parents, group]
      : undefined;
  }
  if (!live) return undefined;
  return move ? (retriedMove(write, move, live, threads, tree, shown) ?? undefined) : pathOf(live);
}

/** 会话要进入另一个组。解散是退回父组，不算。 */
const joins = ({ thread, group, dissolved }: ThreadGroupWrite) =>
  dissolved === undefined && !!group && group.id !== thread.group?.id;

/** 位置没变，或者只是补名称：沿会话现在的位置补，不会撤销之后的移动或解散。 */
const stillInPlace = ({ thread, group, move, dissolved, base }: ThreadGroupWrite, live: Thread) =>
  sameThreadGroupPlacement(live.group, thread.group) ||
  (!move && !!group && group.id === thread.group?.id) ||
  // 提交时自己的在途改动后来失败，退回了原位。解散时已经不在那个组里，不用再写。
  (dissolved === undefined &&
    !!base.confirmed?.some(
      (before) =>
        threadKey(before) === threadKey(live) && sameThreadGroupPlacement(live.group, before.group),
    ));

// 用户之后的操作优先：会话已归档、换了组或位置，目标组已解散、又被移走或放不下时都跳过。
// 结果带着最新会话，再失败时可以继续传回来。`threads` 是服务器已确认的分组；`shown` 是界面显示的，只用来认出
// 目标组还在保存中，没有解散。
export function threadGroupRetries<T extends Thread>(
  threads: readonly T[],
  unsaved: readonly ThreadGroupWrite[],
  shown: readonly Thread[] = threads,
): ThreadGroupWrite<T>[] & Skipped {
  // 固定顺序，会话在界面上怎么排都得到同样的结果。
  const active = (thread: Thread) => thread.archivedAt === null;
  const byKey = new Map(
    threads
      .filter(active)
      .map((thread): [string, T] => [threadKey(thread), thread])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  const live = [...byKey.values()];
  const tree = threadGroupTree(live);
  const shownTree = shown === threads ? tree : threadGroupTree(shown.filter(active));
  const read = new Map(
    [...new Set(unsaved.map(({ base }) => base))].map((base) => [base, readLabels(base, live)]),
  );
  let anyKept = false;
  let anyUnclear = false;
  const skipped: T[] = [];
  const retries = unsaved.flatMap((write) => {
    const thread = byKey.get(threadKey(write.thread));
    if (!thread || !stillInPlace(write, thread)) return [];
    const path = retriedPath(write, thread.group, live, tree, shown, shownTree);
    if (path === undefined) return [];
    const now = read.get(write.base)!;
    let group: ThreadGroup | null = null;
    if (path) {
      const resolved = resolvedLabels(path, write, thread.group, now);
      if (!resolved) {
        skipped.push(thread);
        return [];
      }
      anyKept ||= resolved.kept;
      anyUnclear ||= resolved.unclear;
      group = storedGroup(resolved.labels, write.group);
    }
    return sameThreadGroup(group, thread.group)
      ? []
      : [{ ...write, thread, group, base: now.base }];
  });
  return Object.assign(
    retries.map((write) => ({ ...write, kept: anyKept, unclear: anyUnclear })),
    skipped.length > 0 && { skipped },
  );
}

const MAX_NAMED_THREADS = 3;
const namedThreads = (threads: readonly Thread[]) => ({
  threads: threads
    .slice(0, MAX_NAMED_THREADS)
    .map(({ title }) => title)
    .join(", "),
  more: threads.length - MAX_NAMED_THREADS,
});

function skippedNotice(skipped: readonly Thread[], m: M) {
  const { threads, more } = namedThreads(skipped);
  return more > 0
    ? m(
        msg`Skipped: ${{ threads }} and ${{ count: more }} more. The group is now under a parent group with more than one name or icon. Choose their group again.`,
      )
    : m(
        msg`Skipped: ${{ threads }}. The group is now under a parent group with more than one name or icon. Choose their group again.`,
      );
}

/**
 * 重试后要让用户核对的事：什么都没写，保留了后来改过的名称、图标，在不一致的里面用了一个，或跳过了哪些会话；
 * 没有就返回 null。
 */
export function threadGroupRetryNotice(retries: readonly ThreadGroupWrite[] & Skipped, m: M) {
  const { skipped = [] } = retries;
  if (retries.length === 0 && skipped.length === 0)
    return m(
      msg(
        "Nothing was updated. These threads or their groups may have changed, so check them first.",
      ),
    );
  const notices = [
    retries.some(({ kept }) => kept) &&
      m(
        msg(
          "Some names or icons changed in the meantime and were kept. Check them, and edit the group again if needed.",
        ),
      ),
    retries.some(({ unclear }) => unclear) &&
      m(
        msg(
          "Threads in this group have different names or icons, so Retry uses one of them. Check them, and edit the group again if needed.",
        ),
      ),
    skipped.length > 0 && skippedNotice(skipped, m),
  ].filter(Boolean);
  return notices.length > 0 ? notices.join(" ") : null;
}

/**
 * 逐会话写入的结果汇总：失败的写入、可传给重试的未保存项、给用户看的说明；全部成功返回 null。
 * 结果为 null 表示会话所在的服务器太旧，没有发送。
 */
export function unsavedThreadGroups<T extends Thread>(
  writes: readonly ThreadGroupWrite<T>[] & Skipped,
  results: readonly (AtomCommandResult<unknown, unknown> | null)[],
  m: M,
) {
  const failed = writes.flatMap(({ thread }, index) => {
    const result = results[index];
    if (result === null) {
      const message = m(msg("Update the server to use subgroups"));
      return [{ index, thread, conflict: false, unsure: false, message }];
    }
    if (result?._tag !== "Failure") return [];
    const error = squashAtomCommandFailure(result);
    const conflict =
      error instanceof Error && error.message.startsWith("The thread group changed.");
    return [
      {
        index,
        thread,
        conflict,
        // 只有服务端明确拒绝，或连接断着没发出去，才确定没有保存。
        unsure:
          !conflict && (isAtomCommandOutcomeUnknown(result) || !isEnvironmentRpcUnavailable(error)),
        message: thrownErrorMessage(error, m) || m(msg("Check the connection and try again.")),
      },
    ];
  });
  if (failed.length === 0) return null;
  const indexes = new Set(failed.map(({ index }) => index));
  const unsaved = unsavedThreadGroupWrites(
    writes,
    (index) => !indexes.has(index),
    failed.some(({ unsure }) => unsure),
  );
  const { threads, more } = namedThreads(unsaved.map(({ thread }) => thread));
  const saved = writes.length - unsaved.length;
  const description = [
    saved > 0 && m(msg`Saved ${{ saved }} of ${{ total: writes.length }}.`),
    more > 0
      ? m(msg`Not saved: ${{ threads }} and ${{ count: more }} more.`)
      : m(msg`Not saved: ${{ threads }}.`),
    threadGroupRetryNotice(writes, m),
    failed.find(({ conflict }) => conflict)?.message,
    failed.find(({ conflict }) => !conflict)?.message,
  ]
    .filter(Boolean)
    .join(" ");
  return { failed, unsaved, description };
}
