import type { ScopedThreadRef } from "@t3tools/contracts";

import { findBookmarkTab, type BrowserBookmark } from "~/browser/bookmarks/bookmarkLogic.cn";
import type { PreviewPanelMode } from "~/components/preview/PreviewPanelShell";
import { isBrowserModeActive } from "~/browser/mode/browserMode.logic.cn";
import type { ThreadPreviewState } from "~/previewStateStore";
import type { RightPanelSurface } from "~/rightPanelStore";

export interface BrowserVerticalTabsInput {
  readonly mode: PreviewPanelMode;
  readonly open?: boolean | undefined;
  readonly maximized?: boolean | undefined;
  readonly surfaces: readonly RightPanelSurface[];
  readonly activeSurfaceId: string | null;
  readonly threadRef?: ScopedThreadRef | null | undefined;
}

/**
 * Only browser mode has the vertical bar: the maximized inline panel of a thread, on a browser
 * tab. Side by side, in the sheet and on the shared pages (no thread) the upstream strip stays.
 */
export function isBrowserVerticalTabsAvailable(input: BrowserVerticalTabsInput): boolean {
  return (
    input.mode === "inline" &&
    input.threadRef != null &&
    isBrowserModeActive({
      isOpen: input.open !== false,
      maximized: input.maximized,
      surfaces: input.surfaces,
      activeSurfaceId: input.activeSurfaceId,
    })
  );
}

/** The open browser tab a bookmark stands for (same site, same account), if any. */
export function findBookmarkSurface(
  input: Pick<ThreadPreviewState, "sessions" | "desktopByTabId"> & {
    readonly surfaces: readonly RightPanelSurface[];
    readonly activeSurfaceId: string | null;
  },
  bookmark: Pick<BrowserBookmark, "url" | "hosts" | "profileId">,
  defaultProfileId: string,
): RightPanelSurface | null {
  const active = input.surfaces.find((surface) => surface.id === input.activeSurfaceId);
  const tabId = findBookmarkTab(
    {
      sessions: input.sessions,
      desktopByTabId: input.desktopByTabId,
      activeTabId: active?.kind === "preview" ? (active.resourceId ?? null) : null,
    },
    bookmark,
    defaultProfileId,
  );
  return (
    input.surfaces.find((surface) => surface.kind === "preview" && surface.resourceId === tabId) ??
    null
  );
}
