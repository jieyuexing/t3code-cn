/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { ArrowDownIcon, ArrowUpIcon, PinIcon, PinOffIcon, TagIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";

import { majorTagTone } from "./majorTagTone.cn";
import { sidebarTagViewKey, type SidebarTabItem, type SidebarViewKey } from "./sidebarTabs.logic";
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
  readonly allTagCounts: ReadonlyArray<SidebarTagCount>;
  readonly tabs: ReadonlyArray<SidebarTabItem>;
  readonly activeView: SidebarViewKey;
  readonly onSwitchView: (view: SidebarViewKey) => void;
  readonly onPinTag: (tag: string) => void;
  readonly onUnpinTag: (tag: string) => void;
  readonly onMoveTag: (tag: string, direction: -1 | 1) => void;
  readonly outsideViewTitle: string | null;
  readonly showSearchScope: boolean;
  /** 「侧边栏线程行」面板里关掉了标签过滤条。 */
  readonly hidden?: boolean;
}

function statusDescription(status: NonNullable<SidebarTagCount["status"]>) {
  return `有 ${status.count} 个会话${STATUS_TEXT[status.kind]}`;
}

function TagStatusDot({ status }: { readonly status: NonNullable<SidebarTagCount["status"]> }) {
  return (
    <span
      aria-hidden
      data-testid="sidebar-tag-status"
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        status.dotClass,
        status.pulse && "motion-safe:animate-status-pulse",
      )}
    />
  );
}

function TagViewManager({
  allTagCounts,
  tabs,
  onPinTag,
  onUnpinTag,
  onMoveTag,
}: Pick<
  SidebarBucketTabsProps,
  "allTagCounts" | "tabs" | "onPinTag" | "onUnpinTag" | "onMoveTag"
>) {
  const tabIds = new Set(tabs.map(({ id }) => id));
  const unpinned = allTagCounts.filter(({ tag }) => !tabIds.has(sidebarTagViewKey(tag)));
  const pinned = tabs.slice(1);

  return (
    <Popover>
      <SharedTooltipTrigger
        label="固定、取消或排序标签页"
        render={
          <PopoverTrigger
            aria-label="管理标签页"
            render={<Button variant="ghost-muted" size="icon-xs" />}
          />
        }
      >
        <PinIcon aria-hidden />
      </SharedTooltipTrigger>
      <PopoverPopup align="end" padding="compact" width="sm">
        <PopoverTitle className="mx-1 my-1.5">管理标签页</PopoverTitle>
        {pinned.length > 0 ? (
          <ul className="space-y-0.5">
            {pinned.map(({ id, label }, index) => (
              <li key={id} className="flex items-center gap-0.5">
                <span className="min-w-0 flex-1 truncate px-1.5 text-xs">#{label}</span>
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={`上移 #${label}`}
                  disabled={index === 0}
                  onClick={() => onMoveTag(label, -1)}
                >
                  <ArrowUpIcon aria-hidden />
                </Button>
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={`下移 #${label}`}
                  disabled={index === pinned.length - 1}
                  onClick={() => onMoveTag(label, 1)}
                >
                  <ArrowDownIcon aria-hidden />
                </Button>
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={`取消固定 #${label}`}
                  onClick={() => onUnpinTag(label)}
                >
                  <PinOffIcon aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        {unpinned.length > 0 ? (
          <ul
            aria-label="可固定的标签"
            className={cn("space-y-0.5", pinned.length > 0 && "mt-2 border-t border-border pt-2")}
          >
            {unpinned.map(({ tag }) => (
              <li key={sidebarTagViewKey(tag)}>
                <button
                  type="button"
                  onClick={() => onPinTag(tag)}
                  className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70"
                >
                  <PinIcon aria-hidden className="size-3 shrink-0" />
                  <span className="truncate">固定 #{tag}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}

function PinnedTagViews({
  tabs,
  activeView,
  allTagCounts,
  excludedTags,
  onToggleExcludedTag,
  onSwitchView,
}: SidebarBucketTabsProps) {
  const countsByTag = new Map(allTagCounts.map((item) => [sidebarTagViewKey(item.tag), item]));
  return (
    <div role="group" aria-label="标签页" data-sidebar-tag-views className="contents">
      {tabs.map(({ id, label }) => {
        const current = activeView === id;
        const canExclude = activeView === "all" && id !== "all";
        const excluded = canExclude && isTagInList(excludedTags ?? [], label);
        const count = id === "all" ? undefined : countsByTag.get(id);
        const status = current ? undefined : count?.status;
        const hint = canExclude ? (excluded ? EXCLUDED_HINT : EXCLUDE_HINT) : undefined;
        const description = status ? statusDescription(status) : undefined;
        return (
          <SharedTooltipTrigger
            key={id}
            label={[description, hint].filter(Boolean).join(" · ") || label}
            render={
              <button
                type="button"
                aria-current={current ? "page" : undefined}
                aria-description={description}
                data-excluded={excluded ? "true" : undefined}
                onClick={(event) => {
                  if (event.altKey && canExclude) onToggleExcludedTag?.(label);
                  else onSwitchView(id);
                }}
                onContextMenu={
                  canExclude
                    ? (event) => {
                        event.preventDefault();
                        onToggleExcludedTag?.(label);
                      }
                    : undefined
                }
                className={cn(
                  "inline-flex h-5 max-w-full cursor-pointer items-center gap-1 rounded-md px-1.5 text-2xs leading-none outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70",
                  current
                    ? "bg-sidebar-row-hover font-medium text-sidebar-foreground"
                    : excluded
                      ? "text-destructive/70 line-through hover:bg-sidebar-row-hover"
                      : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                )}
              />
            }
          >
            <span className="truncate">{id === "all" ? label : `#${label}`}</span>
            {count && count.activeCount > 0 ? (
              <span className="tabular-nums opacity-75">{count.activeCount}</span>
            ) : null}
            {status ? <TagStatusDot status={status} /> : null}
          </SharedTooltipTrigger>
        );
      })}
    </div>
  );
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
  ).filter(({ tag }) => !props.tabs.some(({ id }) => id === sidebarTagViewKey(tag)));
  const showTagStrip = visibleTagCounts.length > 0;

  const showViews = props.tabs.length > 1;
  const showViewManager = props.allTagCounts.length > 0 || showViews;
  if (!showTagStrip && !canTagActiveThread && !showViewManager) {
    return null;
  }

  return (
    <div className="mt-1.5 w-full">
      <div className="flex w-full items-start gap-1">
        {showTagStrip || showViews ? (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 pt-0.5">
            {showViews ? <PinnedTagViews {...props} /> : null}
            {showViews && showTagStrip ? (
              <span aria-hidden className="mx-0.5 h-3 w-px bg-sidebar-border" />
            ) : null}
            <div data-sidebar-tag-filters className="contents">
              {visibleTagCounts.map((item) => {
                const isSelected =
                  selectedTag !== null && item.tag.toLowerCase() === selectedTag.toLowerCase();
                const isExcluded = isTagInList(excludedTags, item.tag);
                const tone = majorTagTone(majorTagRank(item.tag, majorTags));
                const status = isSelected ? undefined : item.status;
                const statusLabel = status && statusDescription(status);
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
                    {status ? <TagStatusDot status={status} /> : null}
                  </SharedTooltipTrigger>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="min-w-0 flex-1" />
        )}

        {showViewManager ? <TagViewManager {...props} /> : null}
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

      {props.outsideViewTitle !== null ? (
        <div className="mt-1.5 rounded-md border border-sidebar-border/70 px-2 py-1.5 text-2xs text-sidebar-muted-foreground">
          <div className="line-clamp-2 font-medium text-sidebar-foreground">
            {props.outsideViewTitle}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5">
            <span>不属于当前标签页</span>
            {canTagActiveThread ? (
              <Button size="micro" variant="ghost-muted" onClick={onOpenActiveThreadTags}>
                添加标签
              </Button>
            ) : null}
            <Button size="micro" variant="ghost-muted" onClick={() => props.onSwitchView("all")}>
              回全部
            </Button>
          </div>
        </div>
      ) : null}
      {props.showSearchScope ? (
        <p className="mt-1 px-0.5 text-2xs text-sidebar-muted-foreground">
          当前标签页内搜索，可能遗漏较早的会话。
        </p>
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
