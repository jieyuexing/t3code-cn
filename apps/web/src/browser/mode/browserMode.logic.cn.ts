/* oxlint-disable t3code/no-untranslated-copy -- fork-only preset copy, outside upstream catalogs */
import type { ScopedThreadRef } from "@t3tools/contracts";

import type { RightPanelSurface } from "~/rightPanelStore";

/** The pull-request, issues and workflows pages share a panel under a sentinel ref with no composer. */
const PSEUDO_PANEL_ENVIRONMENTS = new Set([
  "pull-requests-panel",
  "issues-panel",
  "workflows-panel",
]);

export const isPseudoPanelRef = (ref: ScopedThreadRef): boolean =>
  PSEUDO_PANEL_ENVIRONMENTS.has(ref.environmentId);

/** Browser mode is the thread's right panel maximized on a browser tab. */
export function isBrowserModeActive(state: {
  readonly isOpen: boolean;
  readonly maximized?: boolean | undefined;
  readonly surfaces: ReadonlyArray<Pick<RightPanelSurface, "id" | "kind">>;
  readonly activeSurfaceId: string | null;
}): boolean {
  if (!state.isOpen || state.maximized !== true) return false;
  return state.surfaces.find((surface) => surface.id === state.activeSurfaceId)?.kind === "preview";
}

/** The candidate updated most recently; ties keep the earlier one. */
export function pickMostRecentThread<T extends { readonly updatedAt: string }>(
  candidates: ReadonlyArray<T>,
): T | null {
  let best: T | null = null;
  for (const candidate of candidates) {
    if (best === null || Date.parse(candidate.updatedAt) > Date.parse(best.updatedAt)) {
      best = candidate;
    }
  }
  return best;
}

/** Appends a preset after whatever the user already typed, never replacing it. */
export function appendPromptText(current: string, addition: string): string {
  return current.trim().length === 0 ? addition : `${current.trimEnd()}\n\n${addition}`;
}

export type BrowserAiPresetId = "summarize" | "translate" | "explain" | "todos";

export interface BrowserAiPreset {
  readonly id: BrowserAiPresetId;
  readonly label: string;
  readonly prompt: string;
  /** Only meaningful on text the user selected on the page. */
  readonly needsSelection: boolean;
}

export const BROWSER_AI_PRESETS: ReadonlyArray<BrowserAiPreset> = [
  {
    id: "summarize",
    label: "总结此页",
    prompt: "请用中文总结上面引用的网页：先一句话结论，再列 3–5 条要点。",
    needsSelection: false,
  },
  {
    id: "translate",
    label: "翻译成中文",
    prompt: "请把上面引用的网页内容翻译成通顺的简体中文，保留原有段落和列表结构。",
    needsSelection: false,
  },
  {
    id: "explain",
    label: "解释选区",
    prompt: "请用中文解释上面引用的这段文字：它在说什么、涉及哪些概念、有什么需要注意的地方。",
    needsSelection: true,
  },
  {
    id: "todos",
    label: "提炼要点与待办",
    prompt: "请从上面引用的网页里提炼关键要点，并列出可执行的待办（每条写清谁、做什么）。",
    needsSelection: false,
  },
];

/** At most this many tabs go into one "quote every tab" action, so the draft stays readable. */
export const QUOTE_ALL_TABS_LIMIT = 5;

export interface QuotableTab {
  readonly tabId: string;
  readonly url: string;
  readonly title: string | null;
}

/** The thread's web tabs to quote together: the active one first, then in tab order, capped. */
export function listQuotableTabs(
  tabs: ReadonlyArray<QuotableTab>,
  activeTabId: string | null,
  limit = QUOTE_ALL_TABS_LIMIT,
): ReadonlyArray<QuotableTab> {
  const web = tabs.filter((tab) => /^https?:\/\//i.test(tab.url));
  const active = web.filter((tab) => tab.tabId === activeTabId);
  return [...active, ...web.filter((tab) => tab.tabId !== activeTabId)].slice(0, limit);
}
