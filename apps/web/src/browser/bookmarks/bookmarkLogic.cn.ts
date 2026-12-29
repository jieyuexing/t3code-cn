import type { M } from "gt-react";
import { msg } from "gt-react";
import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { ThreadPreviewState } from "~/previewStateStore";

export const BROWSER_BOOKMARKS_HUB_BASE_PATH = "/api/cn";
export const MAX_BOOKMARK_TITLE_CHARS = 60;
const MAX_BOOKMARK_URL_CHARS = 2048;

export interface BrowserBookmark {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly hosts: ReadonlyArray<string>;
  readonly profileId?: string | undefined;
  readonly pinToSidebar?: boolean | undefined;
}

export interface BrowserBookmarksPayload {
  readonly version: 1;
  readonly items: ReadonlyArray<BrowserBookmark>;
  readonly degraded: boolean;
}

export const DEFAULT_BROWSER_BOOKMARKS: ReadonlyArray<BrowserBookmark> = [
  {
    id: "cn-x",
    title: "X",
    url: "https://x.com/home",
    hosts: ["x.com", "twitter.com"],
    pinToSidebar: true,
  },
];

const isAsciiControl = (value: string): boolean => /[\u0000-\u001f\u007f]/.test(value);

export function normalizeBookmarkUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_BOOKMARK_URL_CHARS) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.hostname.trim().length === 0) return null;
  return parsed.href.length <= MAX_BOOKMARK_URL_CHARS ? parsed.href : null;
}

function normalizeBookmarkHost(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase().replace(/\.+$/, "");
  if (trimmed.length === 0 || trimmed.length > 253) return null;
  if (
    /[\s/?#@*\\]/.test(trimmed) ||
    isAsciiControl(trimmed) ||
    (trimmed.includes(":") && !(trimmed.startsWith("[") && trimmed.endsWith("]")))
  ) {
    return null;
  }
  try {
    const parsed = new URL(`https://${trimmed}`);
    return parsed.hostname.toLowerCase() === trimmed ? trimmed : null;
  } catch {
    return null;
  }
}

export function hostsForUrl(url: string): ReadonlyArray<string> {
  const normalized = normalizeBookmarkUrl(url);
  if (normalized === null) return [];
  const host = normalizeBookmarkHost(new URL(normalized).hostname);
  return host === null ? [] : [host];
}

export function normalizeBookmarkHosts(
  hosts: ReadonlyArray<string>,
  fallbackUrl: string,
): ReadonlyArray<string> | null {
  const seen = new Set<string>();
  const normalized: Array<string> = [];
  for (const raw of hosts) {
    const host = normalizeBookmarkHost(raw);
    if (host === null) return null;
    if (!seen.has(host)) {
      seen.add(host);
      normalized.push(host);
    }
  }
  return normalized.length > 0 ? normalized : hostsForUrl(fallbackUrl);
}

export function parseBookmarkHostsInput(
  raw: string,
  fallbackUrl: string,
): ReadonlyArray<string> | null {
  const tokens = raw
    .split(/[,，\r\n]+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
  if (tokens.length === 0) return hostsForUrl(fallbackUrl);
  return normalizeBookmarkHosts(tokens, fallbackUrl);
}

function canonicalBookmarkUrlKey(raw: string): string | null {
  const normalized = normalizeBookmarkUrl(raw);
  if (normalized === null) return null;
  const parsed = new URL(normalized);
  const path = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") || "/" : "/";
  return `${parsed.origin}${path}${parsed.search}${parsed.hash}`;
}

export function bookmarkMatchesUrl(bookmark: Pick<BrowserBookmark, "url">, url: string): boolean {
  const bookmarkKey = canonicalBookmarkUrlKey(bookmark.url);
  const targetKey = canonicalBookmarkUrlKey(url);
  return bookmarkKey !== null && targetKey !== null && bookmarkKey === targetKey;
}

/** The account a bookmark opens in: its own, else whatever new tabs default to. */
export function bookmarkProfileId(
  bookmark: Pick<BrowserBookmark, "profileId">,
  defaultProfileId: string = DEFAULT_BROWSER_PROFILE_ID,
): string {
  return bookmark.profileId ?? defaultProfileId;
}

/** With `profile`, only a bookmark for that account counts, so each account keeps its own star. */
export function findBookmarkForUrl(
  bookmarks: ReadonlyArray<BrowserBookmark>,
  url: string,
  profile?: { readonly profileId: string; readonly defaultProfileId: string },
): BrowserBookmark | null {
  return (
    bookmarks.find(
      (bookmark) =>
        bookmarkMatchesUrl(bookmark, url) &&
        (profile === undefined ||
          bookmarkProfileId(bookmark, profile.defaultProfileId) === profile.profileId),
    ) ?? null
  );
}

function hostMatches(hostname: string, host: string): boolean {
  return hostname === host || hostname.endsWith(`.${host}`);
}

function onBookmarkHosts(url: string, hosts: ReadonlyArray<string>): boolean {
  const normalized = normalizeBookmarkUrl(url);
  if (normalized === null) return false;
  const hostname = new URL(normalized).hostname.toLowerCase();
  return hosts.some((host) => hostMatches(hostname, host.toLowerCase()));
}

/** The first bookmark whose hosts cover the page's host, whichever account it opens in. */
export function findBookmarkForSite(
  bookmarks: ReadonlyArray<BrowserBookmark>,
  url: string,
): BrowserBookmark | null {
  return (
    bookmarks.find((bookmark) =>
      onBookmarkHosts(url, bookmark.hosts.length > 0 ? bookmark.hosts : hostsForUrl(bookmark.url)),
    ) ?? null
  );
}

/** Matches x.com / twitter.com and their subdomains, never unrelated look-alike domains. */
export function isXBookmark(bookmark: Pick<BrowserBookmark, "url" | "hosts">): boolean {
  const allHosts = new Set([
    ...bookmark.hosts.map((host) => host.toLowerCase()),
    ...hostsForUrl(bookmark.url),
  ]);
  for (const host of allHosts) {
    if (hostMatches(host, "x.com") || hostMatches(host, "twitter.com")) return true;
  }
  return false;
}

export function bookmarkDisplayHost(bookmark: Pick<BrowserBookmark, "url">): string {
  const normalized = normalizeBookmarkUrl(bookmark.url);
  if (normalized === null) return bookmark.url;
  return new URL(normalized).host;
}

export function deriveBookmarkTitle(pageTitle: string | null | undefined, url: string): string {
  const cleaned = pageTitle?.trim().replace(/[\u0000-\u001f\u007f]/g, "") ?? "";
  if (cleaned.length > 0) return cleaned.slice(0, MAX_BOOKMARK_TITLE_CHARS);
  const host = hostsForUrl(url)[0] ?? "网页书签";
  return host.slice(0, MAX_BOOKMARK_TITLE_CHARS);
}

/**
 * The open tab showing the bookmark's site in the bookmark's account, the active one first; the
 * desktop's live page wins over the last snapshot.
 */
export function findBookmarkTab(
  preview: Pick<ThreadPreviewState, "sessions" | "desktopByTabId" | "activeTabId">,
  bookmark: Pick<BrowserBookmark, "url" | "hosts" | "profileId">,
  defaultProfileId: string = DEFAULT_BROWSER_PROFILE_ID,
): string | null {
  const wantedProfileId = bookmarkProfileId(bookmark, defaultProfileId);
  const targetHosts = bookmark.hosts.length > 0 ? bookmark.hosts : hostsForUrl(bookmark.url);
  if (targetHosts.length === 0) return null;

  const pageUrl = (tabId: string) => {
    for (const status of [
      preview.desktopByTabId[tabId]?.navStatus,
      preview.sessions[tabId]?.navStatus,
    ]) {
      if (status !== undefined && status._tag !== "Idle") return status.url;
    }
    return null;
  };

  const tabIds = Object.keys(preview.sessions);
  const ordered =
    preview.activeTabId !== null && tabIds.includes(preview.activeTabId)
      ? [preview.activeTabId, ...tabIds.filter((tabId) => tabId !== preview.activeTabId)]
      : tabIds;

  return (
    ordered.find((tabId) => {
      const url = pageUrl(tabId);
      const tabProfileId = preview.sessions[tabId]?.profileId ?? DEFAULT_BROWSER_PROFILE_ID;
      return url !== null && tabProfileId === wantedProfileId && onBookmarkHosts(url, targetHosts);
    }) ?? null
  );
}

/** Puts the pinned bookmarks in `orderedIds` order within their own slots; the rest stay put. */
export function reorderPinnedBookmarks(
  bookmarks: ReadonlyArray<BrowserBookmark>,
  orderedIds: ReadonlyArray<string>,
): ReadonlyArray<BrowserBookmark> {
  const byId = new Map(bookmarks.map((bookmark) => [bookmark.id, bookmark]));
  const ordered = orderedIds.flatMap((id) => {
    const bookmark = byId.get(id);
    return bookmark?.pinToSidebar === true ? [bookmark] : [];
  });
  const slots = new Set(ordered.map((bookmark) => bookmark.id));
  let next = 0;
  return bookmarks.map((bookmark) => (slots.has(bookmark.id) ? ordered[next++]! : bookmark));
}

const BookmarkSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  url: Schema.String,
  hosts: Schema.Array(Schema.String),
  profileId: Schema.optional(Schema.String),
  pinToSidebar: Schema.optional(Schema.Boolean),
});

const BookmarksPayloadSchema = Schema.Struct({
  version: Schema.Literal(1),
  items: Schema.Array(BookmarkSchema),
  degraded: Schema.optional(Schema.Boolean),
});

const decodePayload = Schema.decodeUnknownOption(BookmarksPayloadSchema);

export function parseBrowserBookmarksPayload(value: unknown): BrowserBookmarksPayload | null {
  const parsed = Option.getOrNull(decodePayload(value));
  if (parsed === null) return null;
  return {
    version: 1,
    items: parsed.items,
    degraded: parsed.degraded ?? false,
  };
}

export function browserBookmarksUrl(access: {
  readonly httpBase: string;
  readonly query: Readonly<Record<string, string>>;
}): string {
  const search = new URLSearchParams(Object.entries(access.query)).toString();
  return search.length > 0
    ? `${access.httpBase}/browser/bookmarks?${search}`
    : `${access.httpBase}/browser/bookmarks`;
}

export function bookmarksFailureMessage(
  status: number,
  resolve: M,
  serverError?: string | null,
): string {
  if (status === 401)
    return resolve(
      msg({ context: "browser bookmarks" })`Session expired. Reconnect and try again.`,
    );
  if (status === 403) return resolve(msg("This session cannot manage browser bookmarks."));
  if (status === 404)
    return resolve(msg("Update the server to use the shared browser bookmarks API."));
  if (status === 400) {
    return serverError && serverError.trim().length > 0
      ? resolve(msg`Invalid bookmark: ${{ detail: serverError.trim() }}`)
      : resolve(msg("Invalid bookmark. Check its title and URL."));
  }
  return serverError && serverError.trim().length > 0
    ? serverError.trim()
    : resolve(msg`Request failed (${{ status }}).`);
}
