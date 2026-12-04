/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { TagIcon } from "lucide-react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";

import { SIDEBAR_TABS, SIDEBAR_TAB_LABELS, type SidebarTab } from "./sidebarTabs.logic";
import type { SidebarTagCount } from "./threadTags.logic";

export interface SidebarBucketTabsProps {
  readonly tab: SidebarTab;
  readonly onTabChange: (tab: SidebarTab) => void;
  readonly etechCount: number;
  readonly tagCounts?: ReadonlyArray<SidebarTagCount>;
  readonly selectedTag?: string | null;
  readonly onSelectTag?: (tag: string | null) => void;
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
    canTagActiveThread = false,
    onOpenActiveThreadTags,
  } = props;

  const hasSelectedInCounts =
    selectedTag !== null &&
    tagCounts.some((item) => item.tag.toLowerCase() === selectedTag.toLowerCase());
  const visibleTagCounts: ReadonlyArray<SidebarTagCount> =
    selectedTag !== null && !hasSelectedInCounts
      ? [{ tag: selectedTag, activeCount: 0, totalCount: 0 }, ...tagCounts]
      : tagCounts;
  const showTagStrip = visibleTagCounts.length > 0;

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
                onClick={() => onTabChange(id)}
                className={cn(
                  "flex h-6 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded-md px-2 text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70",
                  selected
                    ? "bg-sidebar-row-active text-sidebar-foreground shadow-2xs"
                    : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                )}
              >
                <span>{SIDEBAR_TAB_LABELS[id]}</span>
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
            return (
              <button
                key={item.tag.toLowerCase()}
                type="button"
                aria-pressed={isSelected}
                onClick={() =>
                  onSelectTag?.(tab === "gtd" ? item.tag : isSelected ? null : item.tag)
                }
                className={cn(
                  "inline-flex h-5 max-w-full cursor-pointer items-center gap-1 rounded-full border px-1.5 text-2xs leading-none transition-colors outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70",
                  isSelected
                    ? "border-primary/40 bg-primary/12 font-medium text-primary"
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
    </div>
  );
}
