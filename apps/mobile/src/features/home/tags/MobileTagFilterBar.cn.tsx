import { part, plural, useGT } from "gt-react-native";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { cn } from "../../../lib/cn";
import {
  fetchMobileServerAutoTagRules,
  loadMobileExcludedTags,
  saveMobileExcludedTags,
} from "./autoTagRules.cn";
import {
  collectMobileTagCounts,
  filterMobileThreadsByTags,
  isSameTag,
  isTagInList,
  majorTagRank,
  resolveMajorTags,
  toggleTagInList,
  withPinnedMobileTags,
  type MobileTagCount,
  type ServerAutoTagTitleRule,
} from "./threadTags.cn";

import { mobileMajorTagTone } from "./majorTagTone.cn";
import { MobileThreadTagsSheet } from "./MobileThreadTagsSheet.cn";

const EMPTY_RULES: ReadonlyArray<ServerAutoTagTitleRule> = [];
const EMPTY_TAGS: ReadonlyArray<string> = [];

export interface MobileThreadTagFilterState {
  readonly allThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projectTitleByKey: ReadonlyMap<string, string>;
  readonly serverRules: ReadonlyArray<ServerAutoTagTitleRule>;
  readonly filteredThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly tagCounts: ReadonlyArray<MobileTagCount>;
  readonly selectedTag: string | null;
  readonly excludedTags: ReadonlyArray<string>;
  readonly hasActiveFilter: boolean;
  readonly selectTag: (tag: string | null) => void;
  readonly toggleExcludedTag: (tag: string) => void;
  readonly clearFilters: () => void;
}

export function useMobileThreadTagFilter(
  source: {
    readonly threads: ReadonlyArray<EnvironmentThreadShell>;
    readonly environments: ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly connectionState: string;
    }>;
    readonly selectedEnvironmentId: EnvironmentId | null;
  },
  projectTitleByKey: ReadonlyMap<string, string>,
  now: string,
): MobileThreadTagFilterState {
  const { threads, environments, selectedEnvironmentId } = source;
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [excludedTags, setExcludedTags] = useState<ReadonlyArray<string>>(EMPTY_TAGS);
  const [serverRules, setServerRules] =
    useState<ReadonlyArray<ServerAutoTagTitleRule>>(EMPTY_RULES);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted excluded tags from SecureStore once on mount
  useEffect(() => {
    let active = true;
    void loadMobileExcludedTags().then((saved) => {
      if (active && saved.length > 0) setExcludedTags(saved);
    });
    return () => {
      active = false;
    };
  }, []);

  const connectedEnvIdsKey = environments
    .filter((env) => env.connectionState === "connected")
    .map((env) => env.environmentId)
    .join(",");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches read-only auto-tag title rules from connected servers
  useEffect(() => {
    const ids = connectedEnvIdsKey.split(",").filter((id): id is EnvironmentId => id.length > 0);
    if (ids.length === 0) return;
    let cancelled = false;
    void Promise.all(ids.map((id) => fetchMobileServerAutoTagRules(id))).then((results) => {
      if (cancelled) return;
      const merged: ServerAutoTagTitleRule[] = [];
      const seen = new Set<string>();
      for (const list of results) {
        if (!list) continue;
        for (const rule of list) {
          const key = rule.tag.trim().toLowerCase();
          if (key.length === 0 || seen.has(key)) continue;
          seen.add(key);
          merged.push(rule);
        }
      }
      if (merged.length > 0) setServerRules(merged);
    });
    return () => {
      cancelled = true;
    };
  }, [connectedEnvIdsKey]);

  const scopedThreads =
    selectedEnvironmentId === null
      ? threads
      : threads.filter((thread) => thread.environmentId === selectedEnvironmentId);

  const projectTitleOf = (thread: EnvironmentThreadShell) =>
    projectTitleByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null;

  const updateExcluded = (next: ReadonlyArray<string>) => {
    setExcludedTags(next);
    void saveMobileExcludedTags(next);
  };

  const selectTag = (nextTag: string | null) => {
    if (nextTag !== null && isTagInList(excludedTags, nextTag)) {
      updateExcluded(toggleTagInList(excludedTags, nextTag));
    }
    setSelectedTag(nextTag);
  };

  const toggleExcludedTag = (tag: string) => {
    if (selectedTag !== null && isSameTag(selectedTag, tag)) {
      setSelectedTag(null);
    }
    updateExcluded(toggleTagInList(excludedTags, tag));
  };

  const clearFilters = () => {
    setSelectedTag(null);
    if (excludedTags.length > 0) updateExcluded(EMPTY_TAGS);
  };

  const rawCounts = collectMobileTagCounts(scopedThreads, projectTitleOf, now, serverRules);
  const pinnedTags = selectedTag === null ? excludedTags : [selectedTag, ...excludedTags];
  const tagCounts = withPinnedMobileTags(rawCounts, pinnedTags);
  const filteredThreads = filterMobileThreadsByTags(
    threads,
    projectTitleOf,
    selectedTag,
    excludedTags,
    serverRules,
  );

  return {
    allThreads: threads,
    projectTitleByKey,
    serverRules,
    filteredThreads,
    tagCounts,
    selectedTag,
    excludedTags,
    hasActiveFilter: selectedTag !== null || excludedTags.length > 0,
    selectTag,
    toggleExcludedTag,
    clearFilters,
  };
}

export function MobileTagFilterBar(props: { readonly filter: MobileThreadTagFilterState }) {
  const gt = useGT();
  const { filter } = props;
  const showStrip = filter.tagCounts.length > 0 || filter.hasActiveFilter;
  const majorTags = resolveMajorTags(filter.serverRules);

  return (
    <>
      {showStrip ? (
        <View className="pb-2 pt-1">
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ paddingHorizontal: 16, gap: 6, alignItems: "center" }}
          >
            {filter.hasActiveFilter ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Clear tag filter`}
                onPress={() => filter.clearFilters()}
                className="h-7 flex-row items-center rounded-full border border-secondary-border bg-secondary px-2.5 active:opacity-75"
              >
                <Text className="text-xs font-medium text-secondary-foreground">
                  {filter.excludedTags.length > 0
                    ? gt`${plural(
                        { count: filter.excludedTags.length },
                        {
                          other: part`Reset (${{ count: filter.excludedTags.length }} excluded)`,
                        },
                      )}`
                    : gt`All`}
                </Text>
              </Pressable>
            ) : null}
            {filter.tagCounts.map((item) => {
              const isSelected =
                filter.selectedTag !== null && isSameTag(filter.selectedTag, item.tag);
              const isExcluded = isTagInList(filter.excludedTags, item.tag);
              const tone = mobileMajorTagTone(majorTagRank(item.tag, majorTags));
              return (
                <Pressable
                  key={item.tag.toLowerCase()}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected }}
                  accessibilityHint={gt`Tap to filter by this tag, or press and hold to exclude it`}
                  onPress={() => filter.selectTag(isSelected ? null : item.tag)}
                  onLongPress={() => {
                    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                    filter.toggleExcludedTag(item.tag);
                  }}
                  className={cn(
                    "h-7 flex-row items-center gap-1 rounded-full border px-2.5 active:opacity-75",
                    isSelected
                      ? "border-primary bg-primary"
                      : isExcluded
                        ? "border-danger-border bg-danger"
                        : (tone?.chip ?? "border-border bg-grouped-card"),
                  )}
                >
                  <Text
                    numberOfLines={1}
                    className={cn(
                      "text-xs",
                      isSelected
                        ? "font-semibold text-primary-foreground"
                        : isExcluded
                          ? "text-danger-foreground line-through"
                          : (tone?.label ?? "text-foreground-muted"),
                    )}
                  >
                    #{item.tag}
                  </Text>
                  {item.activeCount > 0 ? (
                    <Text
                      className={cn(
                        "text-xs tabular-nums",
                        isSelected
                          ? "text-primary-foreground/80"
                          : isExcluded
                            ? "text-danger-foreground/80"
                            : (tone?.label ?? "text-foreground-tertiary"),
                      )}
                    >
                      {item.activeCount}
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      ) : null}
      <MobileThreadTagsSheet
        allThreads={filter.allThreads}
        projectTitleByKey={filter.projectTitleByKey}
        serverRules={filter.serverRules}
      />
    </>
  );
}
