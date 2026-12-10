/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
  type DesktopPreviewExtensionsCn,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { Download, Puzzle, Settings2 } from "lucide-react";
import { useState } from "react";

import { tunnelsEnvironmentLoopback } from "~/browser/browserTargetResolver";
import { withDesktopTab } from "~/browser/desktopTabLifetime";
import { useRendersServerTabNatively } from "~/browser/previewRuntime";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { usePreviewWebviewConfig } from "~/browser/previewWebviewConfigState";
import { openPreviewSession } from "~/components/preview/openPreviewSession";
import { previewBridge } from "~/components/preview/previewBridge";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { environmentCatalog } from "~/connection/catalog";
import { readThreadPreviewState, useThreadPreviewState } from "~/previewStateStore";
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
 * Toolbar entry for the managed Violentmonkey extension: opens its dashboard or installs/updates
 * the local haken KISS userscript in the current persistent account; disabled in incognito.
 */
export function BrowserExtensionsMenu(props: {
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string | null | undefined;
}) {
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
  const [refreshedExtensions, setRefreshedExtensions] = useState<{
    readonly key: string;
    readonly value: DesktopPreviewExtensionsCn | null;
  } | null>(null);

  if (!visible) return null;

  const stateKey = `${threadRef.environmentId}\u0000${profileId}`;
  const extensions =
    refreshedExtensions?.key === stateKey
      ? refreshedExtensions.value
      : (cachedConfig?.extensionsCn ?? null);
  const menuState = deriveBrowserExtensionsMenuState(profileId, extensions);

  const refreshConfig = () => {
    if (profileId === INCOGNITO_BROWSER_PROFILE_ID || previewBridge === null) return;
    const tunnelLoopback = tunnelsEnvironmentLoopback(
      catalog.entries.get(threadRef.environmentId)?.target,
    );
    void previewBridge
      .getPreviewConfig(threadRef.environmentId, profileId, tunnelLoopback)
      .then((next) => {
        setRefreshedExtensions({ key: stateKey, value: next.extensionsCn ?? null });
      })
      .catch(() => undefined);
  };

  const openUrlInTab = async (targetUrl: string, errorTitle: string) => {
    const bridge = previewBridge;
    if (bridge === null) return;
    const opened = await openPreviewSession({
      openPreview,
      threadRef,
      profileId,
      runtime: "desktop",
    });
    if (opened._tag === "Failure") {
      toastManager.add({ type: "error", title: errorTitle });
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

  return (
    <Menu
      onOpenChange={(open) => {
        if (open) refreshConfig();
      }}
    >
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                type="button"
                aria-label="油猴扩展 (Violentmonkey)"
                data-browser-extensions-trigger
              />
            }
          />
        }
        label="油猴扩展 (Violentmonkey)"
      >
        <Puzzle />
      </SharedTooltipTrigger>
      <MenuPopup align="end" sideOffset={6}>
        <MenuGroup>
          <MenuGroupLabel>油猴扩展 (Violentmonkey)</MenuGroupLabel>
          {menuState.isIncognito ? (
            <MenuItem disabled data-browser-extensions-incognito>
              <span>无痕模式不支持扩展</span>
            </MenuItem>
          ) : (
            <>
              <MenuItem
                data-browser-extensions-dashboard
                disabled={menuState.dashboardUrl === null}
                onClick={() => {
                  if (menuState.dashboardUrl) {
                    void openUrlInTab(menuState.dashboardUrl, "无法打开 Violentmonkey 仪表盘");
                  }
                }}
              >
                <Settings2 />
                <span>
                  {menuState.dashboardUrl
                    ? "打开 Violentmonkey 仪表盘"
                    : "打开 Violentmonkey 仪表盘（未加载）"}
                </span>
              </MenuItem>
              <MenuItem
                data-browser-extensions-install-kiss
                disabled={menuState.kissScriptUrl === null}
                onClick={() => {
                  if (menuState.kissScriptUrl) {
                    void openUrlInTab(menuState.kissScriptUrl, "无法打开 KISS 翻译脚本安装页");
                  }
                }}
              >
                <Download />
                <span>
                  {menuState.kissScriptUrl
                    ? "安装 / 更新 KISS 翻译脚本 (haken 版)"
                    : "安装 / 更新 KISS 翻译脚本 (haken 版)（脚本未构建）"}
                </span>
              </MenuItem>
              <MenuItem
                data-browser-extensions-install-x-translator
                disabled={menuState.xTranslatorScriptUrl === null}
                onClick={() => {
                  if (menuState.xTranslatorScriptUrl) {
                    void openUrlInTab(
                      menuState.xTranslatorScriptUrl,
                      "无法打开 X 原生 Grok 双语翻译脚本安装页",
                    );
                  }
                }}
              >
                <Download />
                <span>
                  {menuState.xTranslatorScriptUrl
                    ? "安装 X 原生 Grok 双语翻译脚本"
                    : "安装 X 原生 Grok 双语翻译脚本（脚本未就绪）"}
                </span>
              </MenuItem>
            </>
          )}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
