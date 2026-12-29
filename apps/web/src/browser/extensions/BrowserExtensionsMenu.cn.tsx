import { useGT } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import { type DesktopPreviewExtensionsCn } from "@t3tools/contracts/browserExtensions.cn";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { Puzzle } from "lucide-react";

import { tunnelsEnvironmentLoopback } from "~/browser/browserTargetResolver";
import { withDesktopTab } from "~/browser/desktopTabLifetime";
import { useRendersServerTabNatively } from "~/browser/previewRuntime";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { usePreviewWebviewConfig } from "~/browser/previewWebviewConfigState";
import { openPreviewSession } from "~/components/preview/openPreviewSession";
import { previewBridge } from "~/components/preview/previewBridge";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { environmentCatalog } from "~/connection/catalog";
import {
  previewNavStatus,
  readThreadPreviewState,
  setActivePreviewTab,
  useThreadPreviewState,
} from "~/previewStateStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";

export interface BrowserExtensionsMenuState {
  readonly isIncognito: boolean;
  readonly dashboardUrl: string | null;
  readonly kissScriptUrl: string | null;
  readonly xTranslatorScriptUrl: string | null;
}

export function deriveBrowserExtensionsMenuState(
  profileId: string,
  extensions: DesktopPreviewExtensionsCn | null | undefined,
): BrowserExtensionsMenuState {
  if (profileId === INCOGNITO_BROWSER_PROFILE_ID || extensions?.supported === false) {
    return {
      isIncognito: true,
      dashboardUrl: null,
      kissScriptUrl: null,
      xTranslatorScriptUrl: null,
    };
  }
  return {
    isIncognito: false,
    dashboardUrl: extensions?.dashboardUrl ?? null,
    kissScriptUrl: extensions?.kissScriptUrl ?? null,
    xTranslatorScriptUrl: extensions?.xTranslatorScriptUrl ?? null,
  };
}

export function shouldShowBrowserExtensionsMenu(input: {
  readonly hasPreviewBridge: boolean;
  readonly runtime: "desktop" | "server" | undefined;
  readonly nativeServerTab: boolean;
}): boolean {
  if (!input.hasPreviewBridge) return false;
  return !(input.runtime === "server" && !input.nativeServerTab);
}

/**
 * Single-click toolbar button for the managed Violentmonkey extension: opens (or focuses) the
 * Violentmonkey dashboard where the local managed userscript library is integrated.
 */
export function BrowserExtensionsMenu(props: {
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string | null | undefined;
}) {
  const gt = useGT();
  const { threadRef, tabId } = props;
  const previewState = useThreadPreviewState(threadRef);
  const snapshot = tabId ? (previewState.sessions[tabId] ?? null) : null;
  const profileId = snapshot?.profileId ?? DEFAULT_BROWSER_PROFILE_ID;
  const nativeServerTab = useRendersServerTabNatively(threadRef.environmentId, snapshot);
  const visible = shouldShowBrowserExtensionsMenu({
    hasPreviewBridge: previewBridge !== null,
    runtime: snapshot?.runtime,
    nativeServerTab,
  });
  const cachedConfig = usePreviewWebviewConfig(threadRef.environmentId, profileId);
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });

  if (!visible) return null;

  const menuState = deriveBrowserExtensionsMenuState(profileId, cachedConfig?.extensionsCn ?? null);

  const openDashboard = async () => {
    const bridge = previewBridge;
    if (bridge === null || menuState.isIncognito) return;
    let targetUrl = menuState.dashboardUrl;
    if (!targetUrl) {
      const tunnelLoopback = tunnelsEnvironmentLoopback(
        catalog.entries.get(threadRef.environmentId)?.target,
      );
      const refreshed = await bridge
        .getPreviewConfig(threadRef.environmentId, profileId, tunnelLoopback)
        .catch(() => null);
      targetUrl = refreshed?.extensionsCn?.dashboardUrl ?? null;
    }
    if (!targetUrl) {
      toastManager.add({ type: "error", title: gt`Violentmonkey is still loading` });
      return;
    }

    // Reuse an already-open Violentmonkey dashboard tab for the same profile when present.
    const latestState = readThreadPreviewState(threadRef);
    const existingTabId = Object.entries(latestState.sessions).find(([candidateTabId, session]) => {
      if ((session.profileId ?? DEFAULT_BROWSER_PROFILE_ID) !== profileId) return false;
      const nav = previewNavStatus(session, latestState.desktopByTabId[candidateTabId] ?? null);
      return nav._tag !== "Idle" && nav.url.startsWith(targetUrl);
    })?.[0];
    if (existingTabId) {
      setActivePreviewTab(threadRef, existingTabId);
      useRightPanelStore.getState().openBrowser(threadRef, existingTabId);
      return;
    }

    const opened = await openPreviewSession({
      openPreview,
      threadRef,
      profileId,
      runtime: "desktop",
    });
    if (opened._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not open the Violentmonkey dashboard` });
      return;
    }
    const openedTabId = opened.value.tabId;
    useRightPanelStore.getState().openBrowser(threadRef, openedTabId);
    const runtimeTabId = previewRuntimeTabId(
      threadRef,
      readThreadPreviewState(threadRef).serverEpoch,
      openedTabId,
    );
    withDesktopTab(runtimeTabId, () => bridge.navigate(runtimeTabId, targetUrl));
  };

  const label = menuState.isIncognito
    ? gt`Userscripts (unavailable in incognito)`
    : gt`Open the Violentmonkey dashboard and local script library`;

  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant="ghost"
          size="icon-xs"
          type="button"
          disabled={menuState.isIncognito}
          aria-label={label}
          data-browser-extensions-trigger
          onClick={() => {
            void openDashboard();
          }}
        />
      }
      label={label}
    >
      <Puzzle />
    </SharedTooltipTrigger>
  );
}
