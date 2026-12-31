import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useEffectEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import { previewBridge } from "~/components/preview/previewBridge";
import { readThreadPreviewState } from "~/previewStateStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { readActiveBrowserRecordingTabIds } from "../browserRecording";
import { useBrowserSurfaceStore } from "../browserSurfaceStore";
import { canOperateBrowserWorkspace, sleepWorkspaceTab } from "./browserWorkspace.cn";
import { isBrowserWorkspaceRef } from "./browserWorkspaceOwner.cn";
import { useBrowserWorkspaceStore } from "./browserWorkspaceStore.cn";

const WORKSPACE_IDLE_MS = 15 * 60_000;

type WorkspaceGuest = HTMLElement & {
  getWebContentsId(): number;
  getURL?(): string;
  isLoading?(): boolean;
};

function guestStillOnPage(guest: WorkspaceGuest, webContentsId: number, url: string): boolean {
  try {
    return (
      guest.isConnected &&
      webContentsId > 0 &&
      webContentsId === guest.getWebContentsId() &&
      (!guest.getURL || guest.getURL() === url) &&
      !guest.isLoading?.()
    );
  } catch {
    // guest 可能已被 Chromium 销毁，但宿主还没收到卸载事件。
    return false;
  }
}

export function useWorkspaceIdleGuest(input: {
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string;
  readonly runtimeTabId: string;
  readonly shown: boolean;
  readonly guestRef: RefObject<WorkspaceGuest | null>;
}): void {
  const { threadRef, tabId, runtimeTabId, shown, guestRef } = input;
  const threadKey = scopedThreadKey(threadRef);
  const tab = useBrowserWorkspaceStore((state) =>
    isBrowserWorkspaceRef(threadRef)
      ? state.environments[threadRef.environmentId]?.tabs.find((entry) => entry.id === tabId)
      : undefined,
  );
  const url = tab?.url ?? null;
  const shouldCheck =
    !shown &&
    tab?.loaded === true &&
    !tab.keepRunning &&
    tab.profileId !== INCOGNITO_BROWSER_PROFILE_ID &&
    url !== null;

  const canSuspend = useEffectEvent((restoreUrl: string) => {
    const overlay = readThreadPreviewState(threadRef).desktopByTabId[tabId];
    const surface = useBrowserSurfaceStore.getState();
    const saved = useBrowserWorkspaceStore
      .getState()
      .environments[threadRef.environmentId]?.tabs.find((entry) => entry.id === tabId);
    return (
      shouldCheck &&
      saved?.url === restoreUrl &&
      saved.loaded &&
      !saved.keepRunning &&
      !surface.byTabId[runtimeTabId]?.visible &&
      (surface.activityByTabId[runtimeTabId] ?? 0) === 0 &&
      overlay?.hasWebContents === true &&
      overlay.navStatus._tag === "Success" &&
      overlay.navStatus.url === restoreUrl &&
      !overlay.loading &&
      !overlay.pictureInPicture &&
      !overlay.audible &&
      !readActiveBrowserRecordingTabIds().has(runtimeTabId) &&
      canOperateBrowserWorkspace(threadRef)
    );
  });

  const suspend = useEffectEvent(() => sleepWorkspaceTab(threadRef, tabId));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 仅为隐藏、已加载且可恢复的网页计时
  useEffect(() => {
    const bridge = previewBridge;
    if (!shouldCheck || url === null || !bridge?.canSleepWorkspaceTab) return;
    let stopPending: (() => void) | null = null;
    const view = window;
    const timer = view.setInterval(async () => {
      const guest = guestRef.current;
      if (stopPending || !guest || !canSuspend(url)) return;
      let webContentsId: number;
      try {
        webContentsId = guest.getWebContentsId();
      } catch {
        return;
      }
      if (!guestStillOnPage(guest, webContentsId, url)) return;

      let invalidated = false;
      const invalidate = () => {
        invalidated = true;
        if (stopPending === cleanup) cleanup();
      };
      // 瞬间离开后又回到同一网址，也会让本次许可作废。
      const onNavigation = (event: Event) => {
        if ((event as Event & { isMainFrame?: boolean }).isMainFrame !== false) invalidate();
      };
      guest.addEventListener("did-start-navigation", onNavigation);
      guest.addEventListener("did-navigate-in-page", onNavigation);
      guest.addEventListener("did-start-loading", invalidate);
      guest.addEventListener("render-process-gone", invalidate);
      const stopNative = bridge.onStateChange((id, state) => {
        if (id !== runtimeTabId) return;
        if (
          state.webContentsId !== webContentsId ||
          state.navStatus.kind !== "Success" ||
          state.navStatus.url !== url ||
          state.audible ||
          state.capturing ||
          state.pictureInPicture ||
          state.controller !== "none"
        )
          invalidate();
      });
      const onProtectionChange = () => {
        if (!canSuspend(url)) invalidate();
      };
      const stopSurface = useBrowserSurfaceStore.subscribe(onProtectionChange);
      const stopWorkspace = useBrowserWorkspaceStore.subscribe(onProtectionChange);
      const stopPanel = useRightPanelStore.subscribe((next, previous) => {
        const panel = next.byThreadKey[threadKey];
        if (
          panel !== previous.byThreadKey[threadKey] &&
          panel?.isOpen &&
          panel.activeSurfaceId === `browser:${tabId}`
        )
          invalidate();
      });
      const cleanup = () => {
        invalidated = true;
        guest.removeEventListener("did-start-navigation", onNavigation);
        guest.removeEventListener("did-navigate-in-page", onNavigation);
        guest.removeEventListener("did-start-loading", invalidate);
        guest.removeEventListener("render-process-gone", invalidate);
        stopNative();
        stopSurface();
        stopWorkspace();
        stopPanel();
        stopPending = null;
      };
      stopPending = cleanup;

      try {
        const idle = await bridge.canSleepWorkspaceTab?.(runtimeTabId, url, webContentsId);
        if (!idle || invalidated || guestRef.current !== guest || !canSuspend(url)) return;
        // 桌面回执之后直接读当前 guest，避免只依据可能尚未送达的导航事件。
        if (guestStillOnPage(guest, webContentsId, url)) flushSync(suspend);
      } catch {
        // 取样失败时保留当前 guest，下轮再检查。
      } finally {
        if (stopPending === cleanup) cleanup();
      }
    }, WORKSPACE_IDLE_MS);
    return () => {
      view.clearInterval(timer);
      stopPending?.();
    };
  }, [guestRef, runtimeTabId, shouldCheck, tabId, threadKey, url]);
}
