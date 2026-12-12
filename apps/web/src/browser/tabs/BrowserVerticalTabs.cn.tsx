/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import type { ScopedThreadRef } from "@t3tools/contracts";
import { PanelLeftCloseIcon, PanelLeftOpenIcon, PlusIcon, XIcon } from "lucide-react";
import { useEffect, type ReactNode } from "react";

import { getBrowserDefaults } from "~/browser/browserDefaults";
import { openBrowserTab } from "~/browser/browserTab";
import { BookmarkSiteIcon } from "~/browser/bookmarks/BookmarkSiteIcon.cn";
import { useBrowserBookmarksStore } from "~/browser/bookmarks/bookmarksStore.cn";
import type { BrowserBookmark } from "~/browser/bookmarks/bookmarkLogic.cn";
import { BrowserTabProfileBadge } from "~/browser/profiles/BrowserTabProfileBadge.cn";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import type { ThreadPreviewState } from "~/previewStateStore";
import type { RightPanelSurface } from "~/rightPanelStore";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  findBookmarkSurface,
  isBrowserVerticalTabsAvailable,
  type BrowserVerticalTabsInput,
} from "./browserVerticalTabs.logic.cn";
import {
  setBrowserVerticalTabsCollapsed,
  useBrowserVerticalTabsCollapsed,
} from "./browserVerticalTabsStore.cn";

export interface BrowserVerticalTabsState {
  /** The panel is in browser mode, so the bar is on offer (expanded or collapsed). */
  readonly available: boolean;
  /** The bar is showing in place of the upstream tab strip. */
  readonly expanded: boolean;
}

export function useBrowserVerticalTabs(input: BrowserVerticalTabsInput): BrowserVerticalTabsState {
  const collapsed = useBrowserVerticalTabsCollapsed();
  const available = isBrowserVerticalTabsAvailable(input);
  return { available, expanded: available && !collapsed };
}

export interface BrowserVerticalTab {
  readonly title: string;
  readonly icon: ReactNode;
  readonly profileId: string | undefined;
}

/** Brings the bar back from the upstream strip once it was collapsed. */
export function BrowserVerticalTabsExpandButton(props: {
  readonly state: BrowserVerticalTabsState;
}) {
  if (!props.state.available || props.state.expanded) return null;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant="ghost-muted"
          size="icon-xs"
          type="button"
          className="shrink-0 [-webkit-app-region:no-drag]"
          aria-label="展开竖排标签栏"
          data-browser-vertical-tabs-expand
          onClick={() => setBrowserVerticalTabsCollapsed(false)}
        />
      }
      label="展开竖排标签栏"
      side="bottom"
    >
      <PanelLeftOpenIcon />
    </SharedTooltipTrigger>
  );
}

/**
 * The panel body with the vertical bar beside it. The bar takes its own space next to the page
 * instead of floating over it, because the desktop paints the native webview above HTML.
 */
export function BrowserVerticalTabsFrame(props: {
  readonly state: BrowserVerticalTabsState;
  readonly threadRef: ScopedThreadRef | null | undefined;
  readonly surfaces: readonly RightPanelSurface[];
  readonly activeSurfaceId: string | null;
  readonly previewSessions: ThreadPreviewState["sessions"];
  readonly desktopByTabId: ThreadPreviewState["desktopByTabId"];
  readonly browserAvailable: boolean;
  readonly describeTab: (surface: RightPanelSurface) => BrowserVerticalTab;
  readonly onActivate: (surface: RightPanelSurface) => void;
  readonly onCloseSurface: (surface: RightPanelSurface) => void;
  readonly onAddBrowser: () => void;
  readonly children: ReactNode;
}) {
  const { state, threadRef, children, ...bar } = props;
  return (
    <div className="flex min-h-0 flex-1">
      {state.expanded && threadRef ? <VerticalTabsBar threadRef={threadRef} {...bar} /> : null}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
    </div>
  );
}

function VerticalTabsBar(props: {
  readonly threadRef: ScopedThreadRef;
  readonly surfaces: readonly RightPanelSurface[];
  readonly activeSurfaceId: string | null;
  readonly previewSessions: ThreadPreviewState["sessions"];
  readonly desktopByTabId: ThreadPreviewState["desktopByTabId"];
  readonly browserAvailable: boolean;
  readonly describeTab: (surface: RightPanelSurface) => BrowserVerticalTab;
  readonly onActivate: (surface: RightPanelSurface) => void;
  readonly onCloseSurface: (surface: RightPanelSurface) => void;
  readonly onAddBrowser: () => void;
}) {
  const { threadRef } = props;
  const bookmarks = useBrowserBookmarksStore((store) => store.items);
  const ensureLoaded = useBrowserBookmarksStore((store) => store.ensureLoaded);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const pinned = bookmarks.filter((bookmark) => bookmark.pinToSidebar === true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the shared bookmarks that fill the pinned row
  useEffect(() => {
    void ensureLoaded(threadRef.environmentId);
  }, [ensureLoaded, threadRef.environmentId]);

  const openBookmark = (bookmark: BrowserBookmark) => {
    const defaultProfileId = getBrowserDefaults().profileId;
    const surface = findBookmarkSurface(
      { ...props, sessions: props.previewSessions },
      bookmark,
      defaultProfileId,
    );
    if (surface !== null) {
      props.onActivate(surface);
      return;
    }
    void openBrowserTab({
      threadRef,
      url: bookmark.url,
      ...(bookmark.profileId === undefined ? {} : { profileId: bookmark.profileId }),
      background: false,
      openPreview,
    }).catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: "无法打开网页",
        ...(error instanceof Error ? { description: error.message } : {}),
      }),
    );
  };

  return (
    <nav
      aria-label="竖排标签栏"
      className="flex w-52 shrink-0 flex-col gap-1 border-r bg-card/40 p-2"
      data-browser-vertical-tabs
    >
      <div className="flex items-center gap-1">
        <button
          type="button"
          disabled={!props.browserAvailable}
          className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm text-muted-foreground hover:bg-accent/60 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
          data-browser-vertical-new-tab
          onClick={props.onAddBrowser}
        >
          <PlusIcon className="size-3.5 shrink-0" />
          <span className="truncate">新建网页标签</span>
        </button>
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              type="button"
              aria-label="收起竖排标签栏"
              data-browser-vertical-tabs-collapse
              onClick={() => setBrowserVerticalTabsCollapsed(true)}
            />
          }
          label="收起竖排标签栏"
        >
          <PanelLeftCloseIcon />
        </SharedTooltipTrigger>
      </div>
      {pinned.length === 0 ? null : (
        <div className="flex flex-wrap gap-1 border-b pb-2" data-browser-vertical-pinned>
          {pinned.map((bookmark) => (
            <SharedTooltipTrigger
              key={bookmark.id}
              render={
                <button
                  type="button"
                  className="flex size-8 cursor-pointer items-center justify-center rounded-md bg-accent/40 hover:bg-accent"
                  aria-label={bookmark.title}
                  data-browser-vertical-bookmark={bookmark.id}
                  onClick={() => openBookmark(bookmark)}
                />
              }
              label={bookmark.title}
            >
              <BookmarkSiteIcon bookmark={bookmark} />
            </SharedTooltipTrigger>
          ))}
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto" role="list">
        {props.surfaces.map((surface) => {
          const tab = props.describeTab(surface);
          const active = surface.id === props.activeSurfaceId;
          return (
            <div
              key={surface.id}
              role="listitem"
              data-active-tab={active}
              className={cn(
                "group/vtab flex h-8 shrink-0 items-center gap-1 rounded-md pr-1 pl-2 text-sm",
                active
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 self-stretch text-left"
                aria-pressed={active}
                onClick={() => props.onActivate(surface)}
              >
                <span className="relative flex size-4 shrink-0 items-center justify-center">
                  {tab.icon}
                </span>
                <span className="truncate">{tab.title}</span>
                <BrowserTabProfileBadge profileId={tab.profileId} />
              </button>
              <button
                type="button"
                className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm opacity-0 hover:bg-muted focus-visible:opacity-100 group-hover/vtab:opacity-100"
                aria-label={`关闭 ${tab.title}`}
                onClick={() => props.onCloseSurface(surface)}
              >
                <XIcon className="size-3" />
              </button>
            </div>
          );
        })}
      </div>
    </nav>
  );
}
