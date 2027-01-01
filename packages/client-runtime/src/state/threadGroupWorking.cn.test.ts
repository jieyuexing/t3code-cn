import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { presentThreadShell, type EnvironmentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { partitionThreadList } from "./threadList.ts";

const environmentId = EnvironmentId.make("environment-group-working");
const NOW = "2026-06-20T12:00:00.000Z";
const group = { id: "g", name: "Group" };
const running = {
  status: "running" as const,
  activeRunId: null,
  providerInstanceId: v2ThreadShell.providerInstanceId,
  providerName: "Codex",
  lastError: null,
  updatedAt: NOW,
};

function thread(id: string, hour: number, overrides: Partial<EnvironmentThreadShell> = {}) {
  const createdAt = `2026-06-20T0${hour}:00:00.000Z`;
  return {
    ...presentThreadShell(environmentId, { ...v2ThreadShell, id: ThreadId.make(id) }),
    createdAt,
    ...overrides,
  };
}

function partition(
  threads: EnvironmentThreadShell[],
  inboxReturnAt?: (thread: EnvironmentThreadShell) => number | undefined,
  groupsJoinWorking?: boolean,
) {
  const { activeThreads, workingThreads, pinnedThreads } = partitionThreadList({
    threads,
    now: NOW,
    workingShelfEnabled: true,
    inboxReturnAt,
    groupsJoinWorking,
  });
  const ids = (list: readonly EnvironmentThreadShell[]): string[] => list.map((entry) => entry.id);
  return {
    active: ids(activeThreads),
    working: ids(workingThreads),
    pinned: ids(pinnedThreads),
  };
}

describe("分组跟着在跑的成员整组进出 Working", () => {
  const crew = (size: number, overrides: Record<number, Partial<EnvironmentThreadShell>> = {}) => [
    thread("solo", 1),
    ...Array.from({ length: size }, (_, index) =>
      thread(`m${index}`, 2 + (index % 7), { group, ...overrides[index] }),
    ),
  ];
  const memberIds = (size: number) => Array.from({ length: size }, (_, index) => `m${index}`);
  const whole = (result: ReturnType<typeof partition>, size: number) => {
    expect(result.working).toHaveLength(size);
    expect(result.working).toEqual(expect.arrayContaining(memberIds(size)));
    expect(result.active).toEqual(["solo"]);
  };

  it("第一条开始、第二条开始、第一条结束：整组一直在 Working；最后一条结束后整组回 Active", () => {
    whole(partition(crew(5, { 2: { runtime: running } })), 5);
    whole(partition(crew(5, { 2: { runtime: running }, 4: { runtime: running } })), 5);
    whole(partition(crew(5, { 4: { runtime: running } })), 5);

    const stopped = partition(crew(5));
    expect(stopped.working).toEqual([]);
    expect(stopped.active).toHaveLength(6);
    expect(stopped.active).toEqual(expect.arrayContaining(["solo", ...memberIds(5)]));
  });

  it("等输入的成员随组走，未分组的等输入会话仍留在 Active，成员状态原样", () => {
    const threads = [
      ...crew(2, { 0: { runtime: running }, 1: { runtime: running, hasPendingApprovals: true } }),
      thread("blocked", 8, { runtime: running, hasPendingApprovals: true }),
    ];
    const { workingThreads, activeThreads } = partitionThreadList({
      threads,
      now: NOW,
      workingShelfEnabled: true,
    });
    expect(workingThreads).toHaveLength(2);
    expect(workingThreads).toEqual(expect.arrayContaining([threads[1], threads[2]]));
    expect(activeThreads.map((entry) => entry.id).sort()).toEqual(["blocked", "solo"]);
  });

  it("组内顺序与停下时在 Active 里的一致", () => {
    const idle = partition(crew(4), () => undefined);
    const busy = partition(crew(4, { 1: { runtime: running } }), () => undefined);
    expect(busy.working).toEqual(idle.active.filter((id) => id !== "solo"));
  });

  it("子组里的 Captain 提到前面时保留整个外层组的顺序", () => {
    const threads = [
      thread("other", 1, { group: { id: "other", name: "Other" }, activeOrderKey: "a0" }),
      thread("outer", 2, { group, activeOrderKey: "a1" }),
      thread("captain", 3, {
        group: { id: "sub", name: "Sub", parents: [group] },
        activeOrderKey: "a2",
        captain: { promotedAt: NOW },
      }),
    ];
    const result = partitionThreadList({ threads, now: NOW, nestGroups: true });
    expect(result.activeThreads.map((entry) => entry.id)).toEqual(["outer", "captain", "other"]);
  });

  it("嵌套分组按最外层整组走，每个组的成员各自相邻", () => {
    const sub = { id: "sub", name: "Sub", parents: [group] };
    const other = { id: "other", name: "Other" };
    const result = partition([
      thread("solo", 1),
      thread("p-first", 2, { group, activeOrderKey: "a0" }),
      thread("sub-run", 3, { group: sub, runtime: running, activeOrderKey: "a1" }),
      thread("other-run", 4, { group: other, runtime: running }),
      thread("p-last", 5, { group, activeOrderKey: "a2" }),
      thread("sub-idle", 6, { group: sub, activeOrderKey: "a3" }),
    ]);
    expect(result.active).toEqual(["solo"]);
    const family = result.working.filter((id) => id !== "other-run");
    expect(family).toHaveLength(4);
    // 别的组不插进这一家中间。
    expect([0, result.working.length - 1]).toContain(result.working.indexOf("other-run"));
    const direct = family.map((id) => id.startsWith("p-"));
    expect(direct.filter((value, index) => value !== direct[index - 1])).toHaveLength(2);
  });

  it("网页拖放的乐观投影不拆组：投到 Active 的成员跟着在跑的组进 Working", () => {
    const threads = crew(3, {
      0: { settledOverride: "settled", settledAt: NOW },
      1: { runtime: running },
    });
    const { workingThreads, activeThreads } = partitionThreadList({
      threads,
      now: NOW,
      workingShelfEnabled: true,
      overrideThread: (entry) =>
        entry.id === "m0"
          ? { section: "active", thread: { ...entry, settledOverride: "active" } }
          : null,
    });
    expect(workingThreads.map((entry) => entry.id).sort()).toEqual(["m0", "m1", "m2"]);
    expect(activeThreads.map((entry) => entry.id)).toEqual(["solo"]);
  });

  it("置顶成员让整组留在 Pinned，包括在跑的成员", () => {
    const pinned = partition(
      crew(3, {
        0: { pinnedAt: "2026-06-20T00:00:00.000Z", pinOrderKey: "m" },
        1: { runtime: running },
      }),
    );
    expect(pinned.pinned).toHaveLength(3);
    expect(pinned.working).toEqual([]);
    expect(pinned.active).toEqual(["solo"]);
  });

  it("已稍后、已结案、已归档的成员不被带走，它们在跑也不带动整组", () => {
    const later = "2026-06-21T00:00:00.000Z";
    const parked: Partial<EnvironmentThreadShell>[] = [
      { snoozedAt: NOW, snoozedUntil: later },
      { settledOverride: "settled", settledAt: NOW },
      { archivedAt: NOW },
    ];
    for (const state of parked) {
      const idle = partition(crew(3, { 0: { runtime: running, ...state } }));
      expect(idle.working).toEqual([]);
      expect(idle.active).toEqual(expect.arrayContaining(["solo", "m1", "m2"]));

      const busy = partition(crew(3, { 0: state, 1: { runtime: running } }));
      expect(busy.working.sort()).toEqual(["m1", "m2"]);
      expect(busy.active).toEqual(["solo"]);
    }
  });

  it("被项目筛选藏起的在跑成员不带动整组", () => {
    const threads = crew(3, { 0: { runtime: running, projectId: ProjectId.make("elsewhere") } });
    const { workingThreads, activeThreads } = partitionThreadList({
      threads,
      now: NOW,
      workingShelfEnabled: true,
      scopedProjectKeys: new Set([`${environmentId}:${v2ThreadShell.projectId}`]),
    });
    expect(workingThreads).toEqual([]);
    expect(activeThreads).toHaveLength(3);
  });

  it("面板里关掉分组进「工作中」后回到上游：分组成员在跑也留在 Active；抽屉关着时谁都不挪", () => {
    const threads = [
      thread("solo", 1, { runtime: running }),
      thread("first", 2, { group, runtime: running }),
      thread("second", 3, { group }),
    ];
    const off = partition(threads, undefined, false);
    expect(off.working).toEqual(["solo"]);
    expect(off.active).toEqual(expect.arrayContaining(["first", "second"]));

    const shelfOff = partitionThreadList({ threads, now: NOW });
    expect(shelfOff.workingThreads).toEqual([]);
    expect(shelfOff.activeThreads).toHaveLength(3);
  });
});
