import type { RightPanelSurface, ThreadRightPanelState } from "../../rightPanelStore";

export const RAIL_BUILTIN_IDS = [
  "browser",
  "terminal",
  "files",
  "diff",
  "pullRequest",
  "pullRequests",
  "device",
  "sideChat",
] as const;

export type RailBuiltinId = (typeof RAIL_BUILTIN_IDS)[number];

export interface RailItem {
  readonly _tag: "builtin";
  readonly id: RailBuiltinId;
}

export interface RailConfig {
  readonly enabled: boolean;
  readonly items: ReadonlyArray<RailItem>;
}

export const DEFAULT_RAIL_CONFIG: RailConfig = {
  enabled: true,
  items: [
    { _tag: "builtin", id: "browser" },
    { _tag: "builtin", id: "terminal" },
    { _tag: "builtin", id: "files" },
    { _tag: "builtin", id: "diff" },
  ],
};

const RAIL_BUILTIN_ID_SET: ReadonlySet<string> = new Set(RAIL_BUILTIN_IDS);

export const railItemKey = (item: RailItem): string => `builtin:${item.id}`;

function isBuiltinRailId(value: unknown): value is RailBuiltinId {
  return typeof value === "string" && RAIL_BUILTIN_ID_SET.has(value);
}

/** Filters any unrecognized or duplicate entries so the rail renders only valid built-in panels. */
export function sanitizeRailConfig(config: {
  readonly enabled: boolean;
  readonly items: ReadonlyArray<unknown>;
}): RailConfig {
  const seen = new Set<RailBuiltinId>();
  const items: Array<RailItem> = [];
  for (const raw of config.items) {
    if (typeof raw !== "object" || raw === null) continue;
    const entry = raw as { readonly _tag?: unknown; readonly id?: unknown };
    if (entry._tag !== "builtin" || !isBuiltinRailId(entry.id)) continue;
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    items.push({ _tag: "builtin", id: entry.id });
  }
  return { enabled: config.enabled, items };
}

const SURFACE_KIND_OF_BUILTIN: Readonly<Record<RailBuiltinId, RightPanelSurface["kind"]>> = {
  browser: "preview",
  terminal: "terminal",
  files: "files",
  diff: "diff",
  pullRequest: "pull-request",
  pullRequests: "pull-requests",
  device: "device",
  sideChat: "thread",
};

function surfaceMatchesItem(surface: RightPanelSurface, item: RailItem): boolean {
  return surface.kind === SURFACE_KIND_OF_BUILTIN[item.id];
}

export type RailClick =
  | { readonly _tag: "collapse" }
  | { readonly _tag: "activate"; readonly surface: RightPanelSurface }
  | { readonly _tag: "open" };

type PanelView = Pick<ThreadRightPanelState, "isOpen" | "activeSurfaceId" | "surfaces">;

/** A click on the item showing in the open panel folds the panel; otherwise it goes to a tab of that kind, or opens one. */
export function resolveRailClick(panel: PanelView, item: RailItem): RailClick {
  const matches = panel.surfaces.filter((surface) => surfaceMatchesItem(surface, item));
  const showing = matches.find((surface) => surface.id === panel.activeSurfaceId);
  if (showing !== undefined && panel.isOpen) return { _tag: "collapse" };
  const target = showing ?? matches[0];
  return target === undefined ? { _tag: "open" } : { _tag: "activate", surface: target };
}

export const isRailItemShowing = (panel: PanelView, item: RailItem) =>
  panel.isOpen &&
  panel.surfaces.some(
    (surface) => surface.id === panel.activeSurfaceId && surfaceMatchesItem(surface, item),
  );

export const isPinned = (config: RailConfig, item: RailItem) =>
  config.items.some((entry) => railItemKey(entry) === railItemKey(item));

/** Pins or unpins a built-in panel on the rail. */
export function togglePin(config: RailConfig, item: RailItem): RailConfig {
  const key = railItemKey(item);
  return {
    ...config,
    items: isPinned(config, item)
      ? config.items.filter((entry) => railItemKey(entry) !== key)
      : [...config.items, item],
  };
}

/** Moves `fromKey` to where `toKey` is within the pinned built-in list. */
export function moveItem(config: RailConfig, fromKey: string, toKey: string): RailConfig {
  const from = config.items.findIndex((entry) => railItemKey(entry) === fromKey);
  const to = config.items.findIndex((entry) => railItemKey(entry) === toKey);
  const moved = config.items[from];
  if (moved === undefined || to < 0 || from === to) {
    return config;
  }
  const items = config.items.filter((_, index) => index !== from);
  items.splice(to, 0, moved);
  return { ...config, items };
}

const ITEM_HEIGHT = 32;
const ITEM_GAP = 4;
const GROUP_SEPARATOR = 9;
/** What the overflow button takes from the rail when it shows. */
export const RAIL_OVERFLOW_ROW = ITEM_GAP + ITEM_HEIGHT;

/** The height of the details button and the pinned built-in items. */
function railItemsHeight(items: ReadonlyArray<RailItem>): number {
  let height = ITEM_HEIGHT;
  if (items.length > 0) {
    height += GROUP_SEPARATOR + items.length * ITEM_HEIGHT + (items.length - 1) * ITEM_GAP;
  }
  return height;
}

/** Splits `items` into what the rail shows in `available` px and what moves into the overflow menu, from the end. */
export function fitRailItems(
  items: ReadonlyArray<RailItem>,
  available: number | null,
): {
  readonly visible: ReadonlyArray<RailItem>;
  readonly hidden: ReadonlyArray<RailItem>;
} {
  if (available === null || railItemsHeight(items) <= available) {
    return { visible: items, hidden: [] };
  }
  const budget = available - RAIL_OVERFLOW_ROW;
  const visible: Array<RailItem> = [];
  const hidden: Array<RailItem> = [];
  for (const item of items) {
    const next = [...visible, item];
    if (hidden.length === 0 && railItemsHeight(next) <= budget) visible.push(item);
    else hidden.push(item);
  }
  return { visible, hidden };
}

/**
 * How many web app icons fit below the built-in items shown in `available` px. The rest move into
 * the overflow menu; the built-ins keep their room first.
 */
export function countFittingWebApps(
  count: number,
  builtins: ReturnType<typeof fitRailItems>,
  available: number | null,
): number {
  if (available === null || count === 0) return count;
  const overflowing = builtins.hidden.length > 0;
  const room =
    available - railItemsHeight(builtins.visible) - (overflowing ? RAIL_OVERFLOW_ROW : 0);
  const fits = (height: number) =>
    Math.max(0, Math.floor((height - GROUP_SEPARATOR + ITEM_GAP) / (ITEM_HEIGHT + ITEM_GAP)));
  if (fits(room) >= count) return count;
  return Math.min(count, fits(room - (overflowing ? 0 : RAIL_OVERFLOW_ROW)));
}
