import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  searchThreadListByTitleDate,
  sortByTitleDateDesc,
  titleDateKey,
} from "./sidebarSearchByDate.cn";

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

describe("sortByTitleDateDesc 不带前缀的会话", () => {
  const at = (month: number, day: number, year = 2026) =>
    new Date(year, month - 1, day, 15).toISOString();

  it("按活动日期与带前缀的旧标题混排，没有用户消息时用创建时间", () => {
    const threads = [
      { title: "1201_旧标题", createdAt: at(11, 1) },
      { title: "新会话 A", createdAt: at(11, 1), latestUserAuthoredMessageAt: at(12, 2) },
      { title: "1203_旧标题", createdAt: at(11, 1) },
      { title: "新会话 B", createdAt: at(12, 3) },
      { title: "新会话 C", createdAt: at(12, 3, 2025) },
    ];
    expect(sortByTitleDateDesc(threads, now).map((thread) => thread.title)).toEqual([
      "1203_旧标题",
      "新会话 B",
      "新会话 A",
      "1201_旧标题",
      "新会话 C",
    ]);
  });

  it("带前缀的仍以标题为准，不看活动日期", () => {
    const threads = [
      { title: "1201_旧", createdAt: at(12, 3) },
      { title: "新", createdAt: at(12, 2) },
    ];
    expect(sortByTitleDateDesc(threads, now).map((thread) => thread.title)).toEqual([
      "新",
      "1201_旧",
    ]);
  });
});

describe("searchThreadListByTitleDate", () => {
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
    const { titleMatches } = searchThreadListByTitleDate(true, threads, "t3code", undefined, now);
    expect(titleMatches.map((match) => match.title)).toEqual([
      "1203_t3code-cn 搜索",
      "1128_t3code-cn 插件",
      "1120_t3code-cn 同步",
    ]);
    // 面板里关掉后保持上游的排序（最近使用在前）。
    const upstream = searchThreadListByTitleDate(false, threads, "t3code", undefined, now);
    expect(upstream.titleMatches.map((match) => match.title)).toEqual([
      "1120_t3code-cn 同步",
      "1203_t3code-cn 搜索",
      "1128_t3code-cn 插件",
    ]);
  });
});
