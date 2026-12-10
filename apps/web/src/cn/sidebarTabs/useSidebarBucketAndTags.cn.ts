import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Schema } from "effect";
import { useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";

import { useServerAutoTagTitleRules } from "./autoTagRulesStore.cn";
import type { SidebarBucketTabsProps } from "./SidebarBucketTabs";
import {
  countActiveIsolatedWorkThreads,
  isIsolatedWorkSidebarThread,
  SIDEBAR_EXCLUDED_TAGS_KEY,
  type SidebarTab,
} from "./sidebarTabs.logic";
import type { ThreadTagsDialogProps } from "./ThreadTagsDialog";
import {
  collectSidebarTagCounts,
  isIsolatedWorkTag,
  isTagInList,
  resolveIsolatedWorkTag,
  threadHasAnyEffectiveTag,
  threadHasEffectiveTag,
  toggleTagInList,
} from "./threadTags.logic";

const ExcludedTagsSchema = Schema.Array(Schema.String);
const NO_EXCLUDED_TAGS: ReadonlyArray<string> = [];

export interface UseSidebarBucketAndTagsInput {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly listedThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projectDisplayNameByKey: ReadonlyMap<string, string>;
  readonly routeThreadRef: ScopedThreadRef | null;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly delegatedUnderParent: ReadonlySet<string>;
}

export function useSidebarBucketAndTags(input: UseSidebarBucketAndTagsInput) {
  const {
    threads,
    listedThreads,
    projectDisplayNameByKey,
    routeThreadRef,
    scopedProjectKeys,
    delegatedUnderParent,
  } = input;

  const [sidebarTab, setSidebarTab] = useState<SidebarTab>("all");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [excludedTags, setExcludedTags] = useLocalStorage(
    SIDEBAR_EXCLUDED_TAGS_KEY,
    NO_EXCLUDED_TAGS,
    ExcludedTagsSchema,
  );
  const [tagDialogThreadRef, setTagDialogThreadRef] = useState<ScopedThreadRef | null>(null);
  const serverAutoTagRules = useServerAutoTagTitleRules();
  const isolatedWorkTag = resolveIsolatedWorkTag(serverAutoTagRules);
  const activeSidebarTab: SidebarTab = isolatedWorkTag === null ? "all" : sidebarTab;

  const handleSidebarTabChange = (nextTab: SidebarTab) => {
    setSidebarTab(nextTab);
    setSelectedTag(null);
  };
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

  // The isolated-work tab is defined by its tag, so excluding that tag never empties it.
  const appliedExcludedTags =
    activeSidebarTab === "isolatedWork" && isolatedWorkTag !== null
      ? excludedTags.filter((tag) => !isIsolatedWorkTag(tag, isolatedWorkTag))
      : excludedTags;

  const projectTitleOf = (thread: EnvironmentThreadShell) =>
    projectDisplayNameByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null;

  const bucketListedThreads =
    activeSidebarTab === "isolatedWork"
      ? listedThreads.filter((t) =>
          isIsolatedWorkSidebarThread(t, projectTitleOf(t), serverAutoTagRules, isolatedWorkTag),
        )
      : listedThreads;

  const filteredThreads =
    selectedTag === null && appliedExcludedTags.length === 0
      ? bucketListedThreads
      : bucketListedThreads.filter(
          (t) =>
            (selectedTag === null ||
              threadHasEffectiveTag(t, selectedTag, projectTitleOf(t), serverAutoTagRules)) &&
            !threadHasAnyEffectiveTag(
              t,
              appliedExcludedTags,
              projectTitleOf(t),
              serverAutoTagRules,
            ),
        );

  const visibleAllThreads = filterVisibleThreadListThreads(listedThreads, {
    scopedProjectKeys,
    delegatedUnderParent,
  });
  const visibleBucketThreads =
    activeSidebarTab === "isolatedWork"
      ? visibleAllThreads.filter((t) =>
          isIsolatedWorkSidebarThread(t, projectTitleOf(t), serverAutoTagRules, isolatedWorkTag),
        )
      : visibleAllThreads;

  const activeRouteTagThread =
    routeThreadRef === null
      ? null
      : (threads.find(
          (candidate) =>
            candidate.environmentId === routeThreadRef.environmentId &&
            candidate.id === routeThreadRef.threadId &&
            candidate.archivedAt == null &&
            candidate.deletedAt == null,
        ) ?? null);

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

  const getBucketTabsProps = (snoozeNow: string): SidebarBucketTabsProps => ({
    tab: activeSidebarTab,
    onTabChange: handleSidebarTabChange,
    isolatedWorkTag,
    isolatedWorkCount: countActiveIsolatedWorkThreads(
      visibleAllThreads,
      projectTitleOf,
      snoozeNow,
      serverAutoTagRules,
      isolatedWorkTag,
    ),
    tagCounts: collectSidebarTagCounts(
      activeSidebarTab === "isolatedWork" ? visibleBucketThreads : visibleAllThreads,
      projectTitleOf,
      snoozeNow,
      activeSidebarTab === "all",
      serverAutoTagRules,
    ),
    selectedTag,
    onSelectTag: handleSelectSidebarTag,
    excludedTags,
    onToggleExcludedTag: handleToggleExcludedTag,
    onClearExcludedTags: handleClearExcludedTags,
    canTagActiveThread: activeRouteTagThread !== null,
    onOpenActiveThreadTags: handleOpenActiveThreadTags,
  });

  const tagDialogProps: ThreadTagsDialogProps<EnvironmentThreadShell> = {
    open: tagDialogThread !== null,
    onOpenChange: handleTagDialogOpenChange,
    thread: tagDialogThread,
    projectTitle: tagDialogThread ? projectTitleOf(tagDialogThread) : null,
    allThreads: listedThreads,
    projectTitleOf,
  };

  return {
    filteredThreads,
    openTagDialog: setTagDialogThreadRef,
    getBucketTabsProps,
    tagDialogProps,
  };
}
