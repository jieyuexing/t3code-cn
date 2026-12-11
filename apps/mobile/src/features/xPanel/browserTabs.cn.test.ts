import { describe, expect, it } from "vite-plus/test";
import {
  MAX_BROWSER_TABS,
  activeTab,
  closeTab,
  initialTabsState,
  openTab,
  parseTabsState,
  updateTab,
} from "./browserTabs.cn";

describe("浏览器标签", () => {
  it("首开是 X 首页，新标签激活，满 8 个改在当前标签打开", () => {
    let state = initialTabsState("a");
    expect(activeTab(state).url).toBe("https://x.com/home");
    for (let i = 1; i < MAX_BROWSER_TABS; i += 1)
      state = openTab(state, `https://e.com/${i}`, `t${i}`);
    expect(state.tabs).toHaveLength(8);
    expect(state.activeId).toBe("t7");
    const full = openTab(state, "https://e.com/over", "t8");
    expect(full.tabs).toHaveLength(8);
    expect(activeTab(full).url).toBe("https://e.com/over");
  });

  it("关掉激活标签落到相邻标签，关光后回到首页", () => {
    let state = openTab(
      openTab(initialTabsState("a"), "https://b.com/", "b"),
      "https://c.com/",
      "c",
    );
    state = closeTab({ ...state, activeId: "b" }, "b", "n1");
    expect(state.activeId).toBe("c");
    state = closeTab(closeTab(state, "a", "n2"), "c", "n3");
    expect(state).toEqual(initialTabsState("n3"));
  });

  it("没有变化时返回原对象，读回时丢掉坏项", () => {
    const state = initialTabsState("a");
    expect(updateTab(state, "a", { url: "https://x.com/home" })).toBe(state);
    expect(
      parseTabsState({
        activeId: "gone",
        tabs: [{ id: "a", url: "https://a.com/" }, { id: "a", url: "dup" }, { url: "no-id" }],
      }),
    ).toEqual({
      activeId: "a",
      tabs: [{ id: "a", url: "https://a.com/", title: "https://a.com/" }],
    });
    expect(parseTabsState({ tabs: [], activeId: "a" })).toBeNull();
    expect(parseTabsState("junk")).toBeNull();
  });

  it("后台打开不切标签，满了就丢掉", () => {
    const state = openTab(initialTabsState("a"), "https://b.com/", "b", true);
    expect(state.activeId).toBe("a");
    expect(state.tabs.map((tab) => tab.id)).toEqual(["a", "b"]);
    let full = initialTabsState("a");
    for (let i = 1; i < MAX_BROWSER_TABS; i += 1)
      full = openTab(full, `https://e.com/${i}`, `t${i}`);
    expect(openTab(full, "https://e.com/over", "t8", true)).toBe(full);
  });

  it("桌面版按标签记住，读回时只认 true", () => {
    const state = updateTab(initialTabsState("a"), "a", { desktop: true });
    expect(activeTab(state).desktop).toBe(true);
    expect(parseTabsState(JSON.parse(JSON.stringify(state)))).toEqual(state);
    expect(
      parseTabsState({ activeId: "a", tabs: [{ id: "a", url: "https://a.com/", desktop: "yes" }] })
        ?.tabs[0],
    ).not.toHaveProperty("desktop");
  });
});
