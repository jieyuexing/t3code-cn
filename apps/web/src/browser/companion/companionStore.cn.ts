import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { findMatchingRule } from "./companionRules.cn";
import type { CompanionRule, CompanionTarget } from "./types.cn";

export const COMPANION_STORAGE_KEY = "t3code-cn:browser-companion:v1";
export const COMPANION_DEFAULT_WIDTH = 360;
export const COMPANION_MIN_WIDTH = 280;
export const COMPANION_MAX_WIDTH = 560;

export type CompanionNarrowMode = "swap" | "split";

/** What one browser tab remembers; it lives in memory only. */
export interface CompanionTabState {
  readonly open: boolean;
  /** The `urlPattern` of the rule the user last opened or closed the sidebar under; that rule stops auto-opening. */
  readonly userToggledUrl?: string | undefined;
  readonly selectedTarget: CompanionTarget | null;
}

const EMPTY_TAB: CompanionTabState = { open: false, selectedTarget: null };

interface CompanionStoreState {
  readonly rules: ReadonlyArray<CompanionRule>;
  readonly width: number;
  readonly narrowMode: CompanionNarrowMode;
  readonly tabs: Readonly<Record<string, CompanionTabState>>;
  /** A sidebar asked for before its browser tab exists, per thread; the shell opens it once the tab is there. */
  readonly pendingByThread: Readonly<Record<string, CompanionTarget>>;
  readonly requestOpen: (threadKey: string, target: CompanionTarget) => void;
  readonly clearRequest: (threadKey: string) => void;
  readonly toggleTab: (tabKey: string, view: CompanionView) => void;
  readonly openTabWithTarget: (
    tabKey: string,
    target: CompanionTarget,
    ruleKey: string | undefined,
  ) => void;
  readonly closeTab: (tabKey: string, ruleKey: string | undefined) => void;
  readonly addRule: (rule: CompanionRule) => void;
  readonly removeRule: (id: string) => void;
  readonly setWidth: (width: number) => void;
  readonly setNarrowMode: (mode: CompanionNarrowMode) => void;
  readonly resetForTest: () => void;
}

export function companionTabKey(threadRef: ScopedThreadRef, tabId: string): string {
  return `${scopedThreadKey(threadRef)}:${tabId}`;
}

export function clampCompanionWidth(width: number): number {
  if (!Number.isFinite(width)) return COMPANION_DEFAULT_WIDTH;
  return Math.min(COMPANION_MAX_WIDTH, Math.max(COMPANION_MIN_WIDTH, Math.round(width)));
}

function isTarget(value: unknown): value is CompanionTarget {
  if (typeof value !== "object" || value === null) return false;
  const target = value as Record<string, unknown>;
  switch (target.kind) {
    case "plugin-view":
      return typeof target.pluginId === "string" && typeof target.viewId === "string";
    case "direct-feed":
      return typeof target.feedId === "string";
    case "site-lens":
      return typeof target.lensId === "string";
    default:
      return false;
  }
}

function isRule(value: unknown): value is CompanionRule {
  if (typeof value !== "object" || value === null) return false;
  const rule = value as Record<string, unknown>;
  return (
    typeof rule.id === "string" &&
    typeof rule.title === "string" &&
    typeof rule.urlPattern === "string" &&
    typeof rule.autoOpen === "boolean" &&
    isTarget(rule.target)
  );
}

function updateTab(
  state: CompanionStoreState,
  tabKey: string,
  patch: Partial<CompanionTabState>,
): Pick<CompanionStoreState, "tabs"> {
  return { tabs: { ...state.tabs, [tabKey]: { ...(state.tabs[tabKey] ?? EMPTY_TAB), ...patch } } };
}

const initialState = {
  rules: [] as ReadonlyArray<CompanionRule>,
  width: COMPANION_DEFAULT_WIDTH,
  narrowMode: "swap" as CompanionNarrowMode,
  tabs: {} as Readonly<Record<string, CompanionTabState>>,
  pendingByThread: {} as Readonly<Record<string, CompanionTarget>>,
};

export const useCompanionStore = create<CompanionStoreState>()(
  persist(
    (set) => ({
      ...initialState,
      requestOpen: (threadKey, target) =>
        set((state) => ({ pendingByThread: { ...state.pendingByThread, [threadKey]: target } })),
      clearRequest: (threadKey) =>
        set((state) => {
          const { [threadKey]: _cleared, ...rest } = state.pendingByThread;
          return { pendingByThread: rest };
        }),
      toggleTab: (tabKey, view) =>
        set((state) =>
          updateTab(state, tabKey, { open: !view.open, userToggledUrl: view.ruleKey }),
        ),
      openTabWithTarget: (tabKey, target, ruleKey) =>
        set((state) =>
          updateTab(state, tabKey, { open: true, selectedTarget: target, userToggledUrl: ruleKey }),
        ),
      closeTab: (tabKey, ruleKey) =>
        set((state) => updateTab(state, tabKey, { open: false, userToggledUrl: ruleKey })),
      addRule: (rule) =>
        set((state) => ({
          rules: [...state.rules.filter((other) => other.urlPattern !== rule.urlPattern), rule],
        })),
      removeRule: (id) => set((state) => ({ rules: state.rules.filter((rule) => rule.id !== id) })),
      setWidth: (width) => set({ width: clampCompanionWidth(width) }),
      setNarrowMode: (narrowMode) => set({ narrowMode }),
      resetForTest: () => set(initialState),
    }),
    {
      name: COMPANION_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() => window.localStorage),
      partialize: ({ rules, width, narrowMode }) => ({ rules, width, narrowMode }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Record<string, unknown>;
        return {
          ...current,
          rules: Array.isArray(saved.rules) ? saved.rules.filter(isRule) : current.rules,
          width: typeof saved.width === "number" ? clampCompanionWidth(saved.width) : current.width,
          narrowMode: saved.narrowMode === "split" ? "split" : current.narrowMode,
        };
      },
    },
  ),
);

/** What the sidebar is doing for one tab at one address, derived so that opening on a match needs no effect. */
export interface CompanionView {
  readonly open: boolean;
  readonly target: CompanionTarget | null;
  readonly rule: CompanionRule | null;
  /** Identifies the matched rule in `userToggledUrl`. */
  readonly ruleKey: string | undefined;
}

export function resolveCompanionView(
  tab: CompanionTabState | undefined,
  rules: ReadonlyArray<CompanionRule>,
  url: string,
): CompanionView {
  const current = tab ?? EMPTY_TAB;
  const rule = findMatchingRule(url, rules);
  const ruleKey = rule?.urlPattern;
  const autoOpened = !current.open && rule?.autoOpen === true && current.userToggledUrl !== ruleKey;
  return {
    open: current.open || autoOpened,
    target: autoOpened && rule ? rule.target : (current.selectedTarget ?? rule?.target ?? null),
    rule,
    ruleKey,
  };
}
