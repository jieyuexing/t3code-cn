import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { searchSidebarThreads } from "./Sidebar.logic";
import { sortByTitleDateDesc, titleDateKey } from "./sidebarSearchByDate.cn";

const now = new Date(2026, 11, 3, 12).getTime();

describe("titleDateKey", () => {
  it("把晚于今天的月日算作去年", () => {
    expect(titleDateKey("1203_t3code-cn 搜索", now)).toBe(20261203);
    expect(titleDateKey("1204_明天", now)).toBe(20251204);
    expect(titleDateKey("0105_年初", now)).toBe(20260105);
  });

  it("不带合法 MMDD_ 前缀时为 0", () => {
    expect(titleDateKey("Fix workspace search", now)).toBe(0);
    expect(titleDateKey("1340_非法月份", now)).toBe(0);
    expect(titleDateKey("1200_非法日", now)).toBe(0);
    expect(titleDateKey("1203 没有下划线", now)).toBe(0);
  });
});

describe("sortByTitleDateDesc", () => {
  it("日期近的在前，同日与无日期的保持原序且排在后面", () => {
    const threads = [
      { title: "New thread" },
      { title: "1201_a" },
      { title: "1203_b" },
      { title: "Fix workspace search" },
      { title: "1203_a" },
      { title: "1230_去年" },
    ];
    expect(sortByTitleDateDesc(threads, now).map((thread) => thread.title)).toEqual([
      "1203_b",
      "1203_a",
      "1201_a",
      "1230_去年",
      "New thread",
      "Fix workspace search",
    ]);
  });
});

describe("searchSidebarThreads", () => {
  it("侧栏搜索结果按标题日期倒序，不论最近使用", () => {
    const thread = (id: string, title: string, latestUserMessageAt: string) => ({
      environmentId: EnvironmentId.make("environment-local"),
      id: ThreadId.make(id),
      title,
      branch: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: latestUserMessageAt,
      latestUserMessageAt,
      opens: null,
    });
    const threads = [
      thread("a", "1120_t3code-cn 同步", "2026-12-03T00:00:00.000Z"),
      thread("b", "1203_t3code-cn 搜索", "2026-12-01T00:00:00.000Z"),
      thread("c", "1128_t3code-cn 插件", "2026-11-28T00:00:00.000Z"),
    ];
    const { titleMatches } = searchSidebarThreads(threads, "t3code", undefined, now);
    expect(titleMatches.map((match) => match.title)).toEqual([
      "1203_t3code-cn 搜索",
      "1128_t3code-cn 插件",
      "1120_t3code-cn 同步",
    ]);
  });
});
