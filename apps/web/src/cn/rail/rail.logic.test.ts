import { describe, expect, it } from "vite-plus/test";

import type { RightPanelSurface } from "../../rightPanelStore";
import {
  DEFAULT_RAIL_CONFIG,
  fitRailItems,
  isRailItemShowing,
  moveItem,
  railItemKey,
  resolveRailClick,
  sanitizeRailConfig,
  togglePin,
  type RailConfig,
  type RailItem,
} from "./rail.logic";

const browser: RailItem = { _tag: "builtin", id: "browser" };
const terminal: RailItem = { _tag: "builtin", id: "terminal" };
const files: RailItem = { _tag: "builtin", id: "files" };
const diff: RailItem = { _tag: "builtin", id: "diff" };
const preview = (tabId: string): RightPanelSurface => ({
  id: `browser:${tabId}`,
  kind: "preview",
  resourceId: tabId,
});
const terminalSurface = { id: "terminal:1", kind: "terminal" } as unknown as RightPanelSurface;
const diffSurface: RightPanelSurface = { id: "diff", kind: "diff" };
const panel = (
  isOpen: boolean,
  activeSurfaceId: string | null,
  ...surfaces: RightPanelSurface[]
) => ({
  isOpen,
  activeSurfaceId,
  surfaces,
});

describe("resolveRailClick", () => {
  it("opens a new tab when the thread has none of that kind", () => {
    expect(resolveRailClick(panel(true, "diff", diffSurface), terminal)).toEqual({
      _tag: "open",
    });
  });

  it("switches to the existing tab, opening the panel if it was folded", () => {
    expect(resolveRailClick(panel(false, "diff", diffSurface, terminalSurface), terminal)).toEqual({
      _tag: "activate",
      surface: terminalSurface,
    });
    expect(resolveRailClick(panel(true, "diff", diffSurface, terminalSurface), terminal)).toEqual({
      _tag: "activate",
      surface: terminalSurface,
    });
  });

  it("folds the panel when the clicked item is the one showing", () => {
    expect(resolveRailClick(panel(true, "diff", diffSurface), diff)).toEqual({
      _tag: "collapse",
    });
  });

  it("reopens a folded panel on the item that was showing when it folded", () => {
    expect(resolveRailClick(panel(false, "diff", diffSurface), diff)._tag).toBe("activate");
  });

  it("matches all preview tabs for the built-in browser item", () => {
    const tabs = panel(true, "browser:t-docs", preview("t-docs"), preview("t-plain"));
    expect(resolveRailClick(tabs, browser)).toEqual({ _tag: "collapse" });
    expect(isRailItemShowing(tabs, browser)).toBe(true);
  });
});

describe("rail config edits", () => {
  const config: RailConfig = {
    enabled: true,
    items: [browser, terminal, files, diff],
  };

  it("starts with the four common panels pinned and the rail on", () => {
    expect(DEFAULT_RAIL_CONFIG.enabled).toBe(true);
    expect(DEFAULT_RAIL_CONFIG.items.map((item) => item.id)).toEqual([
      "browser",
      "terminal",
      "files",
      "diff",
    ]);
  });

  it("strips retired needsYou, web, plugin, and duplicate entries when sanitizing", () => {
    const sanitized = sanitizeRailConfig({
      enabled: true,
      items: [
        browser,
        { _tag: "builtin", id: "needsYou" },
        { _tag: "web", id: "w1", title: "Docs", url: "https://docs.test/" },
        { _tag: "plugin", pluginId: "p", viewId: "v", title: "P" },
        terminal,
        browser,
      ],
    });
    expect(sanitized.items).toEqual([browser, terminal]);
  });

  it("pins and unpins by identity", () => {
    const unpinned = togglePin(config, terminal);
    expect(unpinned.items).not.toContainEqual(terminal);
    expect(togglePin(unpinned, terminal).items.at(-1)).toEqual(terminal);
  });

  it("reorders built-in items and ignores unknown keys", () => {
    const moved = moveItem(config, "builtin:diff", "builtin:browser");
    expect(moved.items.map((item) => item.id)).toEqual(["diff", "browser", "terminal", "files"]);
    expect(moveItem(config, "builtin:diff", "builtin:nope")).toBe(config);
  });
});

describe("fitRailItems", () => {
  const items = [browser, terminal, files, diff];
  // Details button (32) + separator (9) + 4 items * 32 + 3 gaps * 4 = 181.
  const FULL = 181;
  const keys = (list: ReadonlyArray<RailItem>) => list.map(railItemKey);

  it("shows everything when it fits, or when the height is not known yet", () => {
    expect(fitRailItems(items, FULL)).toEqual({ visible: items, hidden: [] });
    expect(fitRailItems(items, null)).toEqual({ visible: items, hidden: [] });
  });

  it("moves what does not fit from the end into the overflow, leaving room for its button", () => {
    // 1px short of FULL adds the 36px overflow row (budget 144), so 3 items (145px) no longer fit.
    const fit = fitRailItems(items, FULL - 1);
    expect(keys(fit.visible)).toEqual(keys([browser, terminal]));
    expect(keys(fit.hidden)).toEqual(keys([files, diff]));
    const five = [...items, { _tag: "builtin", id: "device" } as const];
    const fitFive = fitRailItems(five, FULL);
    expect(keys(fitFive.visible)).toEqual(keys([browser, terminal, files]));
    expect(keys(fitFive.hidden)).toEqual(keys([diff, { _tag: "builtin", id: "device" }]));
    expect(keys(fitRailItems(items, 0).visible)).toEqual([]);
  });
});
