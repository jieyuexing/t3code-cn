import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";

import {
  bookmarkMatchesUrl,
  bookmarkProfileId,
  findBookmarkTab,
  type BrowserBookmark,
} from "~/browser/bookmarks/bookmarkLogic.cn";
import { isHiddenFromPanel } from "~/components/preview/agentOpenedPreviews";
import { previewNavStatus, type ThreadPreviewState } from "~/previewStateStore";

export const JIRA_APP_KEY = "jira";
const siteAppKey = (bookmarkId: string) => `site:${bookmarkId}`;

/**
 * An icon at the bottom of the app rail: a pinned bookmark, or an app T3 draws itself inside a
 * browser tab. Only the latter may read T3 data, and no address can turn a site into one.
 */
export type WebApp =
  | { readonly key: string; readonly kind: "site"; readonly bookmark: BrowserBookmark }
  | { readonly key: typeof JIRA_APP_KEY; readonly kind: "jira" };

/** Where Jira sits among the sites: ahead of `before`, or last when that bookmark is gone. */
export interface JiraPlacement {
  readonly pinned: boolean;
  readonly before: string | null;
}

const siteApp = (bookmark: BrowserBookmark): WebApp => ({
  key: siteAppKey(bookmark.id),
  kind: "site",
  bookmark,
});

/** Every app that may hold a tab, unpinned ones included, so no other app takes theirs over. */
export function listTabOwners(bookmarks: ReadonlyArray<BrowserBookmark>): ReadonlyArray<WebApp> {
  return [...bookmarks.map(siteApp), { key: JIRA_APP_KEY, kind: "jira" }];
}

export function listWebApps(
  bookmarks: ReadonlyArray<BrowserBookmark>,
  jira: JiraPlacement & { readonly available: boolean },
): ReadonlyArray<WebApp> {
  const apps: Array<WebApp> = bookmarks
    .filter((bookmark) => bookmark.pinToSidebar === true)
    .map(siteApp);
  if (!jira.available || !jira.pinned) return apps;
  // Counted over every bookmark, so unpinning the one Jira stood before does not move Jira.
  const anchor = bookmarks.findIndex((bookmark) => siteAppKey(bookmark.id) === jira.before);
  const next =
    anchor < 0
      ? undefined
      : bookmarks.slice(anchor).find((bookmark) => bookmark.pinToSidebar === true);
  const at = next === undefined ? -1 : apps.findIndex((app) => app.key === siteAppKey(next.id));
  apps.splice(at < 0 ? apps.length : at, 0, { key: JIRA_APP_KEY, kind: "jira" });
  return apps;
}

/** The new order after dragging `fromKey` onto `toKey`, or `null` when nothing moves. */
export function moveWebApp(
  apps: ReadonlyArray<WebApp>,
  fromKey: string,
  toKey: string,
): {
  readonly bookmarkIds: ReadonlyArray<string> | null;
  /** Set when Jira is on the rail, whether or not it was the one dragged. */
  readonly jiraBefore?: string | null;
} | null {
  const from = apps.findIndex((app) => app.key === fromKey);
  const to = apps.findIndex((app) => app.key === toKey);
  const moved = apps[from];
  if (moved === undefined || to < 0 || from === to) return null;
  const next = apps.filter((_, index) => index !== from);
  next.splice(to, 0, moved);
  const ids = (list: ReadonlyArray<WebApp>) =>
    list.flatMap((app) => (app.kind === "site" ? [app.bookmark.id] : []));
  const bookmarkIds = ids(next);
  const changed = ids(apps).some((id, index) => id !== bookmarkIds[index]);
  const jiraAt = next.findIndex((app) => app.kind === "jira");
  return {
    bookmarkIds: changed ? bookmarkIds : null,
    ...(jiraAt < 0 ? {} : { jiraBefore: next[jiraAt + 1]?.key ?? null }),
  };
}

/** The tab an app opened or was given, remembered so a click returns to it as it was left. */
export interface WebAppClaim {
  readonly threadKey: string;
  readonly appKey: string;
  readonly tabId: string;
  /** The bookmark's address and account at the time, so an edited bookmark opens afresh. */
  readonly url: string;
  readonly profileId: string;
}

type AppPreview = Pick<
  ThreadPreviewState,
  "sessions" | "desktopByTabId" | "activeTabId" | "closingTabIds"
>;

export function webAppPageUrl(preview: AppPreview, tabId: string): string {
  const status = previewNavStatus(
    preview.sessions[tabId] ?? null,
    preview.desktopByTabId[tabId] ?? null,
  );
  return status._tag === "Idle" ? "" : status.url;
}

function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/** The sites Jira's issues live on, from the rows the feed has read. */
export function jiraHostsOf(
  entries: ReadonlyArray<{ readonly host: string; readonly url: string }>,
): ReadonlyArray<string> {
  const hosts = new Set<string>();
  for (const entry of entries) {
    for (const host of [hostnameOf(`https://${entry.host}`), hostnameOf(entry.url)]) {
      if (host !== null) hosts.add(host);
    }
  }
  return [...hosts];
}

/**
 * Which browser tab belongs to each app, never giving one tab to two of them. A site app keeps the
 * tab it claimed wherever the user took it. A pinned one otherwise adopts a tab only at its exact
 * address and account, since another page of the same site may be another app's or the user's own.
 * Jira only ever holds a tab it claimed, while that is blank or on a host known to be Jira's.
 */
export function resolveWebAppTabs(input: {
  readonly apps: ReadonlyArray<WebApp>;
  readonly preview: AppPreview;
  readonly claims: ReadonlyArray<WebAppClaim>;
  readonly threadKey: string;
  readonly defaultProfileId: string;
  readonly jiraHosts: ReadonlyArray<string>;
  readonly workspace?: boolean;
}): ReadonlyMap<string, string> {
  const { apps, preview, defaultProfileId } = input;
  const free = new Map(
    Object.entries(preview.sessions).filter(
      ([, session]) => !isHiddenFromPanel(session, preview.closingTabIds),
    ),
  );
  const tabs = new Map<string, string>();
  const give = (appKey: string, tabId: string) => {
    tabs.set(appKey, tabId);
    free.delete(tabId);
  };

  for (const app of apps) {
    const claim = input.claims.find(
      (entry) => entry.threadKey === input.threadKey && entry.appKey === app.key,
    );
    const session = claim === undefined ? undefined : free.get(claim.tabId);
    if (claim === undefined || session === undefined) continue;
    if (app.kind === "jira") {
      const url = webAppPageUrl(preview, claim.tabId);
      if (!input.workspace && url !== "" && !input.jiraHosts.includes(hostnameOf(url) ?? ""))
        continue;
    } else if (
      claim.url !== app.bookmark.url ||
      claim.profileId !== bookmarkProfileId(app.bookmark, defaultProfileId) ||
      (session.profileId ?? DEFAULT_BROWSER_PROFILE_ID) !== claim.profileId
    ) {
      continue;
    }
    give(app.key, claim.tabId);
  }

  if (input.workspace) return tabs;

  for (const app of apps) {
    if (app.kind !== "site" || app.bookmark.pinToSidebar !== true || tabs.has(app.key)) continue;
    const sessions = Object.fromEntries(
      [...free].filter(([tabId]) =>
        bookmarkMatchesUrl(app.bookmark, webAppPageUrl(preview, tabId)),
      ),
    );
    const tabId = findBookmarkTab({ ...preview, sessions }, app.bookmark, defaultProfileId);
    if (tabId !== null) give(app.key, tabId);
  }
  return tabs;
}
