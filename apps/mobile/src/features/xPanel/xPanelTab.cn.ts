// fork：安卓底部第二格（拉取请求与问题共用）的第三项「浏览器」（键名沿用 x），见 fork-notes/mobile-browser.cn.md。
// 只放常量与类型，不 import 本仓模块，上游导航文件引用它时不会形成循环依赖。
import { msg } from "gt-react-native";

export type XPanelTab = "x";

export const X_PANEL_TAB_LABELS = { x: msg({ context: "screen title" })`Browser` } as const;
export const X_PANEL_TAB_ICONS = { x: "globe" } as const;

const X_PANEL_SLOT_TABS = ["x", "pullRequests", "issues"] as const;
export type XPanelSlotTab = (typeof X_PANEL_SLOT_TABS)[number];

export function isXPanelSlotTab(value: unknown): value is XPanelSlotTab {
  return X_PANEL_SLOT_TABS.some((tab) => tab === value);
}
