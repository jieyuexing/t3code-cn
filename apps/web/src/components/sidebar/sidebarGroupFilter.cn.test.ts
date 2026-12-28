import { threadKey } from "@t3tools/client-runtime/state/entities";
import { researchTagFor } from "@t3tools/client-runtime/state/research-threads";
import { threadGroupTree } from "@t3tools/client-runtime/state/thread-group-tree";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { makeThreadFixture } from "~/test-fixtures";
import { resolveSidebarGroupFilter } from "./sidebarGroupFilter.cn";

const parent = { id: "parent", name: "Parent" };
const sub = { id: "sub", name: "Sub", parents: [parent] };
const other = { id: "other", name: "Other" };

it("applies the parent's group to attached children, with an exception for the open row", () => {
  const main = makeThreadFixture({ id: ThreadId.make("main"), group: sub });
  const childShell = makeThreadFixture({
    id: ThreadId.make("child"),
    group: other,
    hasPendingApprovals: true,
  });
  const child = {
    ...childShell,
    source: { ...childShell.source, tags: [researchTagFor(main.id)] },
  };
  const loose = makeThreadFixture({ id: ThreadId.make("loose") });
  const threads = [main, child, loose];
  const tree = threadGroupTree(threads);
  const underParent = new Set([
    threadKey({ environmentId: child.environmentId, threadId: child.id }),
  ]);
  const scoped = (only: string | null, hidden: string[], openKey: string | null = null) =>
    resolveSidebarGroupFilter({ only, hidden }, tree, threads, threads, openKey, underParent);
  expect(threads.filter(scoped("parent", []).includesThread)).toEqual([main, child]);
  expect(threads.filter(scoped("sub", []).includesThread)).toEqual([main, child]);
  expect(threads.filter(scoped(null, ["parent"]).includesThread)).toEqual([loose]);
  expect(scoped(null, ["parent"]).pendingCount).toBe(1);
  expect(scoped(null, ["parent"], `${main.environmentId}:${main.id}`).pendingCount).toBe(0);
  expect(
    threads.filter(scoped("sub", [], `${loose.environmentId}:${loose.id}`).includesThread),
  ).toEqual(threads);
  // 单独显示时，用研究线自己的组参与过滤。
  const standalone = resolveSidebarGroupFilter(
    { only: other.id, hidden: [] },
    tree,
    threads,
    threads,
    null,
    new Set(),
  );
  expect(threads.filter(standalone.includesThread)).toEqual([child]);
});

it("ignores filters whose only member is archived or whose group has dissolved", () => {
  const live = makeThreadFixture({ id: ThreadId.make("live") });
  const archived = makeThreadFixture({
    id: ThreadId.make("archived"),
    group: other,
    archivedAt: "2026-01-02T00:00:00.000Z",
  });
  const threads = [live, archived];
  for (const filter of [
    { only: "other", hidden: [] },
    { only: null, hidden: ["gone", "other"] },
  ]) {
    const result = resolveSidebarGroupFilter(
      filter,
      threadGroupTree(threads),
      threads,
      [live],
      null,
      new Set(),
    );
    expect(result.active).toBe(false);
    expect(result.includesThread(live)).toBe(true);
  }
});
