import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
  type DerivedThreadListShelves,
} from "@t3tools/client-runtime/state/thread-list";
import { wantedOlderSettledPages } from "@t3tools/client-runtime/state/threads";
import { T } from "gt-react";
import { useState } from "react";

import type { useOlderSettledShelf } from "~/state/olderSettledShelf";

import type { useSidebarGroupFilter } from "./sidebarGroupFilter.cn";

type Shelf = ReturnType<typeof useOlderSettledShelf>;

export function useSidebarSettledTail(
  projectScopeKey: string | null,
  groupFilter: Pick<ReturnType<typeof useSidebarGroupFilter>, "only" | "hidden">,
) {
  const scopeKey = JSON.stringify([
    projectScopeKey,
    groupFilter.only?.id ?? null,
    groupFilter.hidden.map(({ id }) => id),
  ]);
  const [tail, setTail] = useState({
    scopeKey,
    count: THREAD_LIST_SETTLED_INITIAL_COUNT,
  });
  if (tail.scopeKey !== scopeKey) {
    setTail({ scopeKey, count: THREAD_LIST_SETTLED_INITIAL_COUNT });
  }
  return {
    visibleCount: tail.scopeKey === scopeKey ? tail.count : THREAD_LIST_SETTLED_INITIAL_COUNT,
    increaseLimit: (fromCount?: number) =>
      setTail((current) => ({
        scopeKey: current.scopeKey,
        count: (fromCount ?? current.count) + THREAD_LIST_SETTLED_PAGE_COUNT,
      })),
  };
}

export function sidebarSettledPagination(
  filtered: boolean,
  shelf: Shelf,
  { hiddenSettledCount, settledCount }: DerivedThreadListShelves<EnvironmentThreadShell>,
  automaticLoadFailed: boolean,
) {
  const next = filtered
    ? wantedOlderSettledPages({
        requested: shelf.pages,
        environments: shelf.environments,
        listedCount: 0,
        visibleCount: 1,
      })
    : shelf.pages;
  const hasNextPage = next !== shelf.pages;
  const failed = filtered ? shelf.failed && hiddenSettledCount === 0 : automaticLoadFailed;
  return {
    failed,
    hasMore: hiddenSettledCount > 0 || (filtered && (hasNextPage || shelf.loading || failed)),
    showMore: (increaseLimit: (fromCount?: number) => void) => {
      if (shelf.loading) return;
      if (!filtered || failed) shelf.retry();
      if (failed) return;
      if (filtered && hiddenSettledCount === 0) {
        if (!hasNextPage) return;
        shelf.grow(next);
        increaseLimit(settledCount);
        return;
      }
      increaseLimit();
    },
  };
}

export function ShowOlderSettledThreads() {
  return <T>Show older threads</T>;
}
