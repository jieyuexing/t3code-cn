import { describe, expect, it } from "vite-plus/test";

import type { ThreadRightPanelState } from "~/rightPanelStore";

import {
  appendPromptText,
  isBrowserModeActive,
  listQuotableTabs,
  pickMostRecentThread,
} from "./browserMode.logic.cn";

const panel = (overrides: Partial<ThreadRightPanelState>): ThreadRightPanelState => ({
  isOpen: true,
  activeSurfaceId: "browser:tab-1",
  surfaces: [{ id: "browser:tab-1", kind: "preview", resourceId: "tab-1" }],
  maximized: true,
  ...overrides,
});

describe("browser mode logic", () => {
  it("is active only for an open, maximized panel showing a browser tab", () => {
    expect(isBrowserModeActive(panel({}))).toBe(true);
    expect(isBrowserModeActive(panel({ isOpen: false }))).toBe(false);
    const { maximized: _maximized, ...notMaximized } = panel({});
    expect(isBrowserModeActive(notMaximized)).toBe(false);
    expect(
      isBrowserModeActive(
        panel({ activeSurfaceId: "diff", surfaces: [{ id: "diff", kind: "diff" } as never] }),
      ),
    ).toBe(false);
  });

  it("appends a preset after typed text and never replaces it", () => {
    expect(appendPromptText("", "总结")).toBe("总结");
    expect(appendPromptText("  \n", "总结")).toBe("总结");
    expect(appendPromptText("看看这个  \n", "总结")).toBe("看看这个\n\n总结");
  });

  it("quotes web tabs with the active one first, capped", () => {
    const tabs = ["a", "b", "c", "d", "e", "f", "g"].map((tabId) => ({
      tabId,
      url: tabId === "c" ? "about:blank" : `https://${tabId}.example/`,
      title: null,
    }));
    expect(listQuotableTabs(tabs, "e").map((tab) => tab.tabId)).toEqual(["e", "a", "b", "d", "f"]);
  });

  it("picks the most recently updated thread", () => {
    expect(pickMostRecentThread([])).toBeNull();
    expect(
      pickMostRecentThread([
        { id: 1, updatedAt: "2026-12-01T00:00:00Z" },
        { id: 2, updatedAt: "2026-12-08T00:00:00Z" },
        { id: 3, updatedAt: "2026-12-08T00:00:00Z" },
      ])?.id,
    ).toBe(2);
  });
});
