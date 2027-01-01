import { useSyncExternalStore } from "react";

/** 一次滚动上报，单位 dp。 */
export type ScrollSample = {
  readonly y: number;
  readonly contentHeight: number;
  readonly viewportHeight: number;
  /** 手指是否按着网页。 */
  readonly touching?: boolean;
};

export type BarScroll = {
  readonly collapsed: boolean;
  readonly y: number;
  /** 同一方向累计滚过的距离，向下为正。 */
  readonly travel: number;
  readonly lockedUntil: number;
};

export const INITIAL_BAR_SCROLL: BarScroll = { collapsed: false, y: 0, travel: 0, lockedUntil: 0 };

const TOGGLE_TRAVEL = 24;
const TOP_SLACK = 4;
// 收起或展开会改 WebView 高度，系统随之夹取滚动位置；这段时间里没按着手指的滚动不算用户的。
const SETTLE_MS = 350;
// 顶栏加底部导航约让出 140dp；可滚距离不到两倍时收起会让页面又滚得回顶部，来回抖。
const MIN_SCROLLABLE = 320;

/** 版面刚因收起或展开变过：接下来一小段滚动是系统夹取位置带来的。 */
export const settleBarScroll = (state: BarScroll, now: number): BarScroll => ({
  ...state,
  travel: 0,
  lockedUntil: now + SETTLE_MS,
});

export function nextBarScroll(state: BarScroll, sample: ScrollSample, now: number): BarScroll {
  const y = Math.max(0, sample.y);
  const toggle = (collapsed: boolean) => settleBarScroll({ ...state, collapsed, y }, now);
  if (y <= TOP_SLACK) return state.collapsed ? toggle(false) : { ...state, y, travel: 0 };
  // 版面只在抬手后变，按着时的滚动一定是用户的，不受锁定限制。
  if (!sample.touching && now < state.lockedUntil) return { ...state, y, travel: 0 };
  const delta = y - state.y;
  const travel = Math.sign(delta) === Math.sign(state.travel) ? state.travel + delta : delta;
  if (state.collapsed) {
    if (travel <= -TOGGLE_TRAVEL) return toggle(false);
  } else if (
    travel >= TOGGLE_TRAVEL &&
    sample.contentHeight - sample.viewportHeight > MIN_SCROLLABLE
  ) {
    return toggle(true);
  }
  return { ...state, y, travel };
}

/** 去掉查询串和锚点后的网址，用来判断是否换了页面。 */
export const pageOf = (url: string) => url.replace(/[?#].*$/, "");

/** 未聚焦的地址栏只显示域名；明文 http 保留协议，让人看得出没加密。 */
export function addressLabel(url: string) {
  const match = /^(https?):\/\/(?:[^/?#@]*@)?([^/?#]+)/i.exec(url);
  if (match === null) return url.startsWith("about:") ? "" : url;
  const host = match[2]!.replace(/^www\./i, "");
  return match[1]!.toLowerCase() === "https" ? host : `http://${host}`;
}

// 底部导航画在根屏上，浏览器面板经这个开关让它让位。
let navigationHidden = false;
const listeners = new Set<() => void>();

export function setXPanelNavigationHidden(hidden: boolean) {
  if (hidden === navigationHidden) return;
  navigationHidden = hidden;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const isXPanelNavigationHidden = () => navigationHidden;

export function useXPanelNavigationHidden() {
  return useSyncExternalStore(subscribe, isXPanelNavigationHidden);
}
