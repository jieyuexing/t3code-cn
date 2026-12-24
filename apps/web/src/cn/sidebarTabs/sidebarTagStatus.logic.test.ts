import { RunId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { resolveThreadStatusPill } from "~/components/Sidebar.logic";
import { makeThreadFixture } from "~/test-fixtures";

import { resolveSidebarTagThreadStatus } from "./sidebarTagStatus.logic";
import { collectSidebarTagCounts } from "./threadTags.logic";

const BEFORE = "2026-12-20T00:00:00.000Z";
const NOW = "2026-12-20T01:00:00.000Z";
const RULES = [{ tag: "WORK", titlePatterns: ["^工作"] }];
const idle = makeThreadFixture({ title: "工作会话", lastVisitedAt: BEFORE });
const run = {
  runId: RunId.make("run"),
  requestedAt: BEFORE,
  startedAt: BEFORE,
  completedAt: NOW,
  assistantMessageId: null,
};
const done = { ...idle, latestRun: { ...run, status: "completed" as const } };
const failed = { ...idle, latestRun: { ...run, status: "failed" as const } };
const working = { ...idle, remoteWorking: true };
const input = { ...idle, hasPendingUserInput: true };
const approval = { ...idle, pendingSubagentRequest: "approval" as const };

function summarize(threads: readonly (typeof idle)[]) {
  return collectSidebarTagCounts(
    threads,
    () => null,
    NOW,
    true,
    RULES,
    resolveSidebarTagThreadStatus,
  );
}

describe("侧栏标签状态", () => {
  it.each([
    { kind: "working", winner: working, others: [idle], count: 1 },
    { kind: "done", winner: done, others: [working], count: 1 },
    { kind: "failed", winner: failed, others: [done, working], count: 1 },
    { kind: "input", winner: input, others: [failed, done, working], count: 1 },
    { kind: "approval", winner: approval, others: [input, failed, done, working], count: 2 },
  ])("显示最高优先级 $kind，并沿用上游颜色与动效", ({ kind, winner, others, count }) => {
    const pill = resolveThreadStatusPill({ thread: winner });
    const expected = { kind, count, dotClass: pill?.dotClass, pulse: pill?.pulse };
    expect(summarize([...others, winner])[0]?.status).toEqual(expected);
    expect(summarize([winner, ...others])[0]?.status).toEqual(expected);
  });

  it("没有状态或已看过完成结果时不显示点", () => {
    expect(summarize([idle, { ...done, lastVisitedAt: NOW }])).toEqual([
      { tag: "WORK", activeCount: 2, totalCount: 2 },
    ]);
    expect(resolveSidebarTagThreadStatus({ ...done, lastVisitedAt: undefined }, NOW)).toBeNull();
  });

  it("撤掉自动标签的会话不会计入该标签，但仍计入它的其他标签", () => {
    const suppressed = {
      ...approval,
      source: { ...approval.source, tags: ["cn:untag:work", "个人"] },
    };
    expect(summarize([working, suppressed])).toMatchObject([
      { tag: "WORK", activeCount: 1, status: { kind: "working", count: 1 } },
      { tag: "个人", activeCount: 1, status: { kind: "approval", count: 1 } },
    ]);
  });
});
