import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { DerivedThreadListShelves } from "@t3tools/client-runtime/state/thread-list";
import { wantedOlderSettledPages } from "@t3tools/client-runtime/state/threads";
import { T } from "gt-react";

import type { useOlderSettledShelf } from "~/state/olderSettledShelf";

type Shelf = ReturnType<typeof useOlderSettledShelf>;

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
