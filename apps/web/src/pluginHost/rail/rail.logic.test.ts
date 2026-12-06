import {
  DEFAULT_RAIL_CONFIG,
  railItemKey,
  type PluginHostSnapshot,
  type RailConfig,
  type RailItem,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { RightPanelSurface } from "../../rightPanelStore";
import { providerEntry } from "../testing/snapshots";
import {
  fitRailItems,
  groupRailItems,
  isRailItemShowing,
  moveItem,
  railOf,
  railPluginState,
  resolveRailClick,
  togglePin,
  type PluginAppItem,
} from "./rail.logic";
import { railIconOf } from "./railIcons";

const legacyWeb: RailItem = {
  _tag: "web",
  id: "w1",
  title: "Docs",
  url: "https://docs.test/",
};
const browser = { _tag: "builtin", id: "browser" } as const;
const terminal = { _tag: "builtin", id: "terminal" } as const;
const diff = { _tag: "builtin", id: "diff" } as const;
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
    expect(isRailItemShowing(tabs, legacyWeb)).toBe(false);
    expect(resolveRailClick(tabs, legacyWeb)).toEqual({ _tag: "open" });
  });

  it("matches a plugin app by plugin and view", () => {
    const view: RightPanelSurface = {
      id: "plugin:p:v",
      kind: "plugin",
      pluginId: "p",
      viewId: "v",
      title: "P",
    };
    const item: PluginAppItem = { _tag: "plugin", pluginId: "p" as never, viewId: "v", title: "P" };
    expect(resolveRailClick(panel(true, "plugin:p:v", view), item)._tag).toBe("collapse");
    expect(resolveRailClick(panel(true, "plugin:p:v", view), { ...item, viewId: "w" })._tag).toBe(
      "open",
    );
  });
});

describe("rail config edits", () => {
  const pluginA: PluginAppItem = {
    _tag: "plugin",
    pluginId: "p" as never,
    viewId: "v1",
    title: "A",
  };
  const pluginB: PluginAppItem = {
    _tag: "plugin",
    pluginId: "p" as never,
    viewId: "v2",
    title: "B",
  };
  const config: RailConfig = {
    enabled: true,
    items: [browser, pluginA, terminal, pluginB],
  };

  it("starts with the four common panels pinned and the rail on", () => {
    expect(DEFAULT_RAIL_CONFIG.enabled).toBe(true);
    expect(DEFAULT_RAIL_CONFIG.items.map((item) => item._tag === "builtin" && item.id)).toEqual([
      "browser",
      "terminal",
      "files",
      "diff",
    ]);
    expect(railOf(null)).toBe(DEFAULT_RAIL_CONFIG);
  });

  it("filters legacy needsYou and web entries from rail snapshots and groups", () => {
    const legacyRail: RailConfig = {
      enabled: true,
      items: [browser, { _tag: "builtin", id: "needsYou" }, legacyWeb, terminal],
    };
    const snapshot = { ...snapshotWith("standby"), rail: legacyRail };
    expect(railOf(snapshot).items).toEqual([browser, terminal]);
    expect(groupRailItems(legacyRail)).toEqual({
      builtin: [browser, terminal],
      plugin: [],
    });
  });

  it("pins and unpins by identity", () => {
    const unpinned = togglePin(config, terminal);
    expect(unpinned.items).not.toContainEqual(terminal);
    expect(togglePin(unpinned, terminal).items.at(-1)).toEqual(terminal);
  });

  it("reorders within a group and ignores moves across groups", () => {
    const moved = moveItem(config, "plugin:p:v2", "plugin:p:v1");
    expect(groupRailItems(moved).plugin.map((item) => item.viewId)).toEqual(["v2", "v1"]);
    expect(groupRailItems(moved).builtin).toEqual(groupRailItems(config).builtin);
    expect(moveItem(config, "plugin:p:v1", "builtin:terminal")).toBe(config);
    expect(moveItem(config, "plugin:p:v1", "plugin:p:nope")).toBe(config);
  });
});

const snapshotWith = (
  state: "standby" | "running" | "waiting" | "quarantined",
  view: { readonly viewId: string } = { viewId: "clock" },
): PluginHostSnapshot => ({
  hostEnabled: true,
  registered: 1,
  plugins: [
    providerEntry("example.echo-clock", "Echo Clock", "clock", [], {
      state:
        state === "quarantined"
          ? { _tag: "quarantined", failures: 3, reason: "x" }
          : state === "waiting"
            ? { _tag: "waiting", reason: "x" }
            : { _tag: state },
    }),
  ],
  views: [
    {
      pluginId: "example.echo-clock" as never,
      pluginName: "Echo Clock",
      generation: 1,
      viewId: view.viewId,
      title: "Clock",
      placement: "side-panel",
    },
  ],
  services: [],
});

describe("railIconOf", () => {
  it("knows the icons the host carries and nothing else", () => {
    expect(railIconOf("rss", "size-4")).not.toBeNull();
    expect(railIconOf("message-circle-question-mark", "size-4")).not.toBeNull();
    expect(railIconOf("no-such-icon", "size-4")).toBeNull();
    expect(railIconOf("constructor", "size-4")).toBeNull();
    expect(railIconOf(undefined, "size-4")).toBeNull();
  });
});

describe("railPluginState", () => {
  const item: PluginAppItem = {
    _tag: "plugin",
    pluginId: "example.echo-clock" as never,
    viewId: "clock",
    title: "Clock",
  };

  it("is ready while the plugin offers the view, running or not yet started", () => {
    expect(railPluginState(item, snapshotWith("standby")).ready).toBe(true);
    expect(railPluginState(item, snapshotWith("running")).ready).toBe(true);
  });

  it("greys out a plugin that is waiting, stopped, missing or no longer offers the view", () => {
    expect(railPluginState(item, snapshotWith("waiting"))).toEqual({
      ready: false,
      reason: "Waiting for services",
      tone: "warning",
    });
    expect(railPluginState(item, snapshotWith("quarantined"))).toMatchObject({
      ready: false,
      tone: "error",
    });
    expect(railPluginState(item, snapshotWith("standby", { viewId: "other" })).ready).toBe(false);
    expect(
      railPluginState({ ...item, pluginId: "gone" as never }, snapshotWith("standby")).ready,
    ).toBe(false);
    expect(railPluginState(item, null).ready).toBe(false);
  });
});

describe("fitRailItems", () => {
  const files = { _tag: "builtin", id: "files" } as const;
  const needsYou = { _tag: "builtin", id: "needsYou" } as const;
  const plugin = (viewId: string): PluginAppItem => ({
    _tag: "plugin",
    pluginId: "a.b" as never,
    viewId,
    title: viewId,
  });
  const items = [terminal, files, plugin("p1"), plugin("p2")];
  // The details button, then each group's 9px separator and its 32px rows 4px apart: 32 + 77 + 77.
  const FULL = 186;
  const keys = (list: ReadonlyArray<RailItem>) => list.map(railItemKey);

  it("shows everything when it fits, or when the height is not known yet", () => {
    expect(fitRailItems(items, FULL)).toEqual({ visible: items, hidden: [] });
    expect(fitRailItems(items, null)).toEqual({ visible: items, hidden: [] });
  });

  it("moves what does not fit from the end into the overflow, leaving room for its button", () => {
    const fit = fitRailItems(items, FULL - 1);
    expect(keys(fit.visible)).toEqual(keys([terminal, files]));
    expect(keys(fit.hidden)).toEqual(keys([plugin("p1"), plugin("p2")]));
    const onePlugin = fitRailItems([terminal, files, plugin("p1")], 149);
    expect(keys(onePlugin.visible)).toEqual(keys([terminal, files]));
    expect(keys(onePlugin.hidden)).toEqual(keys([plugin("p1")]));
    expect(keys(fitRailItems(items, 0).visible)).toEqual([]);
  });

  it("drops retired needsYou and web items without reserving height", () => {
    expect(keys(fitRailItems([needsYou, legacyWeb, terminal, plugin("p1")], 114).visible)).toEqual(
      keys([terminal, plugin("p1")]),
    );
    const fit = fitRailItems([needsYou, legacyWeb, terminal, plugin("p1")], 113);
    expect(keys(fit.visible)).toEqual(keys([terminal]));
    expect(keys(fit.hidden)).toEqual(keys([plugin("p1")]));
    expect(fitRailItems([needsYou, legacyWeb], 0)).toEqual({ visible: [], hidden: [] });
  });
});
