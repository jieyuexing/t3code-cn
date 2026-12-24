import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { isPreviewSupportedInRuntime } from "~/previewStateStore";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "~/rightPanelLayout";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";

import { selectPinnedBrowserSurfaces } from "./pinnedBrowserLogic.cn";
import { readPinnedBrowserSource } from "./pinnedBrowserStore.cn";

/** Returns the pinned browser's owner when it is currently displayed in the main window. */
export function activePinnedBrowserSourceForWindow(): ScopedThreadRef | null {
  if (!isPreviewSupportedInRuntime() || typeof window === "undefined") return null;
  const sourceRef = readPinnedBrowserSource();
  if (sourceRef === null) return null;
  const panelState = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    sourceRef,
  );
  if (!panelState.isOpen || selectPinnedBrowserSurfaces(panelState).length === 0) return null;
  if (
    panelState.maximized !== true &&
    window.matchMedia(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY).matches
  ) {
    return null;
  }
  return sourceRef;
}

export function isPinnedBrowserWindowOpen(): boolean {
  return activePinnedBrowserSourceForWindow() !== null;
}
