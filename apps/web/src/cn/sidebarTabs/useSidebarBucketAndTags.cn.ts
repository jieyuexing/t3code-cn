import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Schema } from "effect";
import { useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useSidebarListOption } from "~/components/sidebar/sidebarListOptions.cn";
import { useUiStateStore } from "~/uiStateStore";

import { useServerAutoTagTitleRules } from "./autoTagRulesStore.cn";
import type { SidebarBucketTabsProps } from "./SidebarBucketTabs";
import { resolveSidebarTagThreadStatus } from "./sidebarTagStatus.logic";
import { SIDEBAR_EXCLUDED_TAGS_KEY } from "./sidebarTabs.logic";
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

  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [excludedTags, setExcludedTags] = useLocalStorage(
    SIDEBAR_EXCLUDED_TAGS_KEY,
    NO_EXCLUDED_TAGS,
    ExcludedTagsSchema,
  );
  const [tagDialogThreadRef, setTagDialogThreadRef] = useState<ScopedThreadRef | null>(null);
  const serverAutoTagRules = useServerAutoTagTitleRules();
  const localVisits = useUiStateStore((state) => state.threadLastVisitedAtById);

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

  // 面板里关掉过滤条时不按标签过滤，免得看不见的排除项悄悄藏起会话。
  const filterBarShown = useSidebarListOption("tagFilterBar");
  const filteredThreads =
    !filterBarShown || (selectedTag === null && excludedTags.length === 0)
      ? listedThreads
      : listedThreads.filter(
          (t) =>
            (selectedTag === null ||
              threadHasEffectiveTag(t, selectedTag, projectTitleOf(t), serverAutoTagRules)) &&
            !threadHasAnyEffectiveTag(t, excludedTags, projectTitleOf(t), serverAutoTagRules),
        );

  const visibleAllThreads = filterVisibleThreadListThreads(listedThreads, {
    scopedProjectKeys,
    delegatedUnderParent,
  });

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
    tagCounts: filterBarShown
      ? collectSidebarTagCounts(
          visibleAllThreads,
          projectTitleOf,
          snoozeNow,
          true,
          serverAutoTagRules,
          (thread) =>
            resolveSidebarTagThreadStatus(
              thread,
              localVisits[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
            ),
        )
      : [],
    majorTags: resolveMajorTags(serverAutoTagRules),
    selectedTag,
    onSelectTag: handleSelectSidebarTag,
    excludedTags,
    onToggleExcludedTag: handleToggleExcludedTag,
    onClearExcludedTags: handleClearExcludedTags,
    canTagActiveThread: activeRouteTagThread !== null,
    onOpenActiveThreadTags: handleOpenActiveThreadTags,
    hidden: !filterBarShown,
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
