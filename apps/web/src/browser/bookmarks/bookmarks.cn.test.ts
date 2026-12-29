// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { DesktopPreviewOverlay } from "~/previewStateStore";

const mocks = vi.hoisted(() => ({
  fetchBrowserBookmarks: vi.fn(),
  saveBrowserBookmarks: vi.fn(),
  toastAdd: vi.fn(),
  resolveBookmarksEnv: "env-main" as EnvironmentId | null,
}));

vi.mock(import("./bookmarksClient.cn"), async (original) => ({
  ...(await original()),
  fetchBrowserBookmarks: mocks.fetchBrowserBookmarks as never,
  saveBrowserBookmarks: mocks.saveBrowserBookmarks as never,
}));

vi.mock(import("~/components/ui/toast"), () => ({
  toastManager: { add: mocks.toastAdd } as never,
}));

vi.mock(import("~/state/primaryEnvironment"), async (original) => ({
  ...(await original()),
  localEnvironmentIdAtom: {
    get: () => mocks.resolveBookmarksEnv,
  } as never,
}));

vi.mock(import("~/rpc/atomRegistry"), () => ({
  appAtomRegistry: {
    get: (atom: { get?: () => unknown }) => (typeof atom?.get === "function" ? atom.get() : null),
    subscribe: () => () => undefined,
  } as never,
}));

vi.mock(import("~/state/session"), () => ({
  readPreparedConnection: (() =>
    mocks.resolveBookmarksEnv ? { httpBaseUrl: "http://local" } : null) as never,
}));

import {
  bookmarkMatchesUrl,
  DEFAULT_BROWSER_BOOKMARKS,
  deriveBookmarkTitle,
  findBookmarkForUrl,
  findBookmarkTab,
  hostsForUrl,
  isXBookmark,
  normalizeBookmarkUrl,
  parseBookmarkHostsInput,
  type BrowserBookmark,
} from "./bookmarkLogic.cn";
import { useBrowserBookmarksStore } from "./bookmarksStore.cn";

const X_BOOKMARK: BrowserBookmark = DEFAULT_BROWSER_BOOKMARKS[0]!;
const GITHUB_BOOKMARK: BrowserBookmark = {
  id: "gh",
  title: "GitHub",
  url: "https://github.com/t3tools",
  hosts: ["github.com"],
  pinToSidebar: true,
};

const session = (url: string | null) =>
  ({
    navStatus: url === null ? { _tag: "Idle" } : { _tag: "Success", url, title: "" },
  }) as unknown as PreviewSessionSnapshot;

const overlay = (url: string) =>
  ({ navStatus: { _tag: "Success", url, title: "" } }) as unknown as DesktopPreviewOverlay;

describe("bookmarkLogic.cn", () => {
  it("accepts only http(s) URLs up to 2048 chars", () => {
    expect(normalizeBookmarkUrl(" https://example.com ")).toBe("https://example.com/");
    expect(normalizeBookmarkUrl("http://localhost:3000/app")).toBe("http://localhost:3000/app");
    expect(normalizeBookmarkUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeBookmarkUrl("file:///etc/hosts")).toBeNull();
    expect(normalizeBookmarkUrl("ftp://example.com/a")).toBeNull();
    expect(normalizeBookmarkUrl("")).toBeNull();
    expect(normalizeBookmarkUrl(`https://example.com/${"a".repeat(2040)}`)).toBeNull();
  });

  it("extracts and normalizes hosts and rejects invalid host tokens", () => {
    expect(hostsForUrl("https://Docs.Example.com/guide")).toEqual(["docs.example.com"]);
    expect(hostsForUrl("not-a-url")).toEqual([]);
    expect(parseBookmarkHostsInput("", "https://Docs.Example.com/guide")).toEqual([
      "docs.example.com",
    ]);
    expect(parseBookmarkHostsInput(" X.COM, twitter.com , x.com ", "https://x.com/home")).toEqual([
      "x.com",
      "twitter.com",
    ]);
    expect(parseBookmarkHostsInput("https://x.com", "https://x.com/home")).toBeNull();
    expect(parseBookmarkHostsInput("*.x.com", "https://x.com/home")).toBeNull();
    expect(parseBookmarkHostsInput("bad host", "https://x.com/home")).toBeNull();
  });

  it("matches exact page URLs (ignoring trailing slash) without matching unrelated paths on the same host", () => {
    expect(bookmarkMatchesUrl(X_BOOKMARK, "https://X.COM/home/")).toBe(true);
    expect(bookmarkMatchesUrl(X_BOOKMARK, "https://x.com/explore")).toBe(false);
    expect(
      findBookmarkForUrl([X_BOOKMARK, GITHUB_BOOKMARK], "https://github.com/t3tools/"),
    ).toEqual(GITHUB_BOOKMARK);
    expect(
      findBookmarkForUrl([X_BOOKMARK, GITHUB_BOOKMARK], "https://github.com/other"),
    ).toBeNull();
  });

  it("identifies x.com and twitter.com hosts without misclassifying unrelated domains", () => {
    expect(isXBookmark(X_BOOKMARK)).toBe(true);
    expect(
      isXBookmark({ url: "https://mobile.twitter.com/home", hosts: ["mobile.twitter.com"] }),
    ).toBe(true);
    expect(isXBookmark(GITHUB_BOOKMARK)).toBe(false);
    expect(isXBookmark({ url: "https://notx.com/", hosts: ["notx.com"] })).toBe(false);
    expect(isXBookmark({ url: "https://x.com.evil.example/", hosts: ["x.com.evil.example"] })).toBe(
      false,
    );
  });

  it("derives clean titles with fallback to host", () => {
    expect(deriveBookmarkTitle("  My Page  ", "https://example.com")).toBe("My Page");
    expect(deriveBookmarkTitle("   ", "https://docs.example.com/a")).toBe("docs.example.com");
  });

  it("finds matching open tabs preferring active tab and desktop live URL over stale snapshot", () => {
    const preview = {
      activeTabId: "b",
      sessions: {
        a: session("https://x.com/home"),
        b: session("https://x.com/explore"),
      },
      desktopByTabId: {},
    };
    expect(findBookmarkTab(preview, X_BOOKMARK)).toBe("b");

    expect(
      findBookmarkTab(
        {
          activeTabId: null,
          sessions: { a: session("https://example.com/") },
          desktopByTabId: { a: overlay("https://x.com/home") },
        },
        X_BOOKMARK,
      ),
    ).toBe("a");

    expect(
      findBookmarkTab(
        {
          activeTabId: null,
          sessions: { a: session("https://x.com/home") },
          desktopByTabId: { a: overlay("https://example.com/") },
        },
        X_BOOKMARK,
      ),
    ).toBeNull();
  });

  it("keeps same-site bookmarks and tabs of different accounts apart", () => {
    const second: BrowserBookmark = { ...X_BOOKMARK, id: "x-2", profileId: "profile-x2" };
    const preview = {
      activeTabId: "main",
      sessions: {
        main: session("https://x.com/home"),
        alt: {
          ...session("https://x.com/home"),
          profileId: "profile-x2",
        } as PreviewSessionSnapshot,
      },
      desktopByTabId: {},
    };
    expect(findBookmarkTab(preview, X_BOOKMARK)).toBe("main");
    expect(findBookmarkTab(preview, second)).toBe("alt");
    // A bookmark without its own account opens in whatever new tabs default to.
    expect(findBookmarkTab(preview, X_BOOKMARK, "profile-x2")).toBe("alt");
    const both = [X_BOOKMARK, second];
    const account = (profileId: string) => ({ profileId, defaultProfileId: "default" });
    expect(findBookmarkForUrl(both, "https://x.com/home", account("default"))).toEqual(X_BOOKMARK);
    expect(findBookmarkForUrl(both, "https://x.com/home", account("profile-x2"))).toEqual(second);
    expect(findBookmarkForUrl(both, "https://x.com/home", account("profile-x3"))).toBeNull();
  });
});

describe("useBrowserBookmarksStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveBookmarksEnv = EnvironmentId.make("env-main");
    useBrowserBookmarksStore.getState().resetForTest();
  });

  it("loads once from the target environment and caches result", async () => {
    mocks.fetchBrowserBookmarks.mockResolvedValue({
      ok: true,
      payload: { version: 1, items: [X_BOOKMARK], degraded: true },
    });

    await useBrowserBookmarksStore.getState().ensureLoaded();
    await useBrowserBookmarksStore.getState().ensureLoaded();

    expect(mocks.fetchBrowserBookmarks).toHaveBeenCalledTimes(1);
    const state = useBrowserBookmarksStore.getState();
    expect(state.loaded).toBe(true);
    expect(state.degraded).toBe(true);
    expect(state.items).toEqual([X_BOOKMARK]);
  });

  it("updates optimistically on save and rolls back with toast on failure", async () => {
    mocks.fetchBrowserBookmarks.mockResolvedValue({
      ok: true,
      payload: { version: 1, items: [X_BOOKMARK], degraded: false },
    });
    await useBrowserBookmarksStore.getState().ensureLoaded();

    mocks.saveBrowserBookmarks.mockResolvedValueOnce({
      ok: true,
      payload: { version: 1, items: [X_BOOKMARK, GITHUB_BOOKMARK], degraded: false },
    });
    const added = await useBrowserBookmarksStore.getState().addBookmark(GITHUB_BOOKMARK);
    expect(added).toBe(true);
    expect(useBrowserBookmarksStore.getState().items).toEqual([X_BOOKMARK, GITHUB_BOOKMARK]);

    mocks.saveBrowserBookmarks.mockResolvedValueOnce({
      ok: false,
      message: "保存失败（400）",
    });
    const removed = await useBrowserBookmarksStore.getState().removeBookmark("gh");
    expect(removed).toBe(false);
    expect(useBrowserBookmarksStore.getState().items).toEqual([X_BOOKMARK, GITHUB_BOOKMARK]);
    expect(mocks.toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        title: "Could not save bookmarks",
        description: "保存失败（400）",
      }),
    );
  });

  it("toggles URL bookmark via star action", async () => {
    mocks.fetchBrowserBookmarks.mockResolvedValue({
      ok: true,
      payload: { version: 1, items: [X_BOOKMARK], degraded: false },
    });
    await useBrowserBookmarksStore.getState().ensureLoaded();

    mocks.saveBrowserBookmarks.mockImplementation(async (_env, items) => ({
      ok: true,
      payload: { version: 1, items, degraded: false },
    }));

    const starOn = await useBrowserBookmarksStore.getState().toggleUrlBookmark({
      url: "https://github.com/t3tools",
      title: "GitHub T3",
    });
    expect(starOn).toEqual({ ok: true, bookmarked: true, title: "GitHub T3" });
    expect(useBrowserBookmarksStore.getState().items).toHaveLength(2);

    const starOff = await useBrowserBookmarksStore.getState().toggleUrlBookmark({
      url: "https://github.com/t3tools/",
      title: "GitHub T3",
    });
    expect(starOff).toEqual({ ok: true, bookmarked: false, title: "GitHub T3" });
    expect(useBrowserBookmarksStore.getState().items).toEqual([X_BOOKMARK]);
  });
});
