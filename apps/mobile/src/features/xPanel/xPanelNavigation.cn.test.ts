import { describe, expect, it } from "vite-plus/test";
import {
  NAVIGATION_TAB_ORDER,
  effectiveHiddenNavigationTabs,
  visibleNavigationTabs,
} from "../layout/workspace/navigation-tab-order";
import {
  effectiveHiddenTabs,
  sharedSlotMenuHidden,
  sharedSlotPreference,
  withXPanelTab,
} from "./xPanelNavigation.cn";

const order = withXPanelTab(NAVIGATION_TAB_ORDER, true);
const visible = (hidden: readonly unknown[]) => visibleNavigationTabs(order, hidden);

describe("X 面板共用格", () => {
  it("安卓把 X 插在拉取请求前，iOS 原样", () => {
    expect(order).toEqual(["threads", "x", "pullRequests", "issues", "usage"]);
    expect(withXPanelTab(order, true)).toBe(order);
    expect(withXPanelTab(NAVIGATION_TAB_ORDER, false)).toBe(NAVIGATION_TAB_ORDER);
  });

  it("X 自有记录为空时默认 X，包括只存过上游 sharedSlotTab 的老用户", () => {
    expect(visible(effectiveHiddenTabs(undefined, "threads", true))).toEqual([
      "threads",
      "x",
      "usage",
    ]);
    expect(
      visible(effectiveHiddenTabs({ sharedSlotTab: "pullRequests" }, "threads", true)),
    ).toEqual(["threads", "x", "usage"]);
  });

  it("记住下拉里选的项，正在看的项优先", () => {
    expect(visible(effectiveHiddenTabs({ xPanelSlotTab: "issues" }, "threads", true))).toEqual([
      "threads",
      "issues",
      "usage",
    ]);
    expect(visible(effectiveHiddenTabs({ xPanelSlotTab: "x" }, "pullRequests", true))).toEqual([
      "threads",
      "pullRequests",
      "usage",
    ]);
  });

  it("占格项被用户隐藏时让给 X", () => {
    const hidden = effectiveHiddenTabs(
      { hiddenNavigationTabs: ["issues", "usage"], xPanelSlotTab: "issues" },
      "threads",
      true,
    );
    expect(visible(hidden)).toEqual(["threads", "x"]);
  });

  it("没有 X 面板的平台沿用上游规则", () => {
    const saved = { hiddenNavigationTabs: ["usage"], sharedSlotTab: "issues" } as const;
    expect(effectiveHiddenTabs(saved, "threads", false)).toEqual(
      effectiveHiddenNavigationTabs(saved.hiddenNavigationTabs, "threads", saved.sharedSlotTab),
    );
  });

  it("选中时记住的偏好与下拉隐藏项", () => {
    expect(sharedSlotPreference("x")).toEqual({ xPanelSlotTab: "x" });
    expect(sharedSlotPreference("issues")).toEqual({
      sharedSlotTab: "issues",
      xPanelSlotTab: "issues",
    });
    expect(sharedSlotPreference("usage")).toBeNull();
    expect(sharedSlotMenuHidden(["issues"], true)).toEqual(["issues"]);
    expect(sharedSlotMenuHidden(undefined, false)).toEqual(["x"]);
  });
});
