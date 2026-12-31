/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { bookmarkProfileId } from "~/browser/bookmarks/bookmarkLogic.cn";
import { useBrowserBookmarksStore } from "~/browser/bookmarks/bookmarksStore.cn";
import { useBrowserBookmarks } from "~/browser/bookmarks/useBrowserBookmarks.cn";
import {
  revealBrowserWorkspace,
  flipWorkspaceTabSetting,
} from "~/browser/workspace/browserWorkspace.cn";
import { isBrowserWorkspaceRef } from "~/browser/workspace/browserWorkspaceOwner.cn";
import { useBrowserWorkspaceStore } from "~/browser/workspace/browserWorkspaceStore.cn";
import { useBrowserDefaults } from "~/browser/browserDefaults";
import { openBrowserTab } from "~/browser/browserTab";
import { companionTabKey, useCompanionStore } from "~/browser/companion/companionStore.cn";
import { useJiraFeedStore } from "~/cn/jira/jiraFeedStore";
import { JIRA_TARGET } from "~/cn/jira/jiraTarget";
import { useEnvironmentHasIssues } from "~/cn/jira/useEnvironmentHasIssues";
import { dockFloatingPreviewInPanel } from "~/components/preview/agentOpenedPreviews";
import { openPreviewSession } from "~/components/preview/openPreviewSession";
import { toastManager } from "~/components/ui/toast";
import { setActivePreviewTab, useThreadPreviewState } from "~/previewStateStore";
import {
  startPanelOpen,
  useRightPanelStore,
  type RightPanelSurface,
  type ThreadRightPanelState,
} from "~/rightPanelStore";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";

import { jiraPlacedBefore, useWebAppStore } from "./webAppStore.cn";
import {
  listTabOwners,
  listWebApps,
  moveWebApp,
  resolveWebAppTabs,
  webAppPageUrl,
  type WebApp,
} from "./webApps.logic.cn";

/** Apps whose tab is being opened, so clicking again before it arrives opens no second one. */
const opening = new Set<string>();
const NO_HOSTS: ReadonlyArray<string> = [];

export const webAppLabel = (app: WebApp) => (app.kind === "jira" ? "Jira" : app.bookmark.title);

/**
 * The web apps at the bottom of the rail. Each one holds a tab of the one browser: a click shows
 * that tab as it was left, or opens it, and never loads anything over another tab. `owner` is the
 * thread the panel belongs to, which a pinned browser keeps apart from the thread on screen.
 */
export function useWebApps(props: {
  readonly owner: ScopedThreadRef;
  readonly panel: Pick<ThreadRightPanelState, "isOpen" | "activeSurfaceId" | "surfaces">;
  readonly onActivate: (surface: RightPanelSurface) => void;
  readonly onCollapse: () => void;
}) {
  const { owner, panel, onActivate, onCollapse } = props;
  const environmentId = owner.environmentId;
  const workspace = isBrowserWorkspaceRef(owner);
  const workspaceTabs = useBrowserWorkspaceStore((state) =>
    workspace ? state.environments[environmentId]?.tabs : undefined,
  );
  const threadKey = scopedThreadKey(owner);
  const bookmarks = useBrowserBookmarks(environmentId);
  const hasIssues = useEnvironmentHasIssues(environmentId);
  const jiraPinned = useWebAppStore((state) => state.jiraPinned);
  const jiraBefore = useWebAppStore((state) => jiraPlacedBefore(state, bookmarks.owner));
  const jiraHosts = useWebAppStore((state) => state.jiraHosts[environmentId]) ?? NO_HOSTS;
  const claims = useWebAppStore((state) => state.claims);
  const visibleFeedTabKey = useJiraFeedStore((state) => state.visibleTabKey);
  const preview = useThreadPreviewState(owner);
  const { profileId: defaultProfileId } = useBrowserDefaults();
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });

  const apps = listWebApps(bookmarks.items, {
    pinned: jiraPinned,
    before: jiraBefore,
    available: hasIssues,
  });
  const tabs = resolveWebAppTabs({
    apps: listTabOwners(bookmarks.items),
    preview,
    claims,
    threadKey,
    defaultProfileId,
    jiraHosts,
    workspace,
  });

  const claim = (app: WebApp, tabId: string) =>
    useWebAppStore.getState().claim({
      threadKey,
      appKey: app.key,
      tabId,
      url: app.kind === "site" ? app.bookmark.url : "",
      profileId: app.kind === "site" ? bookmarkProfileId(app.bookmark, defaultProfileId) : "",
    });

  const showFeed = (tabId: string) =>
    useCompanionStore
      .getState()
      .openTabWithTarget(companionTabKey(owner, tabId), JIRA_TARGET, undefined);

  const reveal = (tabId: string) => {
    if (workspace) {
      revealBrowserWorkspace(owner, tabId);
      return;
    }
    const surface = panel.surfaces.find((entry) => entry.id === `browser:${tabId}`);
    if (surface) {
      onActivate(surface);
      return;
    }
    setActivePreviewTab(owner, tabId);
    useRightPanelStore.getState().openBrowser(owner, tabId);
    dockFloatingPreviewInPanel(owner);
  };

  const openFailed = (app: WebApp, description?: string) =>
    toastManager.add({
      type: "error",
      title: `Could not open ${webAppLabel(app)}`,
      ...(description ? { description } : {}),
    });

  const launch = async (app: WebApp) => {
    if (!workspace && app.kind === "site") {
      const tabId = await openBrowserTab({
        threadRef: owner,
        url: app.bookmark.url,
        ...(app.bookmark.profileId === undefined ? {} : { profileId: app.bookmark.profileId }),
        background: false,
        openPreview,
      });
      if (tabId !== null) claim(app, tabId);
      return;
    }
    const openPanel = startPanelOpen();
    const result = await openPreviewSession({
      openPreview,
      threadRef: owner,
      restoreWorkspaceBlank: app.kind === "jira",
      ...(app.kind === "site"
        ? {
            url: app.bookmark.url,
            ...(app.bookmark.profileId === undefined ? {} : { profileId: app.bookmark.profileId }),
          }
        : {}),
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        openFailed(app, error instanceof Error ? error.message : undefined);
      }
      return;
    }
    // Claimed before the tab is shown, so its first frame is already the app.
    claim(app, result.value.tabId);
    openPanel(() => {
      if (workspace) revealBrowserWorkspace(owner, result.value.tabId);
      else useRightPanelStore.getState().openBrowser(owner, result.value.tabId);
    });
  };

  const openNew = async (app: WebApp) => {
    const pendingKey = `${threadKey}\u0000${app.key}`;
    if (opening.has(pendingKey)) return;
    opening.add(pendingKey);
    await launch(app)
      .catch((error: unknown) => {
        openFailed(app, error instanceof Error ? error.message : undefined);
      })
      .finally(() => opening.delete(pendingKey));
  };

  const onScreen = (tabId: string | undefined) =>
    tabId !== undefined && panel.isOpen && panel.activeSurfaceId === `browser:${tabId}`;

  const tabForApp = (app: WebApp) => {
    const savedClaim = workspace
      ? claims.find(
          (entry) =>
            entry.threadKey === threadKey &&
            entry.appKey === app.key &&
            (app.kind === "jira" ||
              (entry.url === app.bookmark.url &&
                entry.profileId === bookmarkProfileId(app.bookmark, defaultProfileId))),
        )
      : undefined;
    return tabs.get(app.key) ?? workspaceTabs?.find((tab) => tab.id === savedClaim?.tabId)?.id;
  };

  const click = (app: WebApp) => {
    const tabId = tabForApp(app);
    if (tabId === undefined) {
      void openNew(app);
      return;
    }
    claim(app, tabId);
    const shown = onScreen(tabId);
    if (app.kind === "jira") {
      // A narrow panel shows the list or the ticket; clicking again brings the list back.
      const listHidden =
        webAppPageUrl(preview, tabId) !== "" && visibleFeedTabKey !== companionTabKey(owner, tabId);
      const neverSetUp =
        useCompanionStore.getState().tabs[companionTabKey(owner, tabId)] === undefined;
      if (shown && listHidden) {
        showFeed(tabId);
        return;
      }
      if (!shown && neverSetUp) showFeed(tabId);
    }
    if (shown) {
      if (workspace) useRightPanelStore.getState().close(owner);
      else onCollapse();
    } else reveal(tabId);
  };

  const unpin = (app: WebApp) => {
    if (app.kind === "jira") useWebAppStore.getState().setJiraPinned(false);
    else {
      void useBrowserBookmarksStore.getState().togglePinBookmark(bookmarks.owner, app.bookmark.id);
    }
  };

  const move = (fromKey: string, toKey: string) => {
    const moved = moveWebApp(apps, fromKey, toKey);
    if (moved === null) return;
    const settleJira =
      moved.jiraBefore === undefined
        ? undefined
        : useWebAppStore.getState().placeJira(bookmarks.owner, moved.jiraBefore);
    if (moved.bookmarkIds === null) {
      settleJira?.(true);
      return;
    }
    // One order kept in two places: Jira's half stands or falls with the bookmarks' save.
    void useBrowserBookmarksStore
      .getState()
      .reorderPinned(bookmarks.owner, moved.bookmarkIds)
      .then(settleJira, () => settleJira?.(false));
  };

  return {
    apps,
    hasIssues,
    jiraPinned,
    bookmarks,
    canEdit: bookmarks.loaded,
    showing: (app: WebApp) => onScreen(tabForApp(app)),
    running: (app: WebApp) => {
      const id = tabForApp(app);
      return workspaceTabs?.find((tab) => tab.id === id)?.keepRunning ?? null;
    },
    toggleRunning: (app: WebApp) => {
      const id = tabForApp(app);
      if (workspace && id) flipWorkspaceTabSetting(owner, id, "keepRunning");
    },
    click,
    unpin,
    move,
  };
}

export type WebApps = ReturnType<typeof useWebApps>;
