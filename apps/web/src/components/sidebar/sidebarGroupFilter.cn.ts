import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { researchLinks } from "@t3tools/client-runtime/state/research-threads";
import {
  threadGroupChain,
  type ThreadGroupTree,
} from "@t3tools/client-runtime/state/thread-group-tree";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "~/hooks/useLocalStorage";

type Thread = EnvironmentThreadShell;
const keyOf = (thread: Thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
const GroupFilter = Schema.Struct({
  only: Schema.NullOr(Schema.String),
  hidden: Schema.Array(Schema.String),
});
type GroupFilter = typeof GroupFilter.Type;
const ALL: GroupFilter = { only: null, hidden: [] };
const SHOW_ALL = {
  only: null,
  hidden: [],
  active: false,
  pendingCount: 0,
  includesGroup: (_group: ThreadGroup | null | undefined) => true,
  includesThread: (_thread: Thread) => true,
} as const;

export function resolveSidebarGroupFilter(
  saved: GroupFilter,
  tree: ThreadGroupTree,
  threads: readonly Thread[],
  scopedThreads: readonly Thread[],
  openKey: string | null,
  delegatedUnderParent: ReadonlySet<string>,
) {
  if (saved.only === null && saved.hidden.length === 0) return SHOW_ALL;
  const links = researchLinks(threads);
  const pathOf = (group: ThreadGroup | null | undefined) =>
    group ? threadGroupChain(tree, group) : [];
  const live = new Set(
    filterVisibleThreadListThreads(threads, { delegatedUnderParent }).flatMap((thread) =>
      pathOf(thread.group).map((group) => group.id),
    ),
  );
  const only = saved.only !== null && live.has(saved.only) ? (tree.get(saved.only) ?? null) : null;
  const hidden = [...new Set(saved.hidden)].flatMap((id) => {
    const group = tree.get(id);
    return group && live.has(id) ? [group] : [];
  });
  if (only === null && hidden.length === 0) return SHOW_ALL;
  const hiddenIds = new Set(hidden.map(({ id }) => id));
  const includesGroup = (group: ThreadGroup | null | undefined) => {
    const path = pathOf(group);
    return only ? path.some(({ id }) => id === only.id) : !path.some(({ id }) => hiddenIds.has(id));
  };
  const includesThread = (thread: Thread) => {
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    const key = scopedThreadKey(ref);
    const main = delegatedUnderParent.has(threadKey(ref)) ? links.get(key) : undefined;
    return (
      key === openKey ||
      (main !== undefined && keyOf(main) === openKey) ||
      includesGroup(main === undefined ? thread.group : main.group)
    );
  };
  const pendingCount = scopedThreads.filter((thread) => {
    if (thread.settledOverride === "settled" || includesThread(thread)) return false;
    const status = resolveThreadListRowStatus(thread);
    return (
      status === "approval" || status === "input" || status === "failed" || status === "action"
    );
  }).length;
  return { only, hidden, active: true, pendingCount, includesGroup, includesThread };
}

export function useSidebarGroupFilter(
  tree: ThreadGroupTree,
  threads: readonly Thread[],
  scopedThreads: readonly Thread[],
  openKey: string | null,
  delegatedUnderParent: ReadonlySet<string>,
) {
  const [saved, setSaved] = useLocalStorage("t3code.cn.sidebarGroupFilter", ALL, GroupFilter);
  const filter = resolveSidebarGroupFilter(
    saved,
    tree,
    threads,
    scopedThreads,
    openKey,
    delegatedUnderParent,
  );
  const clear = () => setSaved(ALL);
  return {
    ...filter,
    clear,
    onlyShow: (id: string) => setSaved({ only: id, hidden: [] }),
    hide: (id: string) =>
      setSaved({
        only: null,
        hidden: [...new Set([...filter.hidden.map((group) => group.id), id])],
      }),
    restore: (id: string) =>
      setSaved({
        only: null,
        hidden: filter.hidden.flatMap((group) => (group.id === id ? [] : [group.id])),
      }),
  };
}
