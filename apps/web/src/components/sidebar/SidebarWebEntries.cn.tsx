import { useGT } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRouter } from "@tanstack/react-router";
import { GlobeIcon } from "lucide-react";
import { useEffect, type MouseEvent } from "react";

import { useBrowserBookmarksStore } from "~/browser/bookmarks/bookmarksStore.cn";
import { isBrowserModeActive } from "~/browser/mode/browserMode.logic.cn";
import { toggleBrowserMode } from "~/browser/mode/browserMode.cn";
import { usePinnedBrowserStore } from "~/browser/pin/pinnedBrowserStore.cn";
import { selectPinnedBrowserSurfaces } from "~/browser/pin/pinnedBrowserLogic.cn";
import { useDesktopLoadsLoopback } from "~/browser/previewRuntime";
import { useComposerDraftStore } from "~/composerDraftStore";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { readLocalApi } from "~/localApi";
import { isPreviewSupportedInRuntime } from "~/previewStateStore";
import {
  rightPanelHostRef,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";
import { useEnvironmentSupportsServerBrowser } from "~/state/entities";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { loadsOnThisComputer, selectPinnedSidebarBookmarks } from "./sidebarWebEntries.logic.cn";

/** A new-thread draft has its own browser too, as the app rail shows. */
function useRouteThreadOrDraftRef(): ScopedThreadRef | null {
  const routeTarget = useThreadRouteTarget();
  const draft = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getDraftSession(routeTarget.draftId) : null,
  );
  if (routeTarget?.kind === "server") return routeTarget.threadRef;
  return draft === null ? null : { environmentId: draft.environmentId, threadId: draft.threadId };
}

function useRemoteThreadBrowser(threadRef: ScopedThreadRef): boolean {
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  const serverBrowser = useEnvironmentSupportsServerBrowser(threadRef.environmentId);
  const desktopLoadsLoopback = useDesktopLoadsLoopback(threadRef.environmentId);
  return !loadsOnThisComputer({
    isPrimaryEnvironment: threadRef.environmentId === primaryEnvironmentId,
    serverBrowser,
    desktopLoadsLoopback,
  });
}

function ThreadBrowserEntry(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onOpen: () => void;
}) {
  const remote = useRemoteThreadBrowser(props.threadRef);
  return <BrowserEntry threadRef={props.threadRef} remote={remote} onOpen={props.onOpen} />;
}

function BrowserEntry(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly remote: boolean;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const router = useRouter();
  const pinnedSourceRef = usePinnedBrowserStore((state) => state.sourceThreadRef);
  const active = useRightPanelStore((store) => {
    const pinnedState =
      pinnedSourceRef === null
        ? null
        : selectThreadRightPanelState(store.byThreadKey, pinnedSourceRef);
    const pinnedActive =
      pinnedState !== null &&
      pinnedState.isOpen &&
      selectPinnedBrowserSurfaces(pinnedState).length > 0;
    const effectiveRef = pinnedActive
      ? pinnedSourceRef
      : props.threadRef
        ? rightPanelHostRef(props.threadRef)
        : null;
    return effectiveRef === null
      ? false
      : isBrowserModeActive(selectThreadRightPanelState(store.byThreadKey, effectiveRef));
  });
  const items = useBrowserBookmarksStore((state) => state.items);
  const pinned = selectPinnedSidebarBookmarks(items);

  const open = () => {
    props.onOpen();
    void toggleBrowserMode(router);
  };
  const openPinned = (event: MouseEvent) => {
    const api = readLocalApi();
    if (!api || pinned.length === 0) return;
    event.preventDefault();
    void api.contextMenu
      .show(
        pinned.map((bookmark) => ({ id: bookmark.id, label: bookmark.title })),
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      )
      .then((id) => {
        const bookmark = pinned.find((entry) => entry.id === id);
        if (!bookmark) return;
        props.onOpen();
        void toggleBrowserMode(router, { bookmark });
      });
  };

  if (props.remote) {
    const reason = gt`This thread’s browser runs on its server. Full browser view uses the local browser`;
    // A disabled button gets no tooltip, so the reason hangs on a wrapper.
    return (
      <SidebarMenuItem className="shrink-0">
        <SharedTooltipTrigger render={<span className="inline-flex" />} label={reason}>
          <SidebarMenuButton
            aria-label={gt({ context: "browser sidebar entry" })`Browser`}
            disabled
            size="icon"
          >
            <GlobeIcon />
          </SidebarMenuButton>
        </SharedTooltipTrigger>
      </SidebarMenuItem>
    );
  }
  const label = active
    ? gt`Exit full browser view (restore split view)`
    : pinned.length > 0
      ? gt`Browser (right-click for pinned bookmarks)`
      : gt({ context: "browser sidebar entry" })`Browser`;
  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            aria-label={label}
            aria-pressed={active}
            data-browser-mode-entry
            isActive={active}
            onClick={open}
            onContextMenu={openPinned}
            size="icon"
          >
            <GlobeIcon />
          </SidebarMenuButton>
        }
        label={label}
      />
    </SidebarMenuItem>
  );
}

/**
 * The sidebar's browser entry: opens the current (or most recent) thread's browser maximized over
 * the main area, and a second click restores chat beside it. Only the desktop app draws pages here;
 * elsewhere every tab streams from a headless server browser.
 */
export function SidebarWebEntries(props: { readonly onOpen: () => void }) {
  const supported = isPreviewSupportedInRuntime();
  const threadRef = useRouteThreadOrDraftRef();
  const ensureLoaded = useBrowserBookmarksStore((state) => state.ensureLoaded);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads shared browser bookmarks for the entry's pinned menu
  useEffect(() => {
    if (!supported) return;
    void ensureLoaded(threadRef?.environmentId);
  }, [ensureLoaded, supported, threadRef?.environmentId]);

  if (!supported) return null;
  return threadRef === null ? (
    <BrowserEntry threadRef={null} remote={false} onOpen={props.onOpen} />
  ) : (
    <ThreadBrowserEntry threadRef={threadRef} onOpen={props.onOpen} />
  );
}
