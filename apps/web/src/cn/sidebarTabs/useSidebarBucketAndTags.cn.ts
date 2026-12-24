import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { useEffect, useState } from "react";

import { useSidebarListOption } from "~/components/sidebar/sidebarListOptions.cn";
import { useLocalStorage, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { useUiStateStore } from "~/uiStateStore";

import { useServerAutoTagTitleRules } from "./autoTagRulesStore.cn";
import type { SidebarBucketTabsProps } from "./SidebarBucketTabs";
import { resolveSidebarTagThreadStatus } from "./sidebarTagStatus.logic";
import {
  decodeSidebarViewState,
  findSidebarViewThread,
  getSidebarTabs,
  movePinnedTag,
  normalizePinnedTags,
  SIDEBAR_EXCLUDED_TAGS_KEY,
  SIDEBAR_TAG_TABS_KEY,
  SIDEBAR_VIEW_STATE_KEY,
  sidebarTagViewKey,
  type SidebarViewKey,
} from "./sidebarTabs.logic";
import type { ThreadTagsDialogProps } from "./ThreadTagsDialog";
import {
  collectSidebarTagCounts,
  isTagInList,
  resolveMajorTags,
  threadHasAnyEffectiveTag,
  threadHasEffectiveTag,
  toggleTagInList,
} from "./threadTags.logic";

const ExcludedTagsSchema = Schema.Array(Schema.String);
const PinnedTagsSchema = Schema.Struct({ pinnedTags: Schema.Array(Schema.Unknown) });
const NO_PINNED_TAGS: typeof PinnedTagsSchema.Type = { pinnedTags: [] };
const NO_EXCLUDED_TAGS: ReadonlyArray<string> = [];

function readSessionViewState() {
  try {
    return decodeSidebarViewState(window.sessionStorage.getItem(SIDEBAR_VIEW_STATE_KEY));
  } catch {
    return decodeSidebarViewState(null);
  }
}

export interface UseSidebarBucketAndTagsInput {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly listedThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projectDisplayNameByKey: ReadonlyMap<string, string>;
  readonly routeThreadRef: ScopedThreadRef | null;
  readonly routeDraftId?: string | null;
  readonly delegatedUnderParent: ReadonlySet<string>;
}

export function useSidebarBucketAndTags(input: UseSidebarBucketAndTagsInput) {
  const {
    threads,
    listedThreads,
    projectDisplayNameByKey,
    routeThreadRef,
    routeDraftId,
    delegatedUnderParent,
  } = input;

  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [allExcludedTags, setAllExcludedTags] = useLocalStorage(
    SIDEBAR_EXCLUDED_TAGS_KEY,
    NO_EXCLUDED_TAGS,
    ExcludedTagsSchema,
  );
  const [temporaryExclusions, setTemporaryExclusions] = useState(NO_EXCLUDED_TAGS);
  const [pinConfig] = useLocalStorage(SIDEBAR_TAG_TABS_KEY, NO_PINNED_TAGS, PinnedTagsSchema);
  const [viewState, setViewState] = useState(readSessionViewState);
  const [tagDialogThreadRef, setTagDialogThreadRef] = useState<ScopedThreadRef | null>(null);
  const serverAutoTagRules = useServerAutoTagTitleRules();
  const localVisits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const filterBarShown = useSidebarListOption("tagFilterBar");
  const pinnedTags = normalizePinnedTags(pinConfig.pinnedTags);
  const tabs = getSidebarTabs(pinnedTags);
  const activeView =
    filterBarShown && tabs.some(({ id }) => id === viewState.activeView)
      ? viewState.activeView
      : "all";
  const viewTag = activeView === "all" ? null : activeView.slice(4);
  const excludedTags = viewTag === null ? allExcludedTags : temporaryExclusions;
  const setExcludedTags = viewTag === null ? setAllExcludedTags : setTemporaryExclusions;
  const routeKey = routeThreadRef ? scopedThreadKey(routeThreadRef) : (routeDraftId ?? null);
  const [dismissedRouteKey, setDismissedRouteKey] = useState<string | null>(null);
  if (dismissedRouteKey !== null && dismissedRouteKey !== routeKey) {
    setDismissedRouteKey(null);
  }

  // 设置隐藏标签栏或另一窗口取消固定时，保留「全部」的持久排除，清掉当前页的临时筛选。
  const [wasFilterBarShown, setWasFilterBarShown] = useState(filterBarShown);
  if (activeView !== viewState.activeView || filterBarShown !== wasFilterBarShown) {
    setViewState({ ...viewState, activeView });
    setWasFilterBarShown(filterBarShown);
    setSelectedTag(null);
    setTemporaryExclusions(NO_EXCLUDED_TAGS);
  } else {
    if (selectedTag !== null && isTagInList(pinnedTags, selectedTag)) setSelectedTag(null);
    const unpinnedExclusions = temporaryExclusions.filter((tag) => !isTagInList(pinnedTags, tag));
    if (unpinnedExclusions.length !== temporaryExclusions.length) {
      setTemporaryExclusions(unpinnedExclusions);
    }
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 将浏览器会话内的页面和主动打开记录写入 sessionStorage
  useEffect(() => {
    try {
      window.sessionStorage.setItem(SIDEBAR_VIEW_STATE_KEY, JSON.stringify(viewState));
    } catch {
      // 隐私模式或存储不可用时仍可在当前侧栏使用。
    }
  }, [viewState]);

  const handleSelectSidebarTag = (nextTag: string | null) => {
    if (nextTag !== null && isTagInList(excludedTags, nextTag)) {
      setExcludedTags(toggleTagInList(excludedTags, nextTag));
    }
    setSelectedTag(nextTag);
  };
  const handleToggleExcludedTag = (tag: string) => {
    if (selectedTag !== null && isTagInList([selectedTag], tag)) {
      setSelectedTag(null);
    }
    setExcludedTags(toggleTagInList(excludedTags, tag));
  };
  const handleClearExcludedTags = () => setExcludedTags(NO_EXCLUDED_TAGS);

  const projectTitleOf = (thread: EnvironmentThreadShell) =>
    projectDisplayNameByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null;
  const hasTag = (thread: EnvironmentThreadShell, tag: string) =>
    threadHasEffectiveTag(thread, tag, projectTitleOf(thread), serverAutoTagRules);

  const pageThreads =
    viewTag === null ? listedThreads : listedThreads.filter((t) => hasTag(t, viewTag));
  const filteredThreads =
    !filterBarShown || (selectedTag === null && excludedTags.length === 0)
      ? pageThreads
      : pageThreads.filter(
          (t) =>
            (selectedTag === null || hasTag(t, selectedTag)) &&
            !threadHasAnyEffectiveTag(t, excludedTags, projectTitleOf(t), serverAutoTagRules),
        );

  const routeRowThreadRef = routeThreadRef
    ? resolveListedAncestorThreadRef(routeThreadRef, threads)
    : null;
  const routeRowThreadKey = routeRowThreadRef ? scopedThreadKey(routeRowThreadRef) : null;
  const activeRouteTagThread = findSidebarViewThread(threads, routeThreadRef);
  const outsideViewTitle =
    viewTag === null || routeKey === dismissedRouteKey
      ? null
      : activeRouteTagThread !== null
        ? findSidebarViewThread(pageThreads, routeRowThreadRef) !== null
          ? null
          : activeRouteTagThread.title
        : routeDraftId != null && routeThreadRef === null
          ? "新会话"
          : null;

  const rememberOpenedThread = (ref: ScopedThreadRef) => {
    if (findSidebarViewThread(filteredThreads, ref) === null) return;
    setViewState((current) => {
      const previous = current.lastByView[activeView];
      if (previous?.environmentId === ref.environmentId && previous.threadId === ref.threadId) {
        return current;
      }
      return { ...current, lastByView: { ...current.lastByView, [activeView]: ref } };
    });
  };

  const switchView = (
    next: SidebarViewKey,
    onSwitch: (restore: ScopedThreadRef | null) => void,
    scopedProjectKeys: ReadonlySet<string> | null,
  ) => {
    if (next === activeView || !tabs.some(({ id }) => id === next)) return;
    const candidates =
      next === "all"
        ? allExcludedTags.length === 0
          ? listedThreads
          : listedThreads.filter(
              (thread) =>
                !threadHasAnyEffectiveTag(
                  thread,
                  allExcludedTags,
                  projectTitleOf(thread),
                  serverAutoTagRules,
                ),
            )
        : listedThreads.filter((thread) => hasTag(thread, next.slice(4)));
    const remembered = viewState.lastByView[next];
    const restore =
      remembered &&
      findSidebarViewThread(
        filterVisibleThreadListThreads(candidates, { scopedProjectKeys, delegatedUnderParent }),
        remembered,
      )
        ? remembered
        : null;
    setViewState((current) => ({ ...current, activeView: next }));
    setSelectedTag(null);
    setTemporaryExclusions(NO_EXCLUDED_TAGS);
    setDismissedRouteKey(routeKey);
    onSwitch(restore);
  };

  const updatePinnedTags = (update: (current: ReadonlyArray<string>) => ReadonlyArray<string>) => {
    writeLocalStorageValue(
      SIDEBAR_TAG_TABS_KEY,
      (current) => ({ pinnedTags: update(normalizePinnedTags(current.pinnedTags)) }),
      NO_PINNED_TAGS,
      PinnedTagsSchema,
      { keepRejected: true },
    );
  };

  const tagDialogThread =
    tagDialogThreadRef === null
      ? null
      : (threads.find(
          (candidate) =>
            candidate.environmentId === tagDialogThreadRef.environmentId &&
            candidate.id === tagDialogThreadRef.threadId,
        ) ?? null);

  const handleOpenActiveThreadTags = () => {
    if (activeRouteTagThread === null) return;
    setTagDialogThreadRef(
      scopeThreadRef(activeRouteTagThread.environmentId, activeRouteTagThread.id),
    );
  };

  const handleTagDialogOpenChange = (open: boolean) => {
    if (!open) setTagDialogThreadRef(null);
  };

  const getBucketTabsProps = (
    snoozeNow: string,
    isSearching: boolean,
    onSwitch: (restore: ScopedThreadRef | null) => void,
    scopedProjectKeys: ReadonlySet<string> | null,
  ): SidebarBucketTabsProps => {
    const countTags = (candidates: ReadonlyArray<EnvironmentThreadShell>) =>
      collectSidebarTagCounts(
        filterVisibleThreadListThreads(candidates, { scopedProjectKeys, delegatedUnderParent }),
        projectTitleOf,
        snoozeNow,
        true,
        serverAutoTagRules,
        (thread) =>
          resolveSidebarTagThreadStatus(
            thread,
            localVisits[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
          ),
      );
    const allTagCounts = filterBarShown ? countTags(listedThreads) : [];
    return {
      tagCounts:
        viewTag === null
          ? allTagCounts
          : countTags(pageThreads).filter(({ tag }) => sidebarTagViewKey(tag) !== activeView),
      allTagCounts,
      tabs,
      activeView,
      onSwitchView: (view) => switchView(view, onSwitch, scopedProjectKeys),
      onPinTag: (tag) => {
        if (!allTagCounts.some((item) => isTagInList([item.tag], tag))) return;
        updatePinnedTags((current) => normalizePinnedTags([...current, tag]));
      },
      onUnpinTag: (tag) => {
        if (activeView === sidebarTagViewKey(tag)) switchView("all", onSwitch, scopedProjectKeys);
        updatePinnedTags((current) => current.filter((item) => !isTagInList([item], tag)));
      },
      onMoveTag: (tag, direction) =>
        updatePinnedTags((current) => movePinnedTag(current, tag, direction)),
      majorTags: resolveMajorTags(serverAutoTagRules),
      selectedTag,
      onSelectTag: handleSelectSidebarTag,
      excludedTags,
      onToggleExcludedTag: handleToggleExcludedTag,
      onClearExcludedTags: handleClearExcludedTags,
      canTagActiveThread: activeRouteTagThread !== null,
      onOpenActiveThreadTags: handleOpenActiveThreadTags,
      outsideViewTitle,
      showSearchScope: isSearching && viewTag !== null,
      hidden: !filterBarShown,
    };
  };

  const tagDialogProps: ThreadTagsDialogProps<EnvironmentThreadShell> = {
    open: tagDialogThread !== null,
    onOpenChange: handleTagDialogOpenChange,
    thread: tagDialogThread,
    projectTitle: tagDialogThread ? projectTitleOf(tagDialogThread) : null,
    allThreads: listedThreads,
    projectTitleOf,
  };

  return {
    activeView,
    // oxlint-disable-next-line t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs
    settledMoreLabel: viewTag === null ? null : "显示更早的会话",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs
    emptyViewLabel: viewTag === null ? null : "当前标签页暂无匹配的会话",
    filteredThreads,
    pinnedGroupThreads: viewTag === null ? threads : pageThreads,
    routeRowThreadKey,
    findRouteRevealThread: (key: string) =>
      key === routeRowThreadKey
        ? (findSidebarViewThread(pageThreads, routeRowThreadRef) ?? undefined)
        : undefined,
    rememberOpenedThread,
    openTagDialog: setTagDialogThreadRef,
    getBucketTabsProps,
    tagDialogProps,
  };
}
