import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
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

describe("分组成员只有在跑的进 Working", () => {
  const crew = (size: number, overrides: Record<number, Partial<EnvironmentThreadShell>>) => [
    thread("solo", 1),
    ...Array.from({ length: size }, (_, index) =>
      thread(`m${index}`, 2 + (index % 7), { group, ...overrides[index] }),
    ),
  ];
  const memberIds = (size: number) => Array.from({ length: size }, (_, index) => `m${index}`);

  it("5 人组里 1 条在跑：只有它进 Working，其余 4 条留在 Active", () => {
    const result = partition(crew(5, { 2: { runtime: running } }));
    expect(result.working).toEqual(["m2"]);
    expect(result.active).toHaveLength(5);
    expect(result.active).toEqual(expect.arrayContaining(["solo", "m0", "m1", "m3", "m4"]));
  });

  it("组内 2 条都在跑：两条一起进 Working 且挨在一起", () => {
    const result = partition(crew(5, { 1: { runtime: running }, 3: { runtime: running } }));
    expect(result.working).toHaveLength(2);
    expect(result.working).toEqual(expect.arrayContaining(["m1", "m3"]));
    expect(result.active).toEqual(expect.arrayContaining(["solo", "m0", "m2", "m4"]));
    expect(result.active).toHaveLength(4);
  });

  it("1 条在跑、另 1 条等输入：等输入那条和单个会话一样留在 Active", () => {
    const result = partition(
      crew(2, { 0: { runtime: running }, 1: { runtime: running, hasPendingApprovals: true } }),
    );
    expect(result.working).toEqual(["m0"]);
    expect(result.active).toEqual(expect.arrayContaining(["solo", "m1"]));
    const loose = partition([
      thread("a", 1, { runtime: running }),
      thread("b", 2, { runtime: running, hasPendingApprovals: true }),
    ]);
    expect(loose.working).toEqual(["a"]);
    expect(loose.active).toEqual(["b"]);
  });

  it("10 人大组里 1 条在跑：Working 里只有它，其余 9 条仍在 Active", () => {
    const result = partition(crew(10, { 7: { runtime: running } }));
    expect(result.working).toEqual(["m7"]);
    expect(result.active).toHaveLength(10);
    expect(result.active).toEqual(
      expect.arrayContaining(["solo", ...memberIds(10).filter((id) => id !== "m7")]),
    );
  });

  it("跑完的成员按回位规则回到 Active，组内成员仍挨在一起", () => {
    const returned = partition(crew(2, {}), (entry) => (entry.group ? Date.parse(NOW) : undefined));
    expect(returned.working).toEqual([]);
    expect(returned.active).toEqual(["m0", "m1", "solo"]);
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
  });

  it("面板里关掉「在跑的成员进工作中」后回到上游：分组成员在跑也留在 Active，单个会话照旧进 Working", () => {
    const threads = [
      thread("solo", 1, { runtime: running }),
      thread("first", 2, { group, runtime: running }),
      thread("second", 3, { group }),
    ];
    const off = partition(threads, undefined, false);
    expect(off.working).toEqual(["solo"]);
    expect(off.active).toEqual(expect.arrayContaining(["first", "second"]));

    const on = partition(threads);
    expect(on.working).toEqual(expect.arrayContaining(["solo", "first"]));
    expect(on.active).toEqual(["second"]);
  });
});
