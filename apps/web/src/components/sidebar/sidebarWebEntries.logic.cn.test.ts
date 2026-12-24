import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { describe, expect, it } from "vite-plus/test";

import type { BrowserBookmark } from "~/browser/bookmarks/bookmarkLogic.cn";
import type { DesktopPreviewOverlay } from "~/previewStateStore";
import {
  findBookmarkTab,
  loadsOnThisComputer,
  selectPinnedSidebarBookmarks,
} from "./sidebarWebEntries.logic.cn";

const X_BOOKMARK: BrowserBookmark = {
  id: "cn-x",
  title: "X",
  url: "https://x.com/home",
  hosts: ["x.com", "twitter.com"],
  pinToSidebar: true,
};

const DOCS_BOOKMARK: BrowserBookmark = {
  id: "docs",
  title: "Docs",
  url: "https://docs.example.com/",
  hosts: ["docs.example.com"],
  pinToSidebar: false,
};

const session = (url: string | null) =>
  ({
    navStatus: url === null ? { _tag: "Idle" } : { _tag: "Success", url, title: "" },
  }) as unknown as PreviewSessionSnapshot;

const overlay = (url: string) =>
  ({ navStatus: { _tag: "Success", url, title: "" } }) as unknown as DesktopPreviewOverlay;

const preview = (
  sessions: Record<string, string | null>,
  activeTabId: string | null = null,
  desktop: Record<string, string> = {},
) => ({
  sessions: Object.fromEntries(Object.entries(sessions).map(([id, url]) => [id, session(url)])),
  desktopByTabId: Object.fromEntries(
    Object.entries(desktop).map(([id, url]) => [id, overlay(url)]),
  ),
  activeTabId,
});

describe("loadsOnThisComputer", () => {
  it("shows the entry for the desktop's own environment, whose tabs the desktop draws", () => {
    expect(
      loadsOnThisComputer({
        isPrimaryEnvironment: true,
        serverBrowser: true,
        desktopLoadsLoopback: false,
      }),
    ).toBe(true);
  });

  it("greys it out for a remote environment whose tabs stream from its headless browser", () => {
    expect(
      loadsOnThisComputer({
        isPrimaryEnvironment: false,
        serverBrowser: true,
        desktopLoadsLoopback: false,
      }),
    ).toBe(false);
  });

  it("allows a remote environment the desktop loads through its tunnel", () => {
    expect(
      loadsOnThisComputer({
        isPrimaryEnvironment: false,
        serverBrowser: true,
        desktopLoadsLoopback: true,
      }),
    ).toBe(true);
  });
});

describe("selectPinnedSidebarBookmarks", () => {
  it("keeps only bookmarks explicitly pinned to the sidebar", () => {
    expect(selectPinnedSidebarBookmarks([X_BOOKMARK, DOCS_BOOKMARK])).toEqual([X_BOOKMARK]);
    expect(selectPinnedSidebarBookmarks([DOCS_BOOKMARK])).toEqual([]);
  });
});

describe("findBookmarkTab", () => {
  it("switches to an open X tab wherever the user browsed to", () => {
    expect(
      findBookmarkTab(
        preview({ a: "http://localhost:3000/", b: "https://x.com/jack/status/20" }),
        X_BOOKMARK,
      ),
    ).toBe("b");
    expect(findBookmarkTab(preview({ a: "https://mobile.twitter.com/home" }), X_BOOKMARK)).toBe(
      "a",
    );
  });

  it("prefers the active tab when several show X", () => {
    expect(
      findBookmarkTab(
        preview({ a: "https://x.com/home", b: "https://x.com/explore" }, "b"),
        X_BOOKMARK,
      ),
    ).toBe("b");
  });

  it("reads the desktop's live page over a stale snapshot", () => {
    expect(
      findBookmarkTab(
        preview({ a: "https://example.com/" }, null, { a: "https://x.com/home" }),
        X_BOOKMARK,
      ),
    ).toBe("a");
    expect(
      findBookmarkTab(
        preview({ a: "https://x.com/home" }, null, { a: "https://example.com/" }),
        X_BOOKMARK,
      ),
    ).toBeNull();
  });

  it("opens a new tab when only look-alike hosts or idle tabs are open", () => {
    expect(
      findBookmarkTab(
        preview({
          a: "https://notx.com/",
          b: "https://x.com.evil.example/",
          c: "https://example.com/?next=https://x.com/home",
          d: null,
        }),
        X_BOOKMARK,
      ),
    ).toBeNull();
  });

  it("ignores a desktop page whose tab is no longer open", () => {
    expect(
      findBookmarkTab(preview({}, "gone", { gone: "https://x.com/home" }), X_BOOKMARK),
    ).toBeNull();
  });
});
