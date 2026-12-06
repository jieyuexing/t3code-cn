import type { PreviewSessionSnapshot } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { DesktopPreviewOverlay } from "~/previewStateStore";
import { findEntryTab, loadsOnThisComputer, X_WEB_ENTRY } from "./sidebarWebEntries.logic.cn";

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

describe("findEntryTab", () => {
  it("switches to an open X tab wherever the user browsed to", () => {
    expect(
      findEntryTab(
        preview({ a: "http://localhost:3000/", b: "https://x.com/jack/status/20" }),
        X_WEB_ENTRY,
      ),
    ).toBe("b");
    expect(findEntryTab(preview({ a: "https://mobile.twitter.com/home" }), X_WEB_ENTRY)).toBe("a");
  });

  it("prefers the active tab when several show X", () => {
    expect(
      findEntryTab(
        preview({ a: "https://x.com/home", b: "https://x.com/explore" }, "b"),
        X_WEB_ENTRY,
      ),
    ).toBe("b");
  });

  it("reads the desktop's live page over a stale snapshot", () => {
    expect(
      findEntryTab(
        preview({ a: "https://example.com/" }, null, { a: "https://x.com/home" }),
        X_WEB_ENTRY,
      ),
    ).toBe("a");
    expect(
      findEntryTab(
        preview({ a: "https://x.com/home" }, null, { a: "https://example.com/" }),
        X_WEB_ENTRY,
      ),
    ).toBeNull();
  });

  it("opens a new tab when only look-alike hosts or idle tabs are open", () => {
    expect(
      findEntryTab(
        preview({
          a: "https://notx.com/",
          b: "https://x.com.evil.example/",
          c: "https://example.com/?next=https://x.com/home",
          d: null,
        }),
        X_WEB_ENTRY,
      ),
    ).toBeNull();
  });

  it("ignores a desktop page whose tab is no longer open", () => {
    expect(
      findEntryTab(preview({}, "gone", { gone: "https://x.com/home" }), X_WEB_ENTRY),
    ).toBeNull();
  });
});
