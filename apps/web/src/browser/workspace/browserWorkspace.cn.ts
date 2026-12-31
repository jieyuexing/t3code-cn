import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { FILL_PREVIEW_VIEWPORT, type PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { normalizePreviewUrl } from "@t3tools/shared/preview";
import { isElectron } from "~/env";
import { randomUUID } from "~/lib/utils";
import {
  applyPreviewDesktopState,
  clearThreadPreviewState,
  readThreadPreviewState,
  isPreviewSupportedInRuntime,
  removeWorkspacePreviewSession,
  setActivePreviewTab,
  updatePreviewServerSnapshot,
} from "~/previewStateStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";

import { resolveBrowserDefaults } from "../browserDefaults";
import { browserWorkspaceRef, isBrowserWorkspaceRef } from "./browserWorkspaceOwner.cn";
import {
  EMPTY_WORKSPACE,
  restorableWorkspaceUrl,
  useBrowserWorkspaceStore,
  type WorkspaceTab,
} from "./browserWorkspaceStore.cn";

export function useBrowserWorkspaceAvailable(environmentId: EnvironmentId | null): boolean {
  const local = useAtomValue(localEnvironmentIdAtom);
  const allowed = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  return (
    isElectron &&
    isPreviewSupportedInRuntime() &&
    environmentId !== null &&
    environmentId === local &&
    allowed
  );
}

export function canOperateBrowserWorkspace(ref: ScopedThreadRef): boolean {
  return (
    isElectron &&
    isPreviewSupportedInRuntime() &&
    ref.environmentId === appAtomRegistry.get(localEnvironmentIdAtom) &&
    readEnvironmentScope(ref.environmentId, AuthPreviewOperateScope)
  );
}

const workspace = (ref: ScopedThreadRef) =>
  useBrowserWorkspaceStore.getState().environments[ref.environmentId] ?? EMPTY_WORKSPACE;

function updateTab(
  ref: ScopedThreadRef,
  tabId: string,
  change: (tab: WorkspaceTab) => WorkspaceTab,
) {
  useBrowserWorkspaceStore.getState().update(ref.environmentId, (layout) => {
    const index = layout.tabs.findIndex((tab) => tab.id === tabId);
    if (index < 0) return layout;
    const tab = layout.tabs[index]!;
    const next = change(tab);
    return next === tab ? layout : { ...layout, tabs: layout.tabs.toSpliced(index, 1, next) };
  });
}

const activeRestores = new Set<EnvironmentId>();

function makeSnapshot(
  ref: ScopedThreadRef,
  tab: WorkspaceTab,
  url: string | null,
  viewport: PreviewSessionSnapshot["viewport"] = FILL_PREVIEW_VIEWPORT,
): PreviewSessionSnapshot {
  return {
    threadId: ref.threadId,
    tabId: tab.id,
    profileId: tab.profileId,
    ...(viewport ? { viewport } : {}),
    runtime: "desktop",
    navStatus: url === null ? { _tag: "Idle" } : { _tag: "Success", url, title: "" },
    canGoBack: false,
    canGoForward: false,
    updatedAt: new Date().toISOString(),
  };
}

/** 把恢复清单投到现有面板和标签索引。未选中的网页没有 Electron 实例。 */
function ensureWorkspace(ref: ScopedThreadRef): void {
  const panel = useRightPanelStore.getState();
  if (panel.byThreadKey[scopedThreadKey(ref)]) return;
  const layout = workspace(ref);
  activeRestores.add(ref.environmentId);
  try {
    for (const tab of layout.tabs) {
      updatePreviewServerSnapshot(ref, makeSnapshot(ref, tab, tab.url));
    }
    panel.reconcileBrowserSurfaces(
      ref,
      layout.tabs.map((tab) => tab.id),
    );
    if (layout.selected) {
      panel.openBrowser(ref, layout.selected);
      panel.close(ref);
      setActivePreviewTab(ref, layout.selected);
    }
  } finally {
    activeRestores.delete(ref.environmentId);
  }
}

export function revealBrowserWorkspace(ref: ScopedThreadRef, tabId?: string): boolean {
  if (!isBrowserWorkspaceRef(ref) || !canOperateBrowserWorkspace(ref)) return false;
  ensureWorkspace(ref);
  const layout = workspace(ref);
  const id = tabId ?? layout.selected;
  if (!id || !layout.tabs.some((tab) => tab.id === id)) return false;
  updateTab(ref, id, (tab) => (tab.loaded ? tab : { ...tab, loaded: true }));
  setActivePreviewTab(ref, id);
  useRightPanelStore.getState().openBrowser(ref, id);
  return true;
}

export async function openWorkspaceTab(input: {
  readonly ref: ScopedThreadRef;
  readonly url?: string;
  readonly profileId?: string;
  readonly viewport?: PreviewSessionSnapshot["viewport"];
  readonly background?: boolean;
  readonly restoreBlank?: boolean;
}) {
  const { ref } = input;
  const defaults = await resolveBrowserDefaults();
  if (!isBrowserWorkspaceRef(ref) || !canOperateBrowserWorkspace(ref)) {
    throw new Error("Browser workspace is unavailable.");
  }
  ensureWorkspace(ref);
  const profileId = input.profileId ?? defaults.profileId;
  const liveUrl = input.url === undefined ? null : normalizePreviewUrl(input.url);
  const tab: WorkspaceTab = {
    id: randomUUID(),
    profileId,
    url: liveUrl === null ? null : restorableWorkspaceUrl(liveUrl),
    loaded: !input.background,
    pinned: false,
    keepRunning: false,
    restoreBlank: input.restoreBlank === true,
  };
  // 新开的后台页先按需持有地址。尚不能安全恢复的页面仍按普通方式创建实例。
  const initialTab = liveUrl !== null && tab.url === null ? { ...tab, loaded: true } : tab;
  useBrowserWorkspaceStore.getState().update(ref.environmentId, (layout) => ({
    tabs: [...layout.tabs, initialTab],
    selected: layout.selected ?? tab.id,
  }));
  const snapshot = makeSnapshot(ref, tab, liveUrl, input.viewport ?? defaults.viewport);
  updatePreviewServerSnapshot(ref, snapshot);
  const panels = useRightPanelStore.getState();
  panels.reconcileBrowserSurfaces(
    ref,
    workspace(ref).tabs.map((entry) => entry.id),
  );
  if (!input.background) revealBrowserWorkspace(ref, tab.id);
  return snapshot;
}

export function closeWorkspaceTab(ref: ScopedThreadRef, tabId: string): void {
  useBrowserWorkspaceStore.getState().update(ref.environmentId, (layout) => ({
    tabs: layout.tabs.filter((tab) => tab.id !== tabId),
    selected: layout.selected === tabId ? null : layout.selected,
  }));
  removeWorkspacePreviewSession(ref, tabId);
}

export function discardDeniedBrowserWorkspace(environmentId: EnvironmentId): void {
  const ref = browserWorkspaceRef(environmentId);
  useBrowserWorkspaceStore.getState().update(environmentId, () => EMPTY_WORKSPACE);
  useRightPanelStore.getState().removeThread(ref);
  clearThreadPreviewState(ref);
}

export function setWorkspaceTabUrl(ref: ScopedThreadRef, tabId: string, rawUrl: string) {
  const url = restorableWorkspaceUrl(rawUrl);
  if (url === null) return;
  updateTab(ref, tabId, (tab) => (tab.url === url ? tab : { ...tab, url }));
}

export function flipWorkspaceTabSetting(
  ref: ScopedThreadRef,
  tabId: string,
  field: "pinned" | "keepRunning",
) {
  updateTab(ref, tabId, (tab) => ({ ...tab, [field]: !tab[field] }));
}

export function sleepWorkspaceTab(ref: ScopedThreadRef, tabId: string): void {
  const tab = workspace(ref).tabs.find((entry) => entry.id === tabId);
  const snapshot = readThreadPreviewState(ref).sessions[tabId];
  if (!tab?.loaded || tab.url === null || !snapshot || tab.keepRunning) return;
  updateTab(ref, tabId, (entry) => ({ ...entry, loaded: false }));
  applyPreviewDesktopState(ref, tabId, null);
  updatePreviewServerSnapshot(ref, makeSnapshot(ref, tab, tab.url, snapshot.viewport));
}

/** 面板仍负责选择、移动和关闭。按其顺序写回独立工作区，不把会话面板写进去。 */
export function startBrowserWorkspace(): () => void {
  return useRightPanelStore.subscribe((next, previous) => {
    if (next.byThreadKey === previous.byThreadKey) return;
    for (const [threadKey, panel] of Object.entries(next.byThreadKey)) {
      if (panel === previous.byThreadKey[threadKey]) continue;
      const ref = parseScopedThreadKey(threadKey);
      if (!ref || !isBrowserWorkspaceRef(ref) || activeRestores.has(ref.environmentId)) continue;
      useBrowserWorkspaceStore.getState().update(ref.environmentId, (layout) => {
        const byId = new Map(layout.tabs.map((tab) => [tab.id, tab]));
        const tabs = panel.surfaces.flatMap((surface) => {
          const tab =
            surface.kind === "preview" && surface.resourceId ? byId.get(surface.resourceId) : null;
          if (!tab) return [];
          return [
            panel.isOpen && panel.activeSurfaceId === surface.id && !tab.loaded
              ? { ...tab, loaded: true }
              : tab,
          ];
        });
        const selected =
          tabs.find((tab) => panel.activeSurfaceId === `browser:${tab.id}`)?.id ??
          tabs[0]?.id ??
          null;
        if (
          selected === layout.selected &&
          tabs.length === layout.tabs.length &&
          tabs.every((tab, index) => tab === layout.tabs[index])
        )
          return layout;
        return { tabs, selected };
      });
    }
  });
}
