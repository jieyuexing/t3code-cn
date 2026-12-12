import { describe, expect, it } from "vite-plus/test";

import type { RightPanelSurface } from "~/rightPanelStore";

import {
  findBookmarkSurface,
  isBrowserVerticalTabsAvailable,
  type BrowserVerticalTabsInput,
} from "./browserVerticalTabs.logic.cn";

const BROWSER: RightPanelSurface = { id: "browser:tab-1", kind: "preview", resourceId: "tab-1" };
const OTHER_BROWSER: RightPanelSurface = {
  id: "browser:tab-2",
  kind: "preview",
  resourceId: "tab-2",
};
const DIFF: RightPanelSurface = { id: "diff", kind: "diff" };

const THREAD = { environmentId: "env" as never, threadId: "thread" as never };

const browserMode: BrowserVerticalTabsInput = {
  mode: "inline",
  open: true,
  maximized: true,
  surfaces: [BROWSER, DIFF],
  activeSurfaceId: BROWSER.id,
  threadRef: THREAD,
};

describe("isBrowserVerticalTabsAvailable", () => {
  it("is on while the maximized panel holds a browser tab, whichever tab is active", () => {
    expect(isBrowserVerticalTabsAvailable(browserMode)).toBe(true);
    expect(isBrowserVerticalTabsAvailable({ ...browserMode, activeSurfaceId: DIFF.id })).toBe(true);
    expect(isBrowserVerticalTabsAvailable({ ...browserMode, maximized: false })).toBe(false);
    expect(isBrowserVerticalTabsAvailable({ ...browserMode, open: false })).toBe(false);
    expect(
      isBrowserVerticalTabsAvailable({
        ...browserMode,
        surfaces: [DIFF],
        activeSurfaceId: DIFF.id,
      }),
    ).toBe(false);
  });

  it("stays off in the sheet and on pages without a thread", () => {
    expect(isBrowserVerticalTabsAvailable({ ...browserMode, mode: "sheet" })).toBe(false);
    expect(isBrowserVerticalTabsAvailable({ ...browserMode, threadRef: null })).toBe(false);
    expect(isBrowserVerticalTabsAvailable({ ...browserMode, threadRef: undefined })).toBe(false);
  });
});

function session(tabId: string, url: string, profileId?: string) {
  return {
    threadId: "thread",
    tabId,
    navStatus: { _tag: "Success" as const, url, title: "" },
    canGoBack: false,
    canGoForward: false,
    updatedAt: "2026-12-12T00:00:00.000Z",
    ...(profileId === undefined ? {} : { profileId }),
  };
}

describe("findBookmarkSurface", () => {
  const input = {
    surfaces: [DIFF, BROWSER, OTHER_BROWSER],
    activeSurfaceId: BROWSER.id,
    desktopByTabId: {},
    sessions: {
      "tab-1": session("tab-1", "https://example.com/"),
      "tab-2": session("tab-2", "https://x.com/home"),
    },
  };
  const x = { url: "https://x.com/home", hosts: ["x.com", "twitter.com"] };

  it("returns the open tab on the bookmark's site", () => {
    expect(findBookmarkSurface(input, x, "default")).toBe(OTHER_BROWSER);
  });

  it("returns null when no open tab is on the site or the account differs", () => {
    expect(findBookmarkSurface(input, { ...x, hosts: ["github.com"] }, "default")).toBeNull();
    expect(findBookmarkSurface(input, { ...x, profileId: "work" }, "default")).toBeNull();
  });
});
