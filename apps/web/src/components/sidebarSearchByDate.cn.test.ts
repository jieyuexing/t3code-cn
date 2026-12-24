import { threadSearchMatchKey } from "@t3tools/client-runtime/state/thread-search";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { searchThreadListByTitleDate, sortByTitleDateDesc } from "./sidebarSearchByDate.cn";

const now = new Date(2026, 11, 3, 12).getTime();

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
    const { results } = searchThreadListByTitleDate(true, threads, "t3code", undefined, now);
    expect(results.map((match) => match.title)).toEqual([
      "1203_t3code-cn 搜索",
      "1128_t3code-cn 插件",
      "1120_t3code-cn 同步",
    ]);
    // 面板里关掉后保持上游的排序（最近使用在前）。
    const upstream = searchThreadListByTitleDate(false, threads, "t3code", undefined, now);
    expect(upstream.results.map((match) => match.title)).toEqual([
      "1120_t3code-cn 同步",
      "1203_t3code-cn 搜索",
      "1128_t3code-cn 插件",
    ]);
  });

  it("按日期排时标题匹配在前，不用上游把消息匹配提前的排法", () => {
    const environmentId = EnvironmentId.make("environment-local");
    const thread = (id: string, title: string) => ({
      environmentId,
      id: ThreadId.make(id),
      title,
      branch: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      latestUserMessageAt: "2026-01-01T00:00:00.000Z",
      opens: null,
    });
    const threads = [
      thread("a", "1120_甲"),
      thread("b", "1203_乙"),
      thread("c", "1128_丙"),
      thread("d", "1130_丁"),
    ];
    const search = (byDate: boolean) =>
      searchThreadListByTitleDate(
        byDate,
        threads,
        "redis",
        new Map([
          [threadSearchMatchKey({ environmentId, threadId: ThreadId.make("a") }), { leads: true }],
          [threadSearchMatchKey({ environmentId, threadId: ThreadId.make("b") }), {}],
        ]),
        now,
        { projectTitleOf: ({ id }) => (id === "c" || id === "d" ? "redis" : "ops") },
      ).results.map(({ title }) => title);
    expect(search(true)).toEqual(["1130_丁", "1128_丙", "1203_乙", "1120_甲"]);
    expect(search(false)[0]).toBe("1120_甲");
  });
});
