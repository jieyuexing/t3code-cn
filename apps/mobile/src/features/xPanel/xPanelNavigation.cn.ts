import type { Preferences } from "../../persistence/mobile-preferences";
import {
  effectiveHiddenNavigationTabs,
  resolveHiddenNavigationTabs,
  type NavigationTab,
} from "../layout/workspace/navigation-tab-order";
import { X_PANEL_AVAILABLE } from "./xPanelAvailable.cn";
import { isXPanelSlotTab, type XPanelSlotTab } from "./xPanelTab.cn";

const SLOT_TABS: readonly XPanelSlotTab[] = ["x", "pullRequests", "issues"];

/** 把 X 插在拉取请求前面；X 不在上游 NAVIGATION_TAB_ORDER 里，上游的排序与测试不受影响。 */
export function withXPanelTab<Tab extends string>(
  order: readonly Tab[],
  available = X_PANEL_AVAILABLE,
): readonly (Tab | "x")[] {
  if (!available || order.some((tab) => tab === "x")) return order;
  const at = order.findIndex((tab) => tab === "pullRequests");
  return at < 0 ? [...order, "x"] : [...order.slice(0, at), "x", ...order.slice(at)];
}

/**
 * 三项共用一格：正在看的那项占格，否则取上次选的；X 自有的记录为空时取 X，所以只存过上游
 * `sharedSlotTab` 的老用户升级后也先看到 X。占格项被用户隐藏时让给 X。
 */
export function effectiveHiddenTabs(
  saved: Preferences | undefined,
  selected: NavigationTab,
  available = X_PANEL_AVAILABLE,
): readonly NavigationTab[] {
  if (!available)
    return effectiveHiddenNavigationTabs(
      saved?.hiddenNavigationTabs,
      selected,
      saved?.sharedSlotTab,
    );
  const hidden = resolveHiddenNavigationTabs(saved?.hiddenNavigationTabs);
  let holder: XPanelSlotTab = isXPanelSlotTab(selected)
    ? selected
    : isXPanelSlotTab(saved?.xPanelSlotTab)
      ? saved.xPanelSlotTab
      : "x";
  if (hidden.includes(holder)) holder = "x";
  return [...hidden, ...SLOT_TABS.filter((tab) => tab !== holder)];
}

/** 选中共用格的某项时要记住的偏好；上游键照旧写，iOS 仍按它在拉取请求与问题间记忆。 */
export function sharedSlotPreference(tab: NavigationTab): Partial<Preferences> | null {
  if (!isXPanelSlotTab(tab)) return null;
  return tab === "x" ? { xPanelSlotTab: tab } : { sharedSlotTab: tab, xPanelSlotTab: tab };
}

/** 标题下拉要藏起的项：用户隐藏的，以及没有 X 面板的平台上的 X。 */
export function sharedSlotMenuHidden(
  saved: readonly string[] | undefined,
  available = X_PANEL_AVAILABLE,
): readonly string[] {
  return available ? (saved ?? []) : [...(saved ?? []), "x"];
}

/** 用户在设置里把浏览器 tab 显式隐藏（或当前平台无此面板）时为 true；不含共用格临时让位给 PR 或问题。 */
export function isXPanelHidden(
  saved: readonly unknown[] | undefined,
  available = X_PANEL_AVAILABLE,
): boolean {
  return !available || resolveHiddenNavigationTabs(saved).includes("x");
}
