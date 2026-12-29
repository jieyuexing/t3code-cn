import { msg } from "gt-react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export const BROWSER_TOOLBAR_ITEMS = [
  { id: "annotate", label: msg("Annotate") },
  { id: "capture", label: msg("Screenshot / recording") },
  { id: "pip", label: msg("Picture-in-picture") },
  { id: "new-tab", label: msg("New browser tab") },
  { id: "bookmarks", label: msg("Bookmarks") },
  { id: "star", label: msg("Bookmark this page") },
  { id: "ai", label: msg("AI menu") },
  { id: "extensions", label: msg("Userscripts") },
  { id: "companion", label: msg("Companion sidebar") },
] as const;

export type BrowserToolbarItemId = (typeof BROWSER_TOOLBAR_ITEMS)[number]["id"];

export const DEFAULT_BROWSER_TOOLBAR_ORDER: ReadonlyArray<BrowserToolbarItemId> =
  BROWSER_TOOLBAR_ITEMS.map((item) => item.id);

const KNOWN_IDS = new Set<string>(DEFAULT_BROWSER_TOOLBAR_ORDER);
const STORAGE_KEY = "t3code-cn:browser-toolbar:v1";

export function normalizeToolbarOrder(
  raw: ReadonlyArray<unknown> | undefined,
): ReadonlyArray<BrowserToolbarItemId> {
  const result: Array<BrowserToolbarItemId> = [];
  const seen = new Set<string>();
  if (Array.isArray(raw)) {
    for (const candidate of raw) {
      if (typeof candidate === "string" && KNOWN_IDS.has(candidate) && !seen.has(candidate)) {
        seen.add(candidate);
        result.push(candidate as BrowserToolbarItemId);
      }
    }
  }
  for (const id of DEFAULT_BROWSER_TOOLBAR_ORDER) {
    if (!seen.has(id)) result.push(id);
  }
  return result;
}

export function normalizeHiddenToolbarItems(
  raw: ReadonlyArray<unknown> | undefined,
): ReadonlyArray<BrowserToolbarItemId> {
  const result: Array<BrowserToolbarItemId> = [];
  const seen = new Set<string>();
  if (Array.isArray(raw)) {
    for (const candidate of raw) {
      if (typeof candidate === "string" && KNOWN_IDS.has(candidate) && !seen.has(candidate)) {
        seen.add(candidate);
        result.push(candidate as BrowserToolbarItemId);
      }
    }
  }
  return result;
}

export function reorderToolbarItems(
  order: ReadonlyArray<BrowserToolbarItemId>,
  fromId: BrowserToolbarItemId,
  toId: BrowserToolbarItemId,
): ReadonlyArray<BrowserToolbarItemId> {
  if (fromId === toId) return order;
  const fromIndex = order.indexOf(fromId);
  const toIndex = order.indexOf(toId);
  if (fromIndex < 0 || toIndex < 0) return order;
  const next = [...order];
  const [moved] = next.splice(fromIndex, 1);
  if (moved === undefined) return order;
  next.splice(toIndex, 0, moved);
  return next;
}

export function moveToolbarItemByDelta(
  order: ReadonlyArray<BrowserToolbarItemId>,
  id: BrowserToolbarItemId,
  delta: -1 | 1,
): ReadonlyArray<BrowserToolbarItemId> {
  const index = order.indexOf(id);
  const targetIndex = index + delta;
  if (index < 0 || targetIndex < 0 || targetIndex >= order.length) return order;
  const targetId = order[targetIndex];
  if (targetId === undefined) return order;
  return reorderToolbarItems(order, id, targetId);
}

interface BrowserToolbarState {
  readonly order: ReadonlyArray<BrowserToolbarItemId>;
  readonly hidden: ReadonlyArray<BrowserToolbarItemId>;
  readonly customizeOpen: boolean;
  readonly setCustomizeOpen: (open: boolean) => void;
  readonly toggleVisible: (id: BrowserToolbarItemId) => void;
  readonly moveItem: (id: BrowserToolbarItemId, delta: -1 | 1) => void;
  readonly reorderItems: (fromId: BrowserToolbarItemId, toId: BrowserToolbarItemId) => void;
  readonly reset: () => void;
}

export const useBrowserToolbarStore = create<BrowserToolbarState>()(
  persist(
    (set) => ({
      order: DEFAULT_BROWSER_TOOLBAR_ORDER,
      hidden: [],
      customizeOpen: false,
      setCustomizeOpen: (open) => set({ customizeOpen: open }),
      toggleVisible: (id) =>
        set((state) => ({
          hidden: state.hidden.includes(id)
            ? state.hidden.filter((item) => item !== id)
            : [...state.hidden, id],
        })),
      moveItem: (id, delta) =>
        set((state) => ({
          order: moveToolbarItemByDelta(state.order, id, delta),
        })),
      reorderItems: (fromId, toId) =>
        set((state) => ({
          order: reorderToolbarItems(state.order, fromId, toId),
        })),
      reset: () =>
        set({
          order: DEFAULT_BROWSER_TOOLBAR_ORDER,
          hidden: [],
        }),
    }),
    {
      name: STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() => window.localStorage),
      partialize: (state) => ({
        order: state.order,
        hidden: state.hidden,
      }),
      merge: (persisted, current) => {
        const raw = persisted as
          | { readonly order?: ReadonlyArray<unknown>; readonly hidden?: ReadonlyArray<unknown> }
          | undefined;
        return {
          ...current,
          order: normalizeToolbarOrder(raw?.order),
          hidden: normalizeHiddenToolbarItems(raw?.hidden),
        };
      },
    },
  ),
);
