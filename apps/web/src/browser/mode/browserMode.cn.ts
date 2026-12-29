import { getMessages, msg } from "gt-react";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AnyRouter } from "@tanstack/react-router";

import { activePinnedBrowserSourceForWindow } from "~/browser/pin/pinnedBrowserWindow.cn";
import { findBookmarkTab, type BrowserBookmark } from "~/browser/bookmarks/bookmarkLogic.cn";
import { getBrowserDefaults } from "~/browser/browserDefaults";
import { previewRuntimeFor } from "~/browser/previewRuntime";
import { addBrowserSurface } from "~/components/preview/addBrowserSurface";
import { dockFloatingPreviewInPanel } from "~/components/preview/agentOpenedPreviews";
import {
  getAppModalReturnThreadTarget,
  isAppModalPage,
} from "~/components/sidebar/mainAppLocation";
import { toastManager } from "~/components/ui/toast";
import { useComposerDraftStore } from "~/composerDraftStore";
import {
  createNewThreadHandler,
  readLastUsedProjectKey,
  resolveDefaultProjectRef,
} from "~/hooks/useHandleNewThread";
import { getClientSettings } from "~/hooks/useSettings";
import { openBrowserTab } from "~/browser/browserTab";
import {
  isPreviewSupportedInRuntime,
  previewThreadRefsAtom,
  readActivePreviewSessions,
  readThreadPreviewState,
  setActivePreviewTab,
} from "~/previewStateStore";
import {
  rightPanelHostRef,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { registerCommands, registerMenuAction } from "~/shortcuts/dispatcher";
import { readProjects, readThreadShell } from "~/state/entities";
import { previewEnvironment } from "~/state/preview";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { defaultProjectFallbackReadyAtom } from "~/state/projects";
import { readEnvironmentScope } from "~/state/session";
import { resolveThreadRouteTarget, type ThreadRouteTarget } from "~/threadRoutes";
import { useUiStateStore } from "~/uiStateStore";

import { isBrowserModeActive, pickMostRecentThread } from "./browserMode.logic.cn";

export const BROWSER_MODE_COMMAND = "browser.toggle";

let lastBrowserModeTarget: ThreadRouteTarget | null = null;
/**
 * The panel host browser mode maximized, kept across restarts like the maximized flag itself.
 * A panel the user maximized by hand is never recorded, so it keeps upstream's behavior.
 */
const BROWSER_MODE_HOST_KEY = "t3code-cn:browser-mode-host";

function readBrowserModeHost(): ScopedThreadRef | null {
  try {
    const key = window.localStorage.getItem(BROWSER_MODE_HOST_KEY);
    return key === null ? null : parseScopedThreadKey(key);
  } catch {
    return null;
  }
}

let browserModeHost: ScopedThreadRef | null = null;

function setBrowserModeHost(hostRef: ScopedThreadRef | null): void {
  browserModeHost = hostRef;
  try {
    if (hostRef === null) window.localStorage.removeItem(BROWSER_MODE_HOST_KEY);
    else window.localStorage.setItem(BROWSER_MODE_HOST_KEY, scopedThreadKey(hostRef));
  } catch {
    // Without storage the flag lasts until the next thread switch or restart.
  }
}

function maximizeForBrowserMode(hostRef: ScopedThreadRef): void {
  useRightPanelStore.getState().setMaximized(hostRef, true);
  setBrowserModeHost(hostRef);
}

function routeRefOf(router: AnyRouter): ScopedThreadRef | null {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  return target ? refOfTarget(target) : null;
}

/** Browser mode is a one-off view: once the route shows another thread, its panel is restored. */
function leaveBrowserModeOnThreadSwitch(router: AnyRouter): void {
  const host = browserModeHost;
  if (host === null) return;
  const routeRef = routeRefOf(router);
  if (routeRef === null) return;
  if (scopedThreadKey(rightPanelHostRef(routeRef)) === scopedThreadKey(host)) return;
  setBrowserModeHost(null);
  useRightPanelStore.getState().setMaximized(host, false);
}

function forgetRestoredBrowserMode(): void {
  const host = browserModeHost;
  if (host === null) return;
  const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, host);
  if (state.maximized !== true) setBrowserModeHost(null);
}

const openPreview = (input: Parameters<typeof previewEnvironment.open.run>[1]) =>
  runAtomCommand(appAtomRegistry, previewEnvironment.open, input, { reportFailure: false });

function refOfTarget(target: ThreadRouteTarget): ScopedThreadRef | null {
  if (target.kind === "server") return target.threadRef;
  const draft = useComposerDraftStore.getState().getDraftSession(target.draftId);
  return draft ? { environmentId: draft.environmentId, threadId: draft.threadId } : null;
}

const isLiveThread = (ref: ScopedThreadRef) => {
  const shell = readThreadShell(ref);
  return shell !== null && shell.archivedAt === null && shell.deletedAt === null;
};

/** The thread browser mode last opened in, else the latest thread that has browser tabs. */
function recentBrowserTarget(): ThreadRouteTarget | null {
  const last = lastBrowserModeTarget;
  if (last !== null) {
    const ref = refOfTarget(last);
    if (ref !== null && (last.kind === "draft" || isLiveThread(ref))) return last;
  }
  const refs = appAtomRegistry.get(previewThreadRefsAtom);
  const candidates = Object.keys(readActivePreviewSessions()).flatMap((key) => {
    const ref = refs.get(key);
    const shell = ref ? readThreadShell(ref) : null;
    return ref && shell && isLiveThread(ref) ? [{ ref, updatedAt: shell.updatedAt }] : [];
  });
  const best = pickMostRecentThread(candidates);
  return best ? { kind: "server", threadRef: best.ref } : null;
}

function defaultProjectRef() {
  const lastUsedProjectKey = readLastUsedProjectKey();
  return resolveDefaultProjectRef(
    readProjects(),
    useUiStateStore.getState().projectOrder,
    lastUsedProjectKey,
    appAtomRegistry.get(defaultProjectFallbackReadyAtom(lastUsedProjectKey)),
    selectProjectGroupingSettings(getClientSettings()),
  );
}

function navigateToTarget(router: AnyRouter, target: ThreadRouteTarget) {
  return target.kind === "server"
    ? router.navigate({
        to: "/$environmentId/$threadId",
        params: {
          environmentId: target.threadRef.environmentId,
          threadId: target.threadRef.threadId,
        },
      })
    : router.navigate({ to: "/draft/$draftId", params: { draftId: target.draftId } });
}

/** Mirrors the sidebar's rule: only tabs this desktop draws itself can hold browser mode. */
function browserModeBlockedReason(environmentId: EnvironmentId): string | null {
  const isPrimary = environmentId === appAtomRegistry.get(primaryEnvironmentIdAtom);
  if (!isPrimary && previewRuntimeFor(environmentId) !== undefined) {
    return msg(
      "This thread’s browser runs on its server. Full browser view uses the local browser.",
    );
  }
  if (!readEnvironmentScope(environmentId, AuthPreviewOperateScope)) {
    return msg("This connection cannot control the browser.");
  }
  return null;
}

async function notify(title: string, description?: string) {
  const resolve = await getMessages();
  toastManager.add({
    type: "info",
    title: resolve(title),
    ...(description ? { description: resolve(description) } : {}),
  });
}

/** Opens the thread's browser (a bookmark's tab when given) and maximizes the panel onto it. */
async function showBrowser(
  ref: ScopedThreadRef,
  bookmark: BrowserBookmark | undefined,
): Promise<void> {
  const hostRef = rightPanelHostRef(ref);
  const panels = useRightPanelStore.getState();
  const previewState = readThreadPreviewState(hostRef);
  const existingTab =
    bookmark === undefined
      ? previewState.activeTabId
      : findBookmarkTab(previewState, bookmark, getBrowserDefaults().profileId);
  if (existingTab) {
    setActivePreviewTab(hostRef, existingTab);
    panels.openBrowser(hostRef, existingTab);
    maximizeForBrowserMode(hostRef);
    dockFloatingPreviewInPanel(hostRef);
    return;
  }
  // A closed panel opens straight into maximized; an open one switches after the tab exists.
  const wasOpen = selectThreadRightPanelState(panels.byThreadKey, hostRef).isOpen;
  if (!wasOpen) maximizeForBrowserMode(hostRef);
  const failed = async (description?: string) => {
    const resolve = await getMessages();
    const store = useRightPanelStore.getState();
    if (!selectThreadRightPanelState(store.byThreadKey, hostRef).isOpen) {
      store.setMaximized(hostRef, false);
    }
    toastManager.add({
      type: "error",
      title: resolve(msg("Could not open browser")),
      ...(description ? { description } : {}),
    });
  };
  if (bookmark !== undefined) {
    try {
      await openBrowserTab({
        threadRef: ref,
        url: bookmark.url,
        ...(bookmark.profileId === undefined ? {} : { profileId: bookmark.profileId }),
        background: false,
        openPreview,
      });
    } catch (error) {
      await failed(error instanceof Error ? error.message : undefined);
      return;
    }
  } else {
    const result = await addBrowserSurface({ threadRef: ref, openPreview });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) await failed();
      else if (!wasOpen) useRightPanelStore.getState().setMaximized(hostRef, false);
      return;
    }
  }
  maximizeForBrowserMode(hostRef);
}

/**
 * The sidebar entry, command palette and shortcut all land here. On a thread already in browser
 * mode it restores the side-by-side layout; elsewhere it picks a thread and maximizes its browser.
 */
export async function toggleBrowserMode(
  router: AnyRouter,
  options: { readonly bookmark?: BrowserBookmark } = {},
): Promise<void> {
  if (!isPreviewSupportedInRuntime()) {
    await notify(
      msg("Full browser view is available on desktop only"),
      msg("Web and mobile use a browser on the server and lack full browser view."),
    );
    return;
  }
  const routeTarget = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const routeRef = routeTarget ? refOfTarget(routeTarget) : null;
  const pinnedRef = routeRef !== null ? activePinnedBrowserSourceForWindow() : null;
  if (pinnedRef !== null) {
    const blocked = browserModeBlockedReason(pinnedRef.environmentId);
    if (blocked !== null) {
      await notify(msg("Full browser view is unavailable here"), blocked);
      return;
    }
    const panels = useRightPanelStore.getState();
    if (
      options.bookmark === undefined &&
      isBrowserModeActive(selectThreadRightPanelState(panels.byThreadKey, pinnedRef))
    ) {
      panels.setMaximized(pinnedRef, false);
      return;
    }
    await showBrowser(pinnedRef, options.bookmark);
    return;
  }
  if (routeRef !== null && options.bookmark === undefined) {
    const hostRef = rightPanelHostRef(routeRef);
    const panels = useRightPanelStore.getState();
    if (isBrowserModeActive(selectThreadRightPanelState(panels.byThreadKey, hostRef))) {
      panels.setMaximized(hostRef, false);
      return;
    }
  }

  const blockedNotice = (environmentId: EnvironmentId) => {
    const blocked = browserModeBlockedReason(environmentId);
    if (blocked !== null) void notify(msg("Full browser view is unavailable here"), blocked);
    return blocked !== null;
  };

  let target = routeRef === null ? null : routeTarget;
  if (target === null) {
    const modalTarget = isAppModalPage(router.state.location.pathname)
      ? getAppModalReturnThreadTarget()
      : null;
    target = modalTarget ?? recentBrowserTarget();
    if (target !== null) {
      const candidate = refOfTarget(target);
      if (candidate !== null && blockedNotice(candidate.environmentId)) return;
      await navigateToTarget(router, target);
    } else {
      const projectRef = defaultProjectRef();
      if (projectRef === null) {
        await notify(
          msg("No projects available"),
          msg("Add a project before opening the browser."),
        );
        return;
      }
      if (blockedNotice(projectRef.environmentId)) return;
      const created = await createNewThreadHandler(router)(projectRef);
      if (created === null) return;
      target = { kind: "draft", draftId: created.draftId };
    }
  }
  const ref = refOfTarget(target);
  if (ref === null) {
    await notify(msg("No thread found for opening the browser"));
    return;
  }
  if (blockedNotice(ref.environmentId)) return;
  lastBrowserModeTarget = target;
  await showBrowser(ref, options.bookmark);
}

/** Leaves browser mode for chat on the left and the page on the right. */
export function restoreSideBySide(ref: ScopedThreadRef): void {
  useRightPanelStore.getState().setMaximized(rightPanelHostRef(ref), false);
}

/** The shortcut, also forwarded by the desktop while a browser page holds focus. */
export function installBrowserModeCommands(router: AnyRouter): () => void {
  const disposeCommand = registerCommands({
    [BROWSER_MODE_COMMAND]: (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) void toggleBrowserMode(router);
    },
  });
  const disposeMenu = registerMenuAction(BROWSER_MODE_COMMAND, () => {
    void toggleBrowserMode(router);
  });
  browserModeHost = readBrowserModeHost();
  const disposeRoute = router.subscribe("onResolved", () => leaveBrowserModeOnThreadSwitch(router));
  const disposePanels = useRightPanelStore.subscribe(forgetRestoredBrowserMode);
  return () => {
    disposeCommand();
    disposeMenu();
    disposeRoute();
    disposePanels();
  };
}
