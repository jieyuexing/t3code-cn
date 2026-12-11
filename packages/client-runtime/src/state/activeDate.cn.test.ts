// @effect-diagnostics globalDate:off -- 测试里直接构造本地时间。

import { describe, expect, it } from "vite-plus/test";

import { activeDate, activeDateKey, activeDateLabel } from "./activeDate.cn.ts";

const local = (month: number, day: number, hour: number, minute = 0, year = 2026) =>
  new Date(year, month - 1, day, hour, minute, 59).toISOString();

describe("activeDate", () => {
  it("取最近一条用户消息的时间，没有就回退到创建时间", () => {
    const created = local(11, 2, 9);
    expect(activeDate({ createdAt: created, latestUserAuthoredMessageAt: local(12, 5, 10) })).toBe(
      local(12, 5, 10),
    );
    expect(activeDate({ createdAt: created, latestUserAuthoredMessageAt: null })).toBe(created);
    expect(activeDate({ createdAt: created })).toBe(created);
  });
});

describe("activeDateLabel", () => {
  it("按本地时区写成 MM-DD，跨午夜前后各算各的日子", () => {
    const createdAt = local(1, 1, 8);
    expect(activeDateLabel({ createdAt, latestUserAuthoredMessageAt: local(12, 10, 23, 59) })).toBe(
      "12-10",
    );
    expect(activeDateLabel({ createdAt, latestUserAuthoredMessageAt: local(12, 11, 0, 0) })).toBe(
      "12-11",
    );
    expect(activeDateLabel({ createdAt: local(3, 7, 12) })).toBe("03-07");
  });
});

describe("activeDateKey", () => {
  const now = new Date(2026, 11, 11, 12);

  it("今年按月日，去年整体偏 -10000，与晚于今天的标题前缀同一刻度", () => {
    expect(activeDateKey({ createdAt: local(12, 11, 1) }, now)).toBe(1211);
    expect(activeDateKey({ createdAt: local(12, 3, 1) }, now)).toBe(1203);
    expect(activeDateKey({ createdAt: local(12, 20, 1, 0, 2025) }, now)).toBe(1220 - 10000);
    expect(activeDateKey({ createdAt: local(1, 2, 1, 0, 2025) }, now)).toBe(102 - 10000);
  });

  it("创建时间无法解析时为 null", () => {
    expect(activeDateKey({ createdAt: "not a date" }, now)).toBeNull();
  });
});
