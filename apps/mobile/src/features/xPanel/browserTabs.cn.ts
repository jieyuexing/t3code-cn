import { X_PANEL_HOME_URL } from "./xPanelLinks.cn";

export const MAX_BROWSER_TABS = 8;
const MAX_TITLE_CHARS = 120;
const MAX_URL_CHARS = 4096;

export interface BrowserTab {
  readonly id: string;
  readonly url: string;
  readonly title: string;
  /** 按标签请求桌面版网站（桌面 UA 与 980 宽视口），默认 UA 不变。 */
  readonly desktop?: boolean;
}

export interface BrowserTabsState {
  readonly tabs: ReadonlyArray<BrowserTab>;
  readonly activeId: string;
}

export const homeTab = (id: string): BrowserTab => ({ id, url: X_PANEL_HOME_URL, title: "X" });

export const initialTabsState = (id: string): BrowserTabsState => ({
  tabs: [homeTab(id)],
  activeId: id,
});

export function activeTab(state: BrowserTabsState): BrowserTab {
  return state.tabs.find((tab) => tab.id === state.activeId) ?? state.tabs[0]!;
}

/** 满 8 个时不再开新标签，改在当前标签打开（后台打开的就丢掉）。 */
export function openTab(
  state: BrowserTabsState,
  url: string,
  id: string,
  background = false,
): BrowserTabsState {
  if (state.tabs.length >= MAX_BROWSER_TABS) {
    return background ? state : updateTab(state, state.activeId, { url, title: url });
  }
  return {
    tabs: [...state.tabs, { id, url, title: url }],
    activeId: background ? state.activeId : id,
  };
}

/** 关掉最后一个标签时留一个首页标签，面板不会空着。 */
export function closeTab(state: BrowserTabsState, id: string, freshId: string): BrowserTabsState {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  if (tabs.length === 0) return initialTabsState(freshId);
  const activeId =
    state.activeId === id ? tabs[Math.min(index, tabs.length - 1)]!.id : state.activeId;
  return { tabs, activeId };
}

export function updateTab(
  state: BrowserTabsState,
  id: string,
  patch: Partial<Pick<BrowserTab, "url" | "title" | "desktop">>,
): BrowserTabsState {
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (tab.id !== id) return tab;
    const next = {
      ...tab,
      ...(patch.url !== undefined ? { url: patch.url.slice(0, MAX_URL_CHARS) } : {}),
      ...(patch.title !== undefined ? { title: patch.title.slice(0, MAX_TITLE_CHARS) } : {}),
      ...(patch.desktop !== undefined ? { desktop: patch.desktop } : {}),
    };
    changed ||= next.url !== tab.url || next.title !== tab.title || next.desktop !== tab.desktop;
    return next;
  });
  return changed ? { ...state, tabs } : state;
}

/** 本机存的标签读回来时逐项校验，坏数据当作没有。 */
export function parseTabsState(raw: unknown): BrowserTabsState | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { tabs, activeId } = raw as Record<string, unknown>;
  if (!Array.isArray(tabs) || typeof activeId !== "string") return null;
  const seen = new Set<string>();
  const valid: BrowserTab[] = [];
  for (const item of tabs.slice(0, MAX_BROWSER_TABS)) {
    const { id, url, title, desktop } = (item ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || typeof url !== "string" || seen.has(id)) continue;
    seen.add(id);
    valid.push({
      id,
      url,
      title: typeof title === "string" ? title : url,
      ...(desktop === true ? { desktop } : {}),
    });
  }
  if (valid.length === 0) return null;
  return { tabs: valid, activeId: seen.has(activeId) ? activeId : valid[0]!.id };
}
