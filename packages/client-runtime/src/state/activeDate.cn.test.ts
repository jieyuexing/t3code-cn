// oxlint-disable effecttsgo/global-date -- 测试里直接构造本地时间。

import { describe, expect, it } from "vite-plus/test";

import { activeDateLabel, threadDateKey } from "./activeDate.cn.ts";

const local = (month: number, day: number, hour: number, minute = 0, year = 2026) =>
  new Date(year, month - 1, day, hour, minute, 59).toISOString();

describe("activeDateLabel", () => {
  it("优先取最近一条用户消息并按本地时区写成 MM-DD，无用户消息回退到创建时间", () => {
    const createdAt = local(3, 7, 12);
    expect(activeDateLabel({ createdAt, latestUserAuthoredMessageAt: local(12, 10, 23, 59) })).toBe(
      "12-10",
    );
    expect(activeDateLabel({ createdAt, latestUserAuthoredMessageAt: local(12, 11, 0, 0) })).toBe(
      "12-11",
    );
    expect(activeDateLabel({ createdAt, latestUserAuthoredMessageAt: null })).toBe("03-07");
    expect(activeDateLabel({ createdAt: "not a date" })).toBeNull();
  });
});

describe("threadDateKey", () => {
  const now = new Date(2026, 11, 3, 12);

  it("解析合法 MMDD_ 前缀，晚于今天的月日算去年，非法月日或无下划线返回 null", () => {
    expect(threadDateKey({ title: "1203_t3code-cn 搜索" }, now)).toEqual({
      yyyymmdd: 20261203,
      rest: "t3code-cn 搜索",
    });
    expect(threadDateKey({ title: "1204_明天" }, now)).toEqual({
      yyyymmdd: 20251204,
      rest: "明天",
    });
    expect(threadDateKey({ title: "0105_年初" }, now)).toEqual({
      yyyymmdd: 20260105,
      rest: "年初",
    });
    expect(threadDateKey({ title: "Fix workspace search" }, now)).toBeNull();
    expect(threadDateKey({ title: "1340_非法月" }, now)).toBeNull();
    expect(threadDateKey({ title: "1200_非法日" }, now)).toBeNull();
    expect(threadDateKey({ title: "1203 没有下划线" }, now)).toBeNull();
  });

  it("无前缀时退回活动日期（yyyymmdd），均无或时间非法时返回 null", () => {
    expect(
      threadDateKey(
        {
          title: "1201_旧标题",
          createdAt: local(12, 3, 10),
        },
        now,
      ),
    ).toEqual({ yyyymmdd: 20261201, rest: "旧标题" });
    expect(
      threadDateKey(
        {
          title: "新会话",
          createdAt: local(11, 1, 10),
          latestUserAuthoredMessageAt: local(12, 2, 10),
        },
        now,
      ),
    ).toEqual({ yyyymmdd: 20261202, rest: "新会话" });
    expect(threadDateKey({ title: "无日期" }, now)).toBeNull();
    expect(threadDateKey({ title: "坏日期", createdAt: "not a date" }, now)).toBeNull();
  });
});
