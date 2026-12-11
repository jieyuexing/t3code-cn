import { EnvironmentId, ThreadId } from "@t3tools/contracts";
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

describe("整组进 Working", () => {
  const members = (first: Partial<EnvironmentThreadShell>) => [
    thread("solo", 1),
    thread("first", 2, { group, ...first }),
    thread("second", 3, { group }),
  ];

  it("组内一个成员在跑时整组进 Working，全部结束后整组回 Active", () => {
    const busy = partition(members({ runtime: running }));
    expect(busy.working).toEqual(["first", "second"]);
    expect(busy.active).toEqual(["solo"]);

    const done = partition(members({ runtime: null }));
    expect(done.working).toEqual([]);
    expect(done.active).toEqual(expect.arrayContaining(["first", "second", "solo"]));
    expect(done.active.indexOf("second")).toBe(done.active.indexOf("first") + 1);
  });

  it("整组结束后按现有回位规则回到 Active 顶部，组内顺序不变", () => {
    const returned = partition(members({ runtime: null }), (entry) =>
      entry.group ? Date.parse(NOW) : undefined,
    );
    expect(returned.active).toEqual(["first", "second", "solo"]);
  });

  it("成员需要输入时整组回 Active，置顶成员让整组留在 Pinned", () => {
    const asks = partition(members({ runtime: running, hasPendingApprovals: true }));
    expect(asks.working).toEqual([]);
    expect(asks.active).toEqual(expect.arrayContaining(["first", "second"]));

    const pinned = partition(
      members({ runtime: running, pinnedAt: "2026-06-20T00:00:00.000Z", pinOrderKey: "m" }),
    );
    expect(pinned.pinned).toEqual(["first", "second"]);
    expect(pinned.working).toEqual([]);
  });

  it("面板里关掉「整组进出工作中」后回到上游：分组成员在跑也留在 Active，单个会话照旧进 Working", () => {
    const threads = [
      thread("solo", 1, { runtime: running }),
      thread("first", 2, { group, runtime: running }),
      thread("second", 3, { group }),
    ];
    const off = partition(threads, undefined, false);
    expect(off.working).toEqual(["solo"]);
    expect(off.active).toEqual(expect.arrayContaining(["first", "second"]));

    const on = partition(threads);
    expect(on.working).toEqual(expect.arrayContaining(["solo", "first", "second"]));
  });
});
