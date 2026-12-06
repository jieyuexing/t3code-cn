import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect } from "react";

import type { BrowserBookmark } from "~/browser/bookmarks/bookmarkLogic.cn";
import { BookmarkSiteIcon } from "~/browser/bookmarks/BookmarkSiteIcon.cn";
import { useBrowserBookmarksStore } from "~/browser/bookmarks/bookmarksStore.cn";
import { useDesktopLoadsLoopback } from "~/browser/previewRuntime";
import { dockFloatingPreviewInPanel } from "~/components/preview/agentOpenedPreviews";
import { toastManager } from "~/components/ui/toast";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { openBrowserTab } from "~/pluginHost/browserTab";
import {
  isPreviewSupportedInRuntime,
  readThreadPreviewState,
  setActivePreviewTab,
} from "~/previewStateStore";
import { rightPanelHostRef, useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentSupportsServerBrowser } from "~/state/entities";
import { previewEnvironment } from "~/state/preview";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { useAtomCommand } from "~/state/use-atom-command";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import {
  findBookmarkTab,
  loadsOnThisComputer,
  selectPinnedSidebarBookmarks,
  type SidebarWebEntryState,
} from "./sidebarWebEntries.logic.cn";

function EntryButton(props: {
  readonly bookmark: BrowserBookmark;
  readonly state: SidebarWebEntryState;
  readonly onClick?: () => void;
}) {
  const gt = useGT();
  const site = props.bookmark.title;
  const label = gt`Open ${{ site }} in the browser`;
  if (props.state === "ready") {
    return (
      <SidebarMenuItem className="shrink-0">
        <SharedTooltipTrigger
          render={
            <SidebarMenuButton aria-label={label} onClick={props.onClick} size="icon">
              <BookmarkSiteIcon bookmark={props.bookmark} />
            </SidebarMenuButton>
          }
          label={label}
        />
      </SidebarMenuItem>
    );
  }
  // A disabled button gets no tooltip, so the reason hangs on a wrapper.
  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={<span className="inline-flex" />}
        label={
          props.state === "no-thread"
            ? gt`Open a thread first to use ${{ site }}`
            : gt`${{ site }} opens only in this computer's browser; this thread's browser runs on its server`
        }
      >
        <SidebarMenuButton aria-label={label} disabled size="icon">
          <BookmarkSiteIcon bookmark={props.bookmark} />
        </SidebarMenuButton>
      </SharedTooltipTrigger>
    </SidebarMenuItem>
  );
}

function ThreadWebEntries(props: {
  readonly threadRef: ScopedThreadRef;
  readonly bookmarks: ReadonlyArray<BrowserBookmark>;
  readonly onOpen: () => void;
}) {
  const { threadRef, bookmarks } = props;
  const gt = useGT();
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  const serverBrowser = useEnvironmentSupportsServerBrowser(threadRef.environmentId);
  const desktopLoadsLoopback = useDesktopLoadsLoopback(threadRef.environmentId);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const state = loadsOnThisComputer({
    isPrimaryEnvironment: threadRef.environmentId === primaryEnvironmentId,
    serverBrowser,
    desktopLoadsLoopback,
  })
    ? "ready"
    : "remote";

  const open = (bookmark: BrowserBookmark) => {
    props.onOpen();
    const hostRef = rightPanelHostRef(threadRef);
    const tabId = findBookmarkTab(readThreadPreviewState(hostRef), bookmark);
    if (tabId !== null) {
      setActivePreviewTab(hostRef, tabId);
      useRightPanelStore.getState().openBrowser(hostRef, tabId);
      dockFloatingPreviewInPanel(hostRef);
      return;
    }
    const site = bookmark.title;
    void openBrowserTab({
      threadRef,
      url: bookmark.url,
      ...(bookmark.profileId === undefined ? {} : { profileId: bookmark.profileId }),
      background: false,
      openPreview,
    }).catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: gt`Could not open ${{ site }}`,
        description: error instanceof Error ? error.message : undefined,
      }),
    );
  };

  return bookmarks.map((bookmark) => (
    <EntryButton
      key={bookmark.id}
      bookmark={bookmark}
      state={state}
      onClick={() => open(bookmark)}
    />
  ));
}

/** A new-thread draft has its own browser too, as the app rail shows. */
function useRouteThreadOrDraftRef(): ScopedThreadRef | null {
  const routeTarget = useThreadRouteTarget();
  const draft = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getDraftSession(routeTarget.draftId) : null,
  );
  if (routeTarget?.kind === "server") return routeTarget.threadRef;
  return draft === null ? null : { environmentId: draft.environmentId, threadId: draft.threadId };
}

/**
 * Pinned browser bookmarks in the sidebar's bottom row, opened as a tab of the current thread's
 * browser. Only the desktop app shows them: elsewhere every tab streams from a headless server browser.
 */
export function SidebarWebEntries(props: { readonly onOpen: () => void }) {
  const supported = isPreviewSupportedInRuntime();
  const threadRef = useRouteThreadOrDraftRef();
  const items = useBrowserBookmarksStore((state) => state.items);
  const ensureLoaded = useBrowserBookmarksStore((state) => state.ensureLoaded);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads shared browser bookmarks so pinned entries render in the sidebar
  useEffect(() => {
    if (!supported) return;
    void ensureLoaded(threadRef?.environmentId);
  }, [ensureLoaded, supported, threadRef?.environmentId]);

  if (!supported) return null;
  const pinned = selectPinnedSidebarBookmarks(items);
  if (pinned.length === 0) return null;

  if (threadRef === null) {
    return pinned.map((bookmark) => (
      <EntryButton key={bookmark.id} bookmark={bookmark} state="no-thread" />
    ));
  }
  return <ThreadWebEntries threadRef={threadRef} bookmarks={pinned} onOpen={props.onOpen} />;
}
