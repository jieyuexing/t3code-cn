/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { TagIcon } from "lucide-react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";

import { majorTagTone } from "./majorTagTone.cn";
import {
  isTagInList,
  majorTagRank,
  withPinnedSidebarTags,
  type SidebarTagCount,
} from "./threadTags.logic";

const EXCLUDE_HINT = "Alt+点击或右键排除";
const EXCLUDED_HINT = "已排除，Alt+点击或右键取消";

const STATUS_TEXT = {
  approval: "需要处理",
  input: "需要处理",
  failed: "失败",
  done: "已完成未看",
  working: "正在处理",
} as const;

export interface SidebarBucketTabsProps {
  readonly tagCounts?: ReadonlyArray<SidebarTagCount>;
  readonly majorTags?: ReadonlyArray<string>;
  readonly selectedTag?: string | null;
  readonly onSelectTag?: (tag: string | null) => void;
  readonly excludedTags?: ReadonlyArray<string>;
  readonly onToggleExcludedTag?: (tag: string) => void;
  readonly onClearExcludedTags?: () => void;
  readonly canTagActiveThread?: boolean;
  readonly onOpenActiveThreadTags?: () => void;
  /** 「侧边栏线程行」面板里关掉了标签过滤条。 */
  readonly hidden?: boolean;
}

export function SidebarBucketTabs(props: SidebarBucketTabsProps) {
  const {
    tagCounts = [],
    majorTags = [],
    selectedTag = null,
    onSelectTag,
    excludedTags = [],
    onToggleExcludedTag,
    onClearExcludedTags,
    canTagActiveThread = false,
    onOpenActiveThreadTags,
  } = props;
  if (props.hidden) return null;

  const visibleTagCounts = withPinnedSidebarTags(
    tagCounts,
    selectedTag === null ? excludedTags : [selectedTag, ...excludedTags],
  );
  const showTagStrip = visibleTagCounts.length > 0;

  if (!showTagStrip && !canTagActiveThread && excludedTags.length === 0) {
    return null;
  }

  return (
    <div className="mt-1.5 w-full">
      <div className="flex w-full items-start gap-1">
        {showTagStrip ? (
          <div
            data-sidebar-tag-filters
            className="flex min-w-0 flex-1 flex-wrap items-center gap-1 pt-0.5"
          >
            {visibleTagCounts.map((item) => {
              const isSelected =
                selectedTag !== null && item.tag.toLowerCase() === selectedTag.toLowerCase();
              const isExcluded = isTagInList(excludedTags, item.tag);
              const tone = majorTagTone(majorTagRank(item.tag, majorTags));
              const status = isSelected ? undefined : item.status;
              const statusLabel = status && `有 ${status.count} 个会话${STATUS_TEXT[status.kind]}`;
              const excludeHint = isExcluded ? EXCLUDED_HINT : EXCLUDE_HINT;
              return (
                <SharedTooltipTrigger
                  key={item.tag.toLowerCase()}
                  label={
                    statusLabel ? (
                      <>
                        <div>{statusLabel}</div>
                        <div>{excludeHint}</div>
                      </>
                    ) : (
                      excludeHint
                    )
                  }
                  render={
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      aria-description={statusLabel}
                      data-excluded={isExcluded ? "true" : undefined}
                      onClick={(event) =>
                        event.altKey
                          ? onToggleExcludedTag?.(item.tag)
                          : onSelectTag?.(isSelected ? null : item.tag)
                      }
                      onContextMenu={(event) => {
                        event.preventDefault();
                        onToggleExcludedTag?.(item.tag);
                      }}
                      className={cn(
                        "inline-flex h-5 max-w-full cursor-pointer items-center gap-1 rounded-full border px-1.5 text-2xs leading-none transition-[color,background-color,border-color,opacity] outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70",
                        selectedTag !== null && !isSelected && "opacity-45 hover:opacity-100",
                        isSelected
                          ? (tone?.chipSelected ??
                              "border-foreground bg-foreground font-medium text-background")
                          : isExcluded
                            ? "border-destructive/30 bg-transparent text-destructive/70 line-through hover:bg-sidebar-row-hover"
                            : (tone?.chip ??
                              "border-sidebar-border/70 bg-transparent text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"),
                      )}
                    />
                  }
                >
                  <span className="truncate">#{item.tag}</span>
                  {item.activeCount > 0 ? (
                    <span className="tabular-nums opacity-75">{item.activeCount}</span>
                  ) : null}
                  {status ? (
                    <span
                      aria-hidden
                      data-testid="sidebar-tag-status"
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        status.dotClass,
                        status.pulse && "motion-safe:animate-status-pulse",
                      )}
                    />
                  ) : null}
                </SharedTooltipTrigger>
              );
            })}
          </div>
        ) : (
          <div className="min-w-0 flex-1" />
        )}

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
