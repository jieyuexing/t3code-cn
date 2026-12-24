import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import type { RightPanelSurface, ThreadRightPanelState } from "~/rightPanelStore";

import {
  isPinnedBrowserSourceInvalid,
  resolvePinnedActiveBrowserSurface,
  resolvePinnedBrowserPresentation,
  selectPinnedBrowserSurfaces,
} from "./pinnedBrowserLogic.cn";
import { usePinnedBrowserStore } from "./pinnedBrowserStore.cn";

const ENV_ID = EnvironmentId.make("env-1");
const THREAD_A = scopeThreadRef(ENV_ID, ThreadId.make("thread-a"));
const THREAD_B = scopeThreadRef(ENV_ID, ThreadId.make("thread-b"));

const browserSurface = (tabId: string): RightPanelSurface => ({
  id: `browser:${tabId}`,
  kind: "preview",
  resourceId: tabId,
});

const diffSurface: RightPanelSurface = { id: "diff", kind: "diff" };
const filesSurface: RightPanelSurface = { id: "files", kind: "files" };

describe("pinnedBrowserLogic", () => {
  beforeEach(() => {
    usePinnedBrowserStore.setState({ sourceThreadRef: null });
  });

  it("defaults to unpinned and pins/unpins cleanly", () => {
    expect(usePinnedBrowserStore.getState().sourceThreadRef).toBeNull();

    usePinnedBrowserStore.getState().pin(THREAD_A);
    expect(usePinnedBrowserStore.getState().sourceThreadRef).toEqual(THREAD_A);

    usePinnedBrowserStore.getState().unpin();
    expect(usePinnedBrowserStore.getState().sourceThreadRef).toBeNull();
  });

  it("filters out non-browser surfaces so diff/files/terminal tabs are never pinned", () => {
    const state: ThreadRightPanelState = {
      isOpen: true,
      activeSurfaceId: "diff",
      surfaces: [browserSurface("tab-1"), diffSurface, browserSurface("tab-2"), filesSurface],
    };

    expect(selectPinnedBrowserSurfaces(state).map((surface) => surface.id)).toEqual([
      "browser:tab-1",
      "browser:tab-2",
    ]);
    expect(resolvePinnedActiveBrowserSurface(state, "tab-2")?.id).toBe("browser:tab-2");
    expect(resolvePinnedActiveBrowserSurface(state, null)?.id).toBe("browser:tab-1");
  });

  it("pauses overlay on narrow sheets without auto-unpinning, and keeps maximized narrow panels active", () => {
    const state: ThreadRightPanelState = {
      isOpen: true,
      activeSurfaceId: "browser:tab-1",
      surfaces: [browserSurface("tab-1"), diffSurface],
    };

    const narrow = resolvePinnedBrowserPresentation({
      canUsePinnedBrowser: true,
      sourceThreadRef: THREAD_A,
      sourcePanelState: state,
      sourceActivePreviewTabId: "tab-1",
      sourceInvalid: false,
      prefersPlanSidebarSheet: true,
    });
    expect(narrow.overlayActive).toBe(false);
    expect(narrow.shouldAutoUnpin).toBe(false);

    const maximizedNarrow = resolvePinnedBrowserPresentation({
      canUsePinnedBrowser: true,
      sourceThreadRef: THREAD_A,
      sourcePanelState: { ...state, maximized: true },
      sourceActivePreviewTabId: "tab-1",
      sourceInvalid: false,
      prefersPlanSidebarSheet: true,
    });
    expect(maximizedNarrow.overlayActive).toBe(true);
    expect(maximizedNarrow.panelState.surfaces.map((surface) => surface.id)).toEqual([
      "browser:tab-1",
    ]);
  });

  it("requests auto-unpin when the last browser tab closes or source panel closes", () => {
    const onlyDiffLeft: ThreadRightPanelState = {
      isOpen: true,
      activeSurfaceId: "diff",
      surfaces: [diffSurface],
    };
    const closedResult = resolvePinnedBrowserPresentation({
      canUsePinnedBrowser: true,
      sourceThreadRef: THREAD_A,
      sourcePanelState: onlyDiffLeft,
      sourceActivePreviewTabId: null,
      sourceInvalid: false,
      prefersPlanSidebarSheet: false,
    });
    expect(closedResult.overlayActive).toBe(false);
    expect(closedResult.shouldAutoUnpin).toBe(true);

    const closedPanel: ThreadRightPanelState = {
      isOpen: false,
      activeSurfaceId: "browser:tab-1",
      surfaces: [browserSurface("tab-1")],
    };
    expect(
      resolvePinnedBrowserPresentation({
        canUsePinnedBrowser: true,
        sourceThreadRef: THREAD_A,
        sourcePanelState: closedPanel,
        sourceActivePreviewTabId: "tab-1",
        sourceInvalid: false,
        prefersPlanSidebarSheet: false,
      }).shouldAutoUnpin,
    ).toBe(true);
  });

  it("treats deleted, archived, missing, unreachable, and permission-denied sources as invalid only after bootstrap", () => {
    expect(
      isPinnedBrowserSourceInvalid({
        previewSupported: true,
        hasSource: true,
        bootstrapComplete: false,
        serverThreadExists: false,
        serverThreadDeleted: false,
        serverThreadArchived: false,
        unlistedThreadDetail: EMPTY_ENVIRONMENT_THREAD_STATE,
        draftThreadExists: false,
        hiddenByTagFilter: false,
        environmentUnreachable: false,
        previewScopeDenied: false,
      }),
    ).toBe(false);

    expect(
      isPinnedBrowserSourceInvalid({
        previewSupported: true,
        hasSource: true,
        bootstrapComplete: true,
        serverThreadExists: true,
        serverThreadDeleted: false,
        serverThreadArchived: true,
        unlistedThreadDetail: EMPTY_ENVIRONMENT_THREAD_STATE,
        draftThreadExists: false,
        hiddenByTagFilter: false,
        environmentUnreachable: false,
        previewScopeDenied: false,
      }),
    ).toBe(true);

    expect(
      isPinnedBrowserSourceInvalid({
        previewSupported: true,
        hasSource: true,
        bootstrapComplete: true,
        serverThreadExists: false,
        serverThreadDeleted: false,
        serverThreadArchived: false,
        unlistedThreadDetail: { ...EMPTY_ENVIRONMENT_THREAD_STATE, status: "deleted" },
        draftThreadExists: false,
        hiddenByTagFilter: false,
        environmentUnreachable: false,
        previewScopeDenied: false,
      }),
    ).toBe(true);

    expect(
      isPinnedBrowserSourceInvalid({
        previewSupported: true,
        hasSource: true,
        bootstrapComplete: true,
        serverThreadExists: true,
        serverThreadDeleted: false,
        serverThreadArchived: false,
        unlistedThreadDetail: EMPTY_ENVIRONMENT_THREAD_STATE,
        draftThreadExists: false,
        hiddenByTagFilter: false,
        environmentUnreachable: false,
        previewScopeDenied: true,
      }),
    ).toBe(true);
  });

  it("toggle switches between pinned and unpinned", () => {
    usePinnedBrowserStore.getState().toggle(THREAD_A);
    expect(usePinnedBrowserStore.getState().sourceThreadRef).toEqual(THREAD_A);
    usePinnedBrowserStore.getState().toggle(THREAD_A);
    expect(usePinnedBrowserStore.getState().sourceThreadRef).toBeNull();
    usePinnedBrowserStore.getState().toggle(THREAD_B);
    expect(usePinnedBrowserStore.getState().sourceThreadRef).toEqual(THREAD_B);
  });
});
