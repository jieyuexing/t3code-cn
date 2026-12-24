import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { DerivedThreadListShelves } from "@t3tools/client-runtime/state/thread-list";
import { wantedOlderSettledPages } from "@t3tools/client-runtime/state/threads";
import { useState } from "react";

import type { useOlderSettledShelf } from "~/state/olderSettledShelf";

import type { SidebarViewKey } from "./sidebarTabs.logic";

type OlderSettledShelf = ReturnType<typeof useOlderSettledShelf>;

export function useSidebarFolderPagination(view: SidebarViewKey) {
  const [previousView, setPreviousView] = useState(view);
  const [showAllFolderKeys, setShowAllFolderKeys] = useState<ReadonlySet<string>>(() => new Set());
  if (previousView !== view) {
    setPreviousView(view);
    setShowAllFolderKeys(new Set());
  }
  return [showAllFolderKeys, setShowAllFolderKeys] as const;
}

export function sidebarSettledScopeKey(projectScopeKey: string | null, view: SidebarViewKey) {
  return JSON.stringify([projectScopeKey, view]);
}

// 标签页只在点击时请求一批历史，避免为填满可见行数而连续扫描。
export function sidebarSettledAutomaticCount(view: SidebarViewKey, visibleCount: number) {
  return view === "all" ? visibleCount : 0;
}

export function sidebarSettledShelfWindow(
  view: SidebarViewKey,
  shelf: OlderSettledShelf,
  visibleThreads: ReadonlyArray<EnvironmentThreadShell>,
) {
  return view === "all"
    ? { isListedSettled: shelf.isListed, unloadedSettledCount: shelf.unloadedCount(visibleThreads) }
    : {};
}

export function sidebarSettledShelfControls(
  view: SidebarViewKey,
  shelf: OlderSettledShelf,
  { hiddenSettledCount, settledCount }: DerivedThreadListShelves<EnvironmentThreadShell>,
  automaticLoadFailed: boolean,
) {
  const isTagView = view !== "all";
  const nextTagPages = isTagView
    ? wantedOlderSettledPages({
        requested: shelf.pages,
        environments: shelf.environments,
        listedCount: 0,
        visibleCount: 1,
      })
    : shelf.pages;
  const canLoadTagPage = nextTagPages !== shelf.pages;
  // 某个环境失败时，先让其他环境已加载的匹配行正常展开，再显示重试。
  const failed = isTagView ? shelf.failed && hiddenSettledCount === 0 : automaticLoadFailed;
  const tagHasHistory = isTagView && (canLoadTagPage || shelf.loading || failed);

  return {
    failed,
    hasMore: hiddenSettledCount > 0 || tagHasHistory,
    canShowShelf: !isTagView || settledCount > 0 || tagHasHistory,
    showMore: (increaseLimit: (fromCount?: number) => void) => {
      if (shelf.loading) return;
      if (!isTagView || failed) shelf.retry();
      if (failed) return;
      if (isTagView && hiddenSettledCount === 0) {
        if (!canLoadTagPage) return;
        shelf.grow(nextTagPages);
        increaseLimit(settledCount);
      } else {
        increaseLimit();
      }
    },
  };
}
