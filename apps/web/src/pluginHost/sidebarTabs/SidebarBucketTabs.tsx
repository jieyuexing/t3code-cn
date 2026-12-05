/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { TagIcon } from "lucide-react";
import type { MouseEvent } from "react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";

import { SIDEBAR_TABS, SIDEBAR_TAB_LABELS, type SidebarTab } from "./sidebarTabs.logic";
import {
  isEtechTag,
  isTagInList,
  withPinnedSidebarTags,
  type SidebarTagCount,
} from "./threadTags.logic";

const EXCLUDE_HINT = "Alt+点击或右键排除";
const EXCLUDED_HINT = "已排除，Alt+点击或右键取消";

export interface SidebarBucketTabsProps {
  readonly tab: SidebarTab;
  readonly onTabChange: (tab: SidebarTab) => void;
  readonly etechCount: number;
  readonly tagCounts?: ReadonlyArray<SidebarTagCount>;
  readonly selectedTag?: string | null;
  readonly onSelectTag?: (tag: string | null) => void;
  readonly excludedTags?: ReadonlyArray<string>;
  readonly onToggleExcludedTag?: (tag: string) => void;
  readonly onClearExcludedTags?: () => void;
  readonly canTagActiveThread?: boolean;
  readonly onOpenActiveThreadTags?: () => void;
}

export function SidebarBucketTabs(props: SidebarBucketTabsProps) {
  const {
    tab,
    onTabChange,
    etechCount,
    tagCounts = [],
    selectedTag = null,
    onSelectTag,
    excludedTags = [],
    onToggleExcludedTag,
    onClearExcludedTags,
    canTagActiveThread = false,
    onOpenActiveThreadTags,
  } = props;

  const visibleTagCounts = withPinnedSidebarTags(
    tagCounts,
    selectedTag === null ? excludedTags : [selectedTag, ...excludedTags],
  );
  const showTagStrip = visibleTagCounts.length > 0;
  const etechExcluded = excludedTags.some(isEtechTag);
  // Alt+click and right-click toggle exclusion; plain clicks keep their include behavior.
  const excludeGesture = (tag: string) => ({
    onContextMenu: (event: MouseEvent) => {
      event.preventDefault();
      onToggleExcludedTag?.(tag);
    },
    title: isTagInList(excludedTags, tag) ? EXCLUDED_HINT : EXCLUDE_HINT,
  });

  return (
    <div className="mt-1.5 w-full">
      <div className="flex h-7 w-full items-center gap-1">
        <div
          role="tablist"
          aria-label="侧栏分桶"
          className="flex h-7 min-w-0 flex-1 items-center gap-1"
        >
          {SIDEBAR_TABS.map((id) => {
            const selected = tab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={selected}
                data-excluded={id === "etech" && etechExcluded ? "true" : undefined}
                onClick={(event) =>
                  id === "etech" && event.altKey ? onToggleExcludedTag?.("ETECH") : onTabChange(id)
                }
                {...(id === "etech" ? excludeGesture("ETECH") : {})}
                className={cn(
                  "flex h-6 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded-md px-2 text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70",
                  selected
                    ? "bg-sidebar-row-active text-sidebar-foreground shadow-2xs"
                    : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                )}
              >
                <span className={cn(id === "etech" && etechExcluded && "line-through")}>
                  {SIDEBAR_TAB_LABELS[id]}
                </span>
                {id === "etech" && etechCount > 0 ? (
                  <span
                    data-sidebar-etech-count
                    className="rounded-full bg-sidebar-row-hover px-1 text-2xs leading-4 text-sidebar-muted-foreground tabular-nums"
                  >
                    {etechCount}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
        <SharedTooltipTrigger
          label={canTagActiveThread ? "给当前会话打标签" : "请先选中一个未归档会话"}
          render={
            <button
              type="button"
              aria-label="给当前会话打标签"
              disabled={!canTagActiveThread}
              onClick={() => onOpenActiveThreadTags?.()}
              className={cn(
                "flex size-6 shrink-0 items-center justify-center rounded-md transition-colors outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70",
                canTagActiveThread
                  ? "cursor-pointer text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  : "cursor-not-allowed text-sidebar-muted-foreground/40",
              )}
            />
          }
        >
          <TagIcon aria-hidden className="size-3.5" />
        </SharedTooltipTrigger>
      </div>

      {showTagStrip ? (
        <div data-sidebar-tag-filters className="mt-1 flex flex-wrap items-center gap-1">
          {visibleTagCounts.map((item) => {
            const isSelected =
              selectedTag !== null && item.tag.toLowerCase() === selectedTag.toLowerCase();
            const isExcluded = isTagInList(excludedTags, item.tag);
            return (
              <button
                key={item.tag.toLowerCase()}
                type="button"
                aria-pressed={isSelected}
                data-excluded={isExcluded ? "true" : undefined}
                onClick={(event) =>
                  event.altKey
                    ? onToggleExcludedTag?.(item.tag)
                    : onSelectTag?.(tab === "gtd" ? item.tag : isSelected ? null : item.tag)
                }
                {...excludeGesture(item.tag)}
                className={cn(
                  "inline-flex h-5 max-w-full cursor-pointer items-center gap-1 rounded-full border px-1.5 text-2xs leading-none transition-colors outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70",
                  isSelected
                    ? "border-primary/40 bg-primary/12 font-medium text-primary"
                    : isExcluded
                      ? "border-destructive/30 bg-transparent text-destructive/70 line-through hover:bg-sidebar-row-hover"
                      : "border-sidebar-border/70 bg-transparent text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                )}
              >
                <span className="truncate">#{item.tag}</span>
                {item.activeCount > 0 ? (
                  <span className="tabular-nums opacity-75">{item.activeCount}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}

      {excludedTags.length > 0 ? (
        <div
          data-sidebar-excluded-summary
          className="mt-1 flex items-center gap-1 text-2xs text-sidebar-muted-foreground"
        >
          <span>已排除 {excludedTags.length} 个标签</span>
          <span aria-hidden>·</span>
          <button
            type="button"
            onClick={() => onClearExcludedTags?.()}
            className="cursor-pointer rounded-sm underline-offset-2 outline-none hover:text-sidebar-foreground hover:underline focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70"
          >
            清除
          </button>
        </div>
      ) : null}
    </div>
  );
}
