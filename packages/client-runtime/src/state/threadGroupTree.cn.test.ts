import { sameThreadGroupPlacement } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import { groupDraft, threadGroupEditsAndMove } from "../threadGroupEditor.ts";
import {
  adjacentGroupMembers,
  placePinnedGroups,
  pinnedThreadsByGroup,
  threadGroupEditTargets,
} from "./threadGroups.ts";
import {
  threadGroupAncestors,
  threadGroupDissolves,
  threadGroupMoves,
  threadGroupMoveTargets,
  threadGroupNamed,
  threadGroupPathLabel,
  threadGroupTarget,
  threadGroupTree,
  threadSubgroup,
  threadSubgroupParent,
} from "./threadGroupTree.cn.ts";

type Entry = { id: string; name: string };
const entry = (id: string): Entry => ({ id, name: id.toUpperCase() });
/** `group("a", "b")` is group b inside group a. */
const group = (...path: string[]) => {
  const chain = path.map(entry);
  const self = chain.pop()!;
  return chain.length > 0 ? { ...self, parents: chain } : self;
};
const thread = (
  id: string,
  path: string[] | null,
  patch: { pinnedAt?: string; settledOverride?: "settled" } = {},
) => ({
  id,
  group: path ? group(...path) : null,
  archivedAt: null,
  pinnedAt: patch.pinnedAt ?? null,
  settledOverride: patch.settledOverride ?? null,
});
const ids = (threads: ReadonlyArray<{ id: string }>) => threads.map((t) => t.id);
const paths = (writes: ReadonlyArray<{ thread: { id: string }; group: unknown }>) =>
  writes.map(({ thread: { id }, group: next }) => {
    const value = next as ReturnType<typeof group> | null;
    return [id, value && [...("parents" in value ? value.parents : []), value].map((e) => e.id)];
  });

describe("threadGroupTree", () => {
  it("builds paths from the members' parents", () => {
    const tree = threadGroupTree([thread("1", ["a", "b", "c"])]);
    expect([...tree.keys()].toSorted()).toEqual(["a", "b", "c"]);
    expect(threadGroupPathLabel(tree.get("c")!)).toBe("A / B / C");
  });

  it("keeps the parent when another member has none", () => {
    const tree = threadGroupTree([thread("1", ["b"]), thread("2", ["a", "b"])]);
    expect(threadGroupPathLabel(tree.get("b")!)).toBe("A / B");
  });

  it("takes the newest placement, so a stale copy does not undo a move", () => {
    const stale = thread("offline", ["a", "b"]);
    const [moved] = threadGroupMoves([stale], "b", null)!;
    const fresh = { ...stale, id: "online", group: moved!.group };
    expect(threadGroupPathLabel(threadGroupTree([stale, fresh]).get("b")!)).toBe("B");
  });

  it("drops a link that would make a cycle", () => {
    const tree = threadGroupTree([thread("1", ["a", "b"]), thread("2", ["b", "a"])]);
    expect(threadGroupPathLabel(tree.get("a")!)).toBe("B / A");
    expect(threadGroupPathLabel(tree.get("b")!)).toBe("B");
    expect([...tree.conflictIds]).toEqual(["b"]);
    // Moving the group that lost its parent to the top level settles the conflict.
    const mutual = [thread("1", ["a", "b"]), thread("2", ["b", "a"])];
    expect(threadGroupMoveTargets(mutual, "b").topLevel).toBe(true);
    const moved = threadGroupMoves(mutual, "b", null)!;
    const settled = mutual.map(
      (t) => moved.find(({ thread }) => thread === t) ?? { group: t.group },
    );
    expect(threadGroupTree(settled).conflictIds.size).toBe(0);
  });

  it("picks the same parent in every load order when two moves share a time", () => {
    const at = (id: string, parent: string) => ({
      ...thread(id, null),
      group: { ...entry("c"), placedAt: 5, parents: [entry(parent)] },
    });
    const moves = [at("1", "a"), at("2", "b")];
    const label = (list: typeof moves) => threadGroupPathLabel(threadGroupTree(list).get("c")!);
    expect(label(moves)).toBe(label(moves.toReversed()));
  });

  it("caps the depth without breaking the parent's own path", () => {
    const tree = threadGroupTree([thread("1", ["a", "b", "c", "d", "e"]), thread("2", ["e", "f"])]);
    expect(threadGroupPathLabel(tree.get("e")!)).toBe("A / B / C / D / E");
    expect(threadGroupPathLabel(tree.get("f")!)).toBe("A / B / C / D / F");
  });
});

describe("nested thread group lists", () => {
  const list = [
    thread("sub1", ["a", "b"]),
    thread("loose", null),
    thread("other", ["z"]),
    thread("direct", ["a"]),
    thread("deep", ["a", "b", "c"]),
    thread("sub2", ["a", "b"]),
  ];

  it("keeps a tree together, each subgroup at its first member", () => {
    const tree = threadGroupTree(list);
    expect(ids(adjacentGroupMembers(list, false, tree))).toEqual([
      "sub1",
      "deep",
      "sub2",
      "direct",
      "loose",
      "other",
    ]);
    expect(ids(adjacentGroupMembers(list, true, tree))).toEqual([
      "sub1",
      "deep",
      "sub2",
      "direct",
      "other",
      "loose",
    ]);
  });

  it("keeps each leaf group together for flat lists", () => {
    expect(ids(adjacentGroupMembers(list))).toEqual([
      "sub1",
      "sub2",
      "loose",
      "other",
      "direct",
      "deep",
    ]);
  });

  it("pins the whole tree and finds pinned members through any ancestor", () => {
    const pinned = [thread("pin", ["a", "b"], { pinnedAt: "2026-01-01" })];
    const active = [thread("root", ["a"]), thread("out", ["z"])];
    expect([...pinnedThreadsByGroup([...pinned, ...active]).keys()]).toEqual(["a", "b"]);
    placePinnedGroups(pinned, active);
    expect(ids(pinned)).toEqual(["pin", "root"]);
    expect(ids(active)).toEqual(["out"]);
  });

  it("edits a group together with its subgroups", () => {
    expect(ids(threadGroupEditTargets(list, "a"))).toEqual(["sub1", "direct", "deep", "sub2"]);
    expect(ids(threadGroupEditTargets(list, "c"))).toEqual(["deep"]);
  });
});

describe("thread group moves", () => {
  const threads = [
    thread("direct", ["a"]),
    thread("sub", ["a", "b"]),
    thread("deep", ["a", "b", "c"]),
    thread("other", ["z"]),
  ];

  it("moves a subtree under another group and back to the top", () => {
    expect(paths(threadGroupMoves(threads, "b", group("z"))!)).toEqual([
      ["sub", ["z", "b"]],
      ["deep", ["z", "b", "c"]],
    ]);
    const top = threadGroupMoves(threads, "b", null)!;
    expect(paths(top)).toEqual([
      ["sub", ["b"]],
      ["deep", ["b", "c"]],
    ]);
    // An empty list, not a missing one, tells the server to drop the stored parents.
    expect(top[0]!.group).toHaveProperty("parents", []);
  });

  // A menu or sheet keeps the target it opened with; the groups may change before it is used.
  it("reads the target again by id and refuses a move that no longer holds", () => {
    const chosen = group("z");
    const move = (now: ReturnType<typeof thread>[]) => threadGroupMoves(now, "b", chosen);
    const renamed = { ...entry("z"), name: "New name", parents: [entry("p")] };
    expect(
      move([...threads.slice(0, 3), { ...thread("other", null), group: renamed }])![0]!.group,
    ).toMatchObject({ parents: [{ id: "p" }, { id: "z", name: "New name" }] });
    // Dissolved, moved under the moved group, or now too deep for its subgroup.
    expect(move(threads.slice(0, 3))).toBeNull();
    expect(move([...threads.slice(0, 3), thread("other", ["a", "b", "z"])])).toBeNull();
    expect(move([...threads.slice(0, 3), thread("other", ["p", "q", "r", "z"])])).toBeNull();
    // The moved group is gone, and a rename saved with the move is not written either.
    expect(move(threads.slice(3))).toBeNull();
    const draft = { ...groupDraft(group("a", "b"), []), name: "Renamed" };
    expect(threadGroupEditsAndMove(draft, threads.slice(0, 3) as never, chosen)).toBeNull();
  });

  it("lifts direct members and subgroups one level when a group is dissolved", () => {
    expect(paths(threadGroupDissolves(threads, "b"))).toEqual([
      ["sub", ["a"]],
      ["deep", ["a", "c"]],
    ]);
    expect(paths(threadGroupDissolves(threads, "a"))).toEqual([
      ["direct", null],
      ["sub", ["b"]],
      ["deep", ["b", "c"]],
    ]);
  });

  // 改名只保存了一部分时，各会话里的名称和图标不同；换位置不能替别的会话改回去。
  it("changes only the place, not the names and icons each thread holds", () => {
    const icon = { kind: "emoji", emoji: "🌻" } as const;
    const held = (id: string, own: Entry, ...parents: (Entry & { icon?: typeof icon })[]) => ({
      ...thread(id, null),
      group: { ...own, parents },
    });
    const rows = [
      { ...thread("direct", null), group: { ...entry("a"), icon } },
      held("renamed", entry("b"), { id: "a", name: "New", icon }),
      held("cleared", entry("b"), entry("a")),
      thread("inner", ["a", "d"]),
      thread("other", ["z"]),
    ];
    const labels = (writes: ReadonlyArray<{ group: ReturnType<typeof threadSubgroup> | null }>) =>
      writes.map(({ group: next }) =>
        [...(next?.parents ?? []), next!].map((e) => `${e.name}${e.icon ? "*" : ""}`).join(" / "),
      );
    const moves = threadGroupMoves(rows, "a", group("z"))!;
    expect(labels(moves)).toEqual(["Z / A*", "Z / New* / B", "Z / A / B", "Z / A / D"]);
    const times = moves.map(({ group: next }) =>
      [...next.parents!, next].map(({ placedAt }) => placedAt),
    );
    const at = times[0]![1];
    expect(at).toBeGreaterThan(0);
    expect(times).toEqual([
      [undefined, at],
      [undefined, at, undefined],
      [undefined, at, undefined],
      [undefined, at, undefined],
    ]);
    expect(labels(threadGroupMoves(rows, "b", group("a", "d"))!)).toEqual([
      "New* / D / B",
      "A / D / B",
    ]);
    expect(labels(threadGroupDissolves(rows, "b"))).toEqual(["New*", "A"]);
  });

  it("offers no target that is itself, a descendant, the current parent or too deep", () => {
    const targets = threadGroupMoveTargets(threads, "b");
    expect(targets.topLevel).toBe(true);
    expect(ids(targets.groups)).toEqual(["z"]);
    expect(ids(threadGroupMoveTargets(threads, "a").groups)).toEqual(["z"]);
    const deep = [...threads, thread("five", ["p", "q", "r", "s"])];
    expect(ids(threadGroupMoveTargets(deep, "b").groups)).toEqual(["p", "q", "r", "z"]);
  });

  describe("a move that saved only some threads", () => {
    type Row = Omit<(typeof threads)[number], "group"> & {
      group: ReturnType<typeof threadSubgroup> | null;
    };
    const apply = (
      rows: readonly Row[],
      writes: ReturnType<typeof threadGroupMoves<Row>>,
      id: string,
    ) =>
      rows
        .map(
          (row) =>
            writes!.find(({ thread }) => thread === row && row.id === id) ?? {
              thread: row,
              group: row.group,
            },
        )
        .map(({ thread, group: next }): Row => ({ ...thread, group: next }));
    const label = (rows: readonly Row[], id: string) =>
      threadGroupPathLabel(threadGroupTree(rows).get(id)!);
    const without = (rows: readonly Row[], id: string) =>
      rows.map((row) => (row.id === id ? { ...row, group: null } : row));

    it("offers the current parent again and writes only the threads left behind", () => {
      const partial = apply(threads, threadGroupMoves<Row>(threads, "b", group("z")), "sub");
      expect(label(without(partial, "sub"), "b")).toBe("A / B");
      expect(ids(threadGroupMoveTargets(partial, "b").groups)).toEqual(["a", "z"]);
      const writes = threadGroupMoves(partial, "b", group("z"))!;
      expect(paths(writes)).toEqual([["deep", ["z", "b", "c"]]]);
      // 时间沿用已保存的那次移动，不会压过别处之后的移动。
      expect(writes[0]!.group.parents![1]!.placedAt).toBe(partial[1]!.group!.placedAt);
      const done = apply(partial, writes, "deep");
      expect(label(without(done, "sub"), "b")).toBe("Z / B");
      expect(ids(threadGroupMoveTargets(done, "b").groups)).toEqual(["a"]);
      expect(threadGroupMoves(done, "b", group("z"))).toBeNull();
    });

    it("does the same for the top level", () => {
      const partial = apply(threads, threadGroupMoves<Row>(threads, "b", null), "sub");
      expect(threadGroupMoveTargets(partial, "b").topLevel).toBe(true);
      const writes = threadGroupMoves(partial, "b", null)!;
      expect(paths(writes)).toEqual([["deep", ["b", "c"]]]);
      const done = apply(partial, writes, "deep");
      expect(label(without(done, "sub"), "b")).toBe("B");
      expect(threadGroupMoveTargets(done, "b").topLevel).toBe(false);
    });

    // 表单打开时还有没跟上的会话，提交前另一端已经补齐。
    it.each([
      ["the top level", null],
      ["the group it is in", group("z")],
    ])("writes nothing when a form still asks for %s", (_, parent) => {
      const partial = apply(threads, threadGroupMoves<Row>(threads, "b", parent), "sub");
      const draft = groupDraft(partial[1]!.group!, []);
      const save = (rows: readonly Row[], name = "B") =>
        threadGroupEditsAndMove({ ...draft, name }, rows as never, parent);
      expect(save(partial)).toHaveLength(1);

      const done = apply(partial, threadGroupMoves(partial, "b", parent), "deep");
      expect(threadGroupMoves(done, "b", parent)).toBeNull();
      expect(save(done)).toEqual([]);
      // 同时改了名称就只写名称，位置和移动时间不变。
      const renamed = save(done, "Renamed")!;
      const above = parent ? "Z / " : "";
      expect(renamed.map(({ group: next }) => threadGroupPathLabel(next!))).toEqual([
        `${above}Renamed`,
        `${above}Renamed / C`,
      ]);
      for (const { thread, group: next } of renamed) {
        expect(sameThreadGroupPlacement(next, thread.group)).toBe(true);
      }
      // 组已经不在了就不算完成。
      expect(
        save(
          done.filter(({ id }) => id !== "sub" && id !== "deep"),
          "Renamed",
        ),
      ).toBeNull();
    });

    it("still moves a group out of a loop, once", () => {
      const loop = [
        { ...thread("1", null), group: { ...entry("a"), placedAt: 5, parents: [entry("b")] } },
        { ...thread("2", null), group: { ...entry("b"), placedAt: 5, parents: [entry("a")] } },
      ];
      const { conflictIds } = threadGroupTree(loop);
      expect(conflictIds.size).toBe(1);
      const [id] = conflictIds;
      const writes = threadGroupMoves<Row>(loop as never, id!, null)!;
      expect(writes.length).toBeGreaterThan(0);
      const done = loop.map((row) => ({
        ...row,
        group: writes.find((write) => write.thread.id === row.id)?.group ?? row.group,
      }));
      expect(threadGroupTree(done).conflictIds.size).toBe(0);
      expect(threadGroupMoves(done, id!, null)).toBeNull();
    });

    it("keeps the names each thread holds and leaves out one that moved on", () => {
      const partial = apply(threads, threadGroupMoves<Row>(threads, "b", group("z")), "sub");
      const renamed = { ...group("a", "b", "c"), parents: [entry("a"), { id: "b", name: "New" }] };
      const rows = partial.map((row) => (row.id === "deep" ? { ...row, group: renamed } : row));
      expect(threadGroupPathLabel(threadGroupMoves(rows, "b", group("z"))![0]!.group)).toBe(
        "Z / New / C",
      );
      const away = apply(partial, threadGroupMoves(partial, "c", null), "deep");
      expect(threadGroupMoves(away, "b", group("z"))).toBeNull();
    });

    it("saves a rename to every thread while it finishes the move", () => {
      const partial = apply(threads, threadGroupMoves<Row>(threads, "b", group("z")), "sub");
      const draft = { ...groupDraft(partial[1]!.group!, []), name: "Renamed" };
      const changes = threadGroupEditsAndMove(draft, partial as never, group("z"))!;
      expect(
        changes.map(({ thread: { id }, group: next }) => [id, threadGroupPathLabel(next!)]),
      ).toEqual([
        ["sub", "Z / Renamed"],
        ["deep", "Z / Renamed / C"],
      ]);
    });
  });

  it("saves a rename and a move from one form", () => {
    const members = threads.map((t) => ({ ...t }));
    const draft = { ...groupDraft(group("a", "b"), []), name: "Renamed" };
    const changes = threadGroupEditsAndMove(draft, members as never, group("z"))!;
    // Each write still names the thread as it was, for the server's membership check.
    expect(changes.map((change) => change.thread)).toEqual([members[1], members[2]]);
    expect(changes.map((change) => threadGroupPathLabel(change.group!))).toEqual([
      "Z / Renamed",
      "Z / Renamed / C",
    ]);
  });

  it("matches a typed name only at the same level and stops at the depth limit", () => {
    const groups = [...threadGroupTree(threads).values()];
    const [a, b] = [groups.find((g) => g.id === "a")!, groups.find((g) => g.id === "b")!];
    expect(threadGroupNamed(groups, "b")).toBeUndefined();
    expect(threadGroupNamed(groups, "b", a)?.id).toBe("b");
    expect(ids(threadGroupAncestors(group("a", "b", "c")))).toEqual(["b", "a"]);
    expect(threadSubgroupParent(groups, b)?.id).toBe("b");
    const full = group("p", "q", "r", "s", "t");
    expect(threadSubgroupParent([full], full)).toBeNull();
  });

  it("saves into the target as it is now, and never brings back a dissolved group", () => {
    const stale = group("a", "b", "c");
    expect(threadGroupTarget([thread("moved", ["z", "c"])], stale)).toMatchObject(group("z", "c"));
    expect(threadGroupTarget(threads.slice(0, 2), stale)).toBeNull();
    // A new subgroup has no threads yet, so its parent decides.
    const draft = threadSubgroup(group("a", "b"), entry("n"));
    const create = (rows: typeof threads, target = draft, parent = group("a", "b")) =>
      threadGroupTarget(rows, target, { parent });
    expect(create([thread("moved", ["z", "b"])])).toMatchObject(group("z", "b", "n"));
    expect(create([thread("left", ["a"])])).toBeNull();
    expect(create([thread("deep", ["p", "q", "r", "s", "b"])])).toBeNull();
    expect(threadGroupTarget(threads, group("n"), { parent: undefined })).toEqual(group("n"));
  });

  it("builds a subgroup under its parent", () => {
    expect(threadSubgroup(group("a", "b"), entry("n"))).toEqual({
      ...entry("n"),
      parents: [entry("a"), entry("b")],
    });
  });
});
