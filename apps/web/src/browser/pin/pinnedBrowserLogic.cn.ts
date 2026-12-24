import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import type { RightPanelSurface, ThreadRightPanelState } from "~/rightPanelStore";
import { resolveThreadRouteRenderState } from "~/threadRoutes";

export function selectPinnedBrowserSurfaces(
  state: ThreadRightPanelState,
): ReadonlyArray<RightPanelSurface> {
  return state.surfaces.filter((surface) => surface.kind === "preview");
}

export function resolvePinnedActiveBrowserSurface(
  state: ThreadRightPanelState,
  activePreviewTabId: string | null,
): RightPanelSurface | null {
  const browserSurfaces = selectPinnedBrowserSurfaces(state);
  if (browserSurfaces.length === 0) return null;
  if (state.activeSurfaceId !== null) {
    const active = browserSurfaces.find((surface) => surface.id === state.activeSurfaceId);
    if (active) return active;
  }
  if (activePreviewTabId !== null) {
    const byTabId = browserSurfaces.find(
      (surface) => surface.kind === "preview" && surface.resourceId === activePreviewTabId,
    );
    if (byTabId) return byTabId;
  }
  return browserSurfaces[0] ?? null;
}

export function isPinnedBrowserSourceInvalid(input: {
  readonly previewSupported: boolean;
  readonly hasSource: boolean;
  readonly bootstrapComplete: boolean;
  readonly serverThreadExists: boolean;
  readonly serverThreadDeleted: boolean;
  readonly serverThreadArchived: boolean;
  readonly unlistedThreadDetail: EnvironmentThreadState;
  readonly draftThreadExists: boolean;
  readonly hiddenByTagFilter: boolean;
  readonly environmentUnreachable: boolean;
  readonly previewScopeDenied: boolean;
}): boolean {
  if (!input.hasSource) return false;
  if (!input.previewSupported) return true;
  if (
    input.environmentUnreachable ||
    input.previewScopeDenied ||
    input.hiddenByTagFilter ||
    input.serverThreadArchived
  ) {
    return true;
  }
  const renderState = resolveThreadRouteRenderState({
    bootstrapComplete: input.bootstrapComplete,
    serverThreadExists: input.serverThreadExists,
    serverThreadDeleted: input.serverThreadDeleted,
    unlistedThreadDetail: input.unlistedThreadDetail,
    draftThreadExists: input.draftThreadExists,
    environmentUnreachable: input.environmentUnreachable,
  });
  return renderState === "missing" || renderState === "unreachable" || renderState === "failed";
}

export function samePinnedPanelState(
  left: ThreadRightPanelState,
  right: ThreadRightPanelState,
): boolean {
  return (
    left === right ||
    (left.isOpen === right.isOpen &&
      left.activeSurfaceId === right.activeSurfaceId &&
      left.maximized === right.maximized &&
      left.surfaces.length === right.surfaces.length &&
      left.surfaces.every((surface, index) => surface === right.surfaces[index]))
  );
}

export interface PinnedBrowserPresentation {
  readonly browserSurfaces: ReadonlyArray<RightPanelSurface>;
  readonly activeSurface: RightPanelSurface | null;
  readonly overlayActive: boolean;
  readonly shouldAutoUnpin: boolean;
  readonly panelState: ThreadRightPanelState;
}

const EMPTY_PINNED_PANEL_STATE: ThreadRightPanelState = {
  isOpen: false,
  activeSurfaceId: null,
  surfaces: [],
};

export function resolvePinnedBrowserPresentation(input: {
  readonly canUsePinnedBrowser: boolean;
  readonly sourceThreadRef: ScopedThreadRef | null;
  readonly sourcePanelState: ThreadRightPanelState;
  readonly sourceActivePreviewTabId: string | null;
  readonly sourceInvalid: boolean;
  readonly prefersPlanSidebarSheet: boolean;
}): PinnedBrowserPresentation {
  if (input.sourceThreadRef === null) {
    return {
      browserSurfaces: [],
      activeSurface: null,
      overlayActive: false,
      shouldAutoUnpin: false,
      panelState: EMPTY_PINNED_PANEL_STATE,
    };
  }
  const browserSurfaces = selectPinnedBrowserSurfaces(input.sourcePanelState);
  const activeSurface = resolvePinnedActiveBrowserSurface(
    input.sourcePanelState,
    input.sourceActivePreviewTabId,
  );
  const shouldAutoUnpin =
    input.sourceInvalid || !input.sourcePanelState.isOpen || browserSurfaces.length === 0;
  const pausedForNarrowSheet =
    input.prefersPlanSidebarSheet && input.sourcePanelState.maximized !== true;
  const overlayActive =
    input.canUsePinnedBrowser &&
    !shouldAutoUnpin &&
    activeSurface !== null &&
    !pausedForNarrowSheet;

  return {
    browserSurfaces,
    activeSurface,
    overlayActive,
    shouldAutoUnpin,
    panelState: overlayActive
      ? {
          isOpen: true,
          activeSurfaceId: activeSurface.id,
          surfaces: [...browserSurfaces],
          ...(input.sourcePanelState.maximized === true ? { maximized: true as const } : {}),
        }
      : EMPTY_PINNED_PANEL_STATE,
  };
}
