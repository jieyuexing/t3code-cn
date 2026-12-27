import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { EnvironmentRpcUnavailableError } from "../rpc/client.ts";
import { groupDraft, threadGroupEdits } from "../threadGroupEditor.ts";
import {
  threadGroupRetries,
  threadGroupRetryNotice,
  threadGroupWrites,
  unsavedThreadGroups,
  unsavedThreadGroupWrites,
} from "./threadGroupRetry.cn.ts";
import {
  threadGroupDissolves,
  threadGroupLabelEdits,
  threadGroupMoves,
  threadGroupPathLabel,
  threadGroupReplacements,
  threadGroupTree,
  threadSubgroup,
} from "./threadGroupTree.cn.ts";

const environmentId = EnvironmentId.make("local");
const thread = (id: string, group: ThreadGroup | null) => ({
  id: ThreadId.make(id),
  environmentId,
  title: id,
  group,
  archivedAt: null as string | null,
  settledOverride: null,
});
type Thread = ReturnType<typeof thread>;
type Write = {
  readonly thread: Pick<Thread, "id" | "environmentId">;
  readonly group: ThreadGroup | null;
};

const A = { id: "a", name: "A" };
const B = { id: "b", name: "B" };
const C = { id: "c", name: "C" };
const inA = threadSubgroup(A, C);

/** 服务端存下这些写入后，重新加载得到的会话。 */
const store = (threads: readonly Thread[], writes: readonly Write[]) =>
  threads.map((row) => {
    const write = writes.find(
      ({ thread: { id, environmentId } }) => id === row.id && environmentId === row.environmentId,
    );
    return write ? { ...row, group: write.group } : row;
  });
const patch = (threads: readonly Thread[], id: string, next: Partial<Thread>) =>
  threads.map((row) => (row.id === id ? { ...row, ...next } : row));
const place = (threads: readonly Thread[], id: string) => {
  const group = threads.find((row) => row.id === id)?.group;
  return group ? threadGroupPathLabel(threadGroupTree(threads).get(group.id)!) : null;
};
const sent = (writes: readonly Write[]) => writes.map(({ thread: { id } }) => id);
const move = (threads: readonly Thread[], id: string, parent: ThreadGroup | null) =>
  threadGroupWrites(threads, threadGroupMoves(threads, id, parent)!);
/** `failed` 之外的写入都已保存。 */
const settle = (
  threads: readonly Thread[],
  writes: ReturnType<typeof threadGroupWrites<Thread>>,
  failed: readonly string[],
) => {
  const saved = (index: number) => !failed.includes(writes[index]!.thread.id);
  return {
    threads: store(
      threads,
      writes.filter((_, index) => saved(index)),
    ),
    unsaved: unsavedThreadGroupWrites(writes, saved),
  };
};

type Unsaved = ReturnType<typeof threadGroupWrites<Thread>>;
const retry = (threads: readonly Thread[], unsaved: Unsaved) =>
  store(threads, threadGroupRetries(threads, unsaved));
/** 重试了 `times` 次，每次都没保存成功。 */
const failAgain = (threads: readonly Thread[], unsaved: Unsaved, times: number): Unsaved =>
  times === 0
    ? unsaved
    : failAgain(
        threads,
        unsavedThreadGroupWrites(threadGroupRetries(threads, unsaved), () => false),
        times - 1,
      );
const groupOf = (threads: readonly Thread[], id: string) =>
  threads.find((row) => row.id === id)!.group;

const rocket = { kind: "emoji", emoji: "🚀" } as const;
const sunflower = { kind: "emoji", emoji: "🌻" } as const;
const parent: ThreadGroup = { ...A, icon: rocket };
const inParent = threadSubgroup(parent, C);
type Label = Pick<ThreadGroup, "name" | "icon">;
/** 另一端对 `parent` 的四种改法。 */
const LABELS: readonly (readonly [string, Label])[] = [
  ["a new name and icon", { name: "A-new", icon: sunflower }],
  ["a new name", { name: "A-new", icon: rocket }],
  ["another icon", { name: "A", icon: sunflower }],
  ["no icon", { name: "A" }],
];
const relabel = (threads: readonly Thread[], label: Label) =>
  threadGroupWrites(
    threads,
    threadGroupReplacements(threads, "a", (entry) => {
      const { icon: _, ...rest } = entry;
      return { ...(rest as typeof entry), ...label };
    }),
  );
const labelOf = (group: ThreadGroup | null | undefined) => ({
  name: group?.name,
  icon: group?.icon,
});

const START = [thread("direct", A), thread("sub", inA), thread("host", B)];
/** 把 A 移到 B：直属会话已保存，子组会话因另一端先改名而冲突。 */
const partlyMoved = () => {
  const renamed = { ...inA, name: "newC" };
  const { threads, unsaved } = settle(START, move(START, "a", B), ["sub"]);
  return { threads: patch(threads, "sub", { group: renamed }), unsaved };
};

describe("threadGroupRetries", () => {
  it("finishes a partly saved move, so the group stays after its direct thread leaves", () => {
    const { threads, unsaved } = partlyMoved();
    // 界面靠直属会话的副本显示新位置；它一离开，没补写的子组就退回顶层。
    expect(place(threads, "sub")).toBe("B / A / newC");
    expect(place(patch(threads, "direct", { group: null }), "sub")).toBe("A / newC");

    const writes = threadGroupRetries(threads, unsaved);
    expect(sent(writes)).toEqual(["sub"]);
    const reloaded = patch(store(threads, writes), "direct", { group: null });
    expect(place(reloaded, "sub")).toBe("B / A / newC");
    expect(threadGroupRetries(store(threads, writes), unsaved)).toEqual([]);
  });

  it("moves what is left when the saved thread already left the group", () => {
    const { threads, unsaved } = partlyMoved();
    const left = patch(threads, "direct", { group: null });
    expect(place(store(left, threadGroupRetries(left, unsaved)), "sub")).toBe("B / A / newC");
  });

  it("keeps the first move's time, so a move made between two retries still wins", () => {
    const { threads, unsaved } = partlyMoved();
    const again = threadGroupRetries(threads, unsaved);
    const back = store(
      threads,
      move(threads, "a", null).filter(({ thread: { id } }) => id === "direct"),
    );
    expect(threadGroupRetries(back, again)).toEqual([]);
    expect(threadGroupRetries(back, unsaved)).toEqual([]);
  });

  it.each<[string, (threads: readonly Thread[]) => readonly Thread[]]>([
    ["left its group", (rows) => patch(rows, "sub", { group: null })],
    ["joined another group", (rows) => patch(rows, "sub", { group: B })],
    ["was archived", (rows) => patch(rows, "sub", { archivedAt: "2026-12-26T00:00:00.000Z" })],
    ["is gone", (rows) => rows.filter(({ id }) => id !== "sub")],
    ["had its subgroup moved out", (rows) => store(rows, move(rows, "c", null))],
    ["had its subgroup dissolved", (rows) => store(rows, threadGroupDissolves(rows, "c"))],
    [
      "lost the target group",
      (rows) => patch(patch(rows, "host", { group: null }), "direct", { group: null }),
    ],
  ])("skips a thread that %s", (_, change) => {
    const { threads, unsaved } = partlyMoved();
    expect(threadGroupRetries(change(threads), unsaved)).toEqual([]);
  });

  it("does not move a group under a target that has since gone inside it", () => {
    const { threads, unsaved } = settle(START, move(START, "a", B), ["direct", "sub"]);
    const crossed = store(threads, move(threads, "b", A));
    expect(threadGroupRetries(crossed, unsaved)).toEqual([]);
  });

  it("applies a rename without undoing a newer name or icon", () => {
    const rename = threadGroupReplacements(START, "a", (entry) => ({ ...entry, name: "Release" }));
    const { threads, unsaved } = settle(START, threadGroupWrites(START, rename), ["sub"]);
    const icon = { kind: "emoji", emoji: "🚀" } as const;
    const iconAdded = patch(threads, "sub", { group: { ...inA, icon } });
    expect(threadGroupRetries(iconAdded, unsaved)[0]?.group).toMatchObject({
      icon,
      parents: [{ id: "a", name: "Release" }],
    });

    const renamedAgain = store(
      threads,
      threadGroupReplacements(threads, "a", (entry) => ({ ...entry, name: "Newest" })),
    );
    expect(threadGroupRetries(renamedAgain, unsaved)).toEqual([]);
  });

  describe("a move and a rename that each saved half", () => {
    const icon = sunflower;
    const newLabel = { name: "A-new", icon };
    /** 两端同时操作：`moved` 只存下移动，另一个会话只存下改名。 */
    const crossed = (moved: "direct" | "sub", label: Label = newLabel, start = START) => {
      const other = moved === "direct" ? "sub" : "direct";
      const first = settle(start, move(start, "a", B), [other]);
      const second = settle(start, relabel(start, label), [moved]);
      const threads = first.threads.map((row, index) =>
        row.id === other ? second.threads[index]! : row,
      );
      return { threads, move: first.unsaved, rename: second.unsaved };
    };
    const rows = [thread("direct", parent), thread("sub", inParent), thread("host", B)];

    it.each(
      LABELS.flatMap(([change, label]) =>
        [0, 1, 2, 4].flatMap((failures) =>
          (["direct", "sub"] as const).flatMap((moved) =>
            (["Retry", "the menu"] as const).flatMap((from) =>
              (["move", "rename"] as const).flatMap((first) =>
                [rows, rows.toReversed()].map((start) => ({
                  change,
                  label,
                  failures,
                  moved,
                  from,
                  first,
                  start,
                  order: start.map(({ id }) => id).join(", "),
                })),
              ),
            ),
          ),
        ),
      ),
    )(
      "keeps $change when $moved moved, $from finishes the $first first after $failures failures, $order",
      ({ label, failures, moved, from, first, start }) => {
        const half = crossed(moved, label, start);
        const steps = [
          (all: readonly Thread[]) => (from === "Retry" ? half.move : move(all, "a", B)),
          () => half.rename,
        ];
        const threads = (first === "move" ? steps : steps.toReversed()).reduce(
          (all, unsaved) => retry(all, failAgain(all, unsaved(all), failures)),
          half.threads,
        );
        const direct = groupOf(threads, "direct")!;
        const [target, above] = groupOf(threads, "sub")!.parents!;
        expect(labelOf(direct)).toEqual(label);
        expect(labelOf(above)).toEqual(label);
        expect(direct.parents).toEqual([B]);
        expect(target).toEqual(B);
        expect(above!.placedAt).toBe(direct.placedAt);

        expect(threadGroupRetries(threads, [...half.move, ...half.rename])).toEqual([]);
        expect(threadGroupMoves(threads, "a", B)).toBeNull();
        expect(place(patch(threads, "direct", { group: null }), "sub")).toBe(
          `B / ${label.name} / C`,
        );
      },
    );

    it.each([
      ["renamed", { name: "Newest", icon }],
      ["given another icon", { name: "A-new", icon: rocket }],
      ["left without an icon", { name: "A-new", icon: undefined }],
    ])("keeps a group %s between two failed retries", (_, label) => {
      const start = crossed("direct");
      // 直属会话那份也有图标，清空的图标不能从它那里补回来。
      const before = patch(start.threads, "direct", {
        group: { ...groupOf(start.threads, "direct")!, icon },
      });
      const again = failAgain(before, start.move, 1);
      const threads = patch(before, "sub", { group: { ...C, parents: [{ id: "a", ...label }] } });
      const done = retry(threads, failAgain(threads, again, 1));
      const [target, moved] = groupOf(done, "sub")!.parents!;
      expect(target).toEqual(B);
      expect({ name: moved!.name, icon: moved!.icon }).toEqual(label);
      expect(moved!.placedAt).toBe(groupOf(done, "direct")!.placedAt);
    });

    it("fills in only the unchanged part of a rename that keeps failing", () => {
      const { threads, unsaved } = settle(rows, relabel(rows, newLabel), ["sub"]);
      const cleared = patch(threads, "sub", { group: inA });
      const done = retry(cleared, failAgain(cleared, failAgain(threads, unsaved, 1), 1));
      expect(groupOf(done, "sub")!.parents).toEqual([{ id: "a", name: "A-new" }]);
    });

    it("still renames the group above a thread that changed subgroups inside it", () => {
      const { threads, unsaved } = settle(START, relabel(START, newLabel), ["sub"]);
      const J = { id: "j", name: "J", icon: rocket, placedAt: 7 };
      const joined = patch(threads, "sub", { group: threadSubgroup(A, J) });
      expect(groupOf(retry(joined, unsaved), "sub")).toEqual({
        ...J,
        parents: [{ id: "a", ...newLabel }],
      });
    });

    it("writes nothing for a thread that left or moved on between two failed retries", () => {
      const { threads, move: unsaved } = crossed("direct");
      const again = failAgain(threads, unsaved, 2);
      const sub = (group: ThreadGroup | null) => patch(threads, "sub", { group });
      expect(threadGroupRetries(sub(null), again)).toEqual([]);
      expect(threadGroupRetries(sub(B), again)).toEqual([]);
      expect(threadGroupRetries(store(threads, move(threads, "c", null)), again)).toEqual([]);
    });

    it("never pulls a renamed thread back or brings a group back", () => {
      const { threads, rename: unsaved } = crossed("direct");
      const direct = (group: ThreadGroup | null) => patch(threads, "direct", { group });
      expect(threadGroupRetries(direct(null), unsaved)).toEqual([]);
      expect(threadGroupRetries(direct(B), unsaved)).toEqual([]);
      const subgroup = settle(START, relabel(START, newLabel), ["sub"]);
      const away = store(subgroup.threads, move(subgroup.threads, "c", B));
      expect(threadGroupRetries(away, subgroup.unsaved)).toEqual([]);
      const dissolved = store(subgroup.threads, threadGroupDissolves(subgroup.threads, "a"));
      expect(threadGroupRetries(dissolved, subgroup.unsaved)).toEqual([]);
    });

    it("skips the move when the target is gone and leaves the new name alone", () => {
      const { threads, move: unsaved } = crossed("direct");
      const gone = patch(patch(threads, "host", { group: null }), "direct", { group: null });
      expect(threadGroupRetries(gone, unsaved)).toEqual([]);
      expect(place(gone, "sub")).toBe("A-new / C");
    });
  });

  // 网页表单直接给出打开时和提交时的名称与图标；移动端表单从草稿得出，两边写入的内容相同。
  describe.each<[string, (threads: readonly Thread[], from: Label, to: Label) => Unsaved]>([
    [
      "the web form",
      (threads, from, to) =>
        threadGroupWrites(threads, threadGroupLabelEdits(threads, "a", from, to)),
    ],
    [
      "the mobile form",
      (threads, from, to) => {
        const { originalName, originalIcon } = groupDraft({ id: "a", ...from }, []);
        const next = groupDraft({ id: "a", ...to }, []);
        const changes = threadGroupEdits({ ...next, originalName, originalIcon }, threads as never);
        return threadGroupWrites(threads, changes as never);
      },
    ],
  ])("%s opened while threads hold different names and icons", (_, edit) => {
    const placed = { ...parent, placedAt: 3 };
    const held = (label: Label): ThreadGroup => {
      const { icon: _icon, ...rest } = placed;
      return { ...C, placedAt: 5, parents: [B, { ...rest, ...label }] };
    };
    const shown: Label = { name: "A", icon: rocket };
    const saved: Label = { name: "A-new" };
    const start = [thread("x", held(shown)), thread("y", held(shown))];
    const partial = settle(start, relabel(start, saved), ["y"]);
    const labels = (threads: readonly Thread[]) =>
      threads.map(({ group }) => labelOf(group?.parents?.at(-1) ?? group));

    it("writes nothing when nothing was edited, so the earlier Retry still finishes", () => {
      expect(labels(partial.threads)).toEqual([labelOf(held(saved).parents![1]), shown]);
      expect(edit(partial.threads, shown, shown)).toEqual([]);
      expect(sent(threadGroupRetries(partial.threads, partial.unsaved))).toEqual(["y"]);
      const done = retry(partial.threads, partial.unsaved);
      expect(done.map(({ group }) => group)).toEqual([held(saved), held(saved)]);
    });

    it.each<[string, Label, readonly Label[]]>([
      [
        "the name",
        { ...shown, name: "A-final" },
        [{ name: "A-final" }, { name: "A-final", icon: rocket }],
      ],
      [
        "the icon",
        { ...shown, icon: sunflower },
        [
          { name: "A-new", icon: sunflower },
          { name: "A", icon: sunflower },
        ],
      ],
      [
        "both",
        { name: "A-final", icon: sunflower },
        [
          { name: "A-final", icon: sunflower },
          { name: "A-final", icon: sunflower },
        ],
      ],
    ])("saves only %s and keeps the place and time", (_field, to, expected) => {
      const writes = edit(partial.threads, shown, to);
      expect(writes.map(({ group }) => group)).toEqual(expected.map(held));
    });

    it("clears the icon only where one is left", () => {
      const writes = edit(partial.threads, shown, { name: "A" });
      expect(sent(writes)).toEqual(["y"]);
      expect(writes[0]!.group).toEqual(held({ name: "A" }));
      expect(writes[0]!.group!.parents![1]).not.toHaveProperty("icon");
    });

    it("reads the threads again on save, with those that joined and without those that left", () => {
      const now = [
        ...store(start, relabel(start, saved)),
        thread("joined", { ...placed, ...saved, icon: undefined } as ThreadGroup),
        thread("left", B),
      ];
      const writes = edit(now, shown, { ...shown, icon: sunflower });
      expect(sent(writes)).toEqual(["x", "y", "joined"]);
      const label = { name: "A-new", icon: sunflower };
      expect(labels(store(now, writes)).slice(0, 3)).toEqual([label, label, label]);
    });

    it("retries only what the form edited", () => {
      const writes = edit(partial.threads, shown, { ...shown, name: "A-final" });
      const { threads, unsaved } = settle(partial.threads, writes, ["x"]);
      expect(sent(threadGroupRetries(threads, unsaved))).toEqual(["x"]);
      expect(retry(threads, failAgain(threads, unsaved, 2)).map(({ group }) => group)).toEqual([
        held({ name: "A-final" }),
        held({ name: "A-final", icon: rocket }),
      ]);
    });
  });

  describe("two edits that each saved only some threads", () => {
    const old: Label = { name: "A", icon: rocket };
    const inOld = (label: Label): ThreadGroup => {
      const { icon, name } = label;
      const above = { id: "a", name, placedAt: 3, ...(icon ? { icon } : {}) };
      return { ...C, placedAt: 5, parents: [above] };
    };
    const rowsIn = (ids: string) => Array.from(ids, (id) => thread(id, inOld(old)));
    const edit = (threads: readonly Thread[], to: Label) =>
      threadGroupWrites(threads, threadGroupLabelEdits(threads, "a", old, to));
    /** 只有 `saved` 里的会话保存成功。 */
    const saveOnly = (threads: readonly Thread[], writes: Unsaved, saved: string) =>
      settle(
        threads,
        writes,
        sent(writes).filter((id) => !saved.includes(id)),
      );
    const labelIn = (threads: readonly Thread[], id: string) =>
      labelOf(groupOf(threads, id)!.parents![0]);
    const setLabel = (threads: readonly Thread[], id: string, label: Label) =>
      patch(threads, id, { group: inOld(label) });
    const ORDERS = ["xyz", "xzy", "yxz", "yzx", "zxy", "zyx"];
    const SUBSETS = ["", "x", "y", "z", "xy", "xz", "yz", "xyz"];
    const cleared: Label = { name: "A-new" };
    const final: Label = { ...old, name: "A-final" };

    it.each([...ORDERS, "xy", "yx"])("does not write old labels back, read as %s", (ids) => {
      const first = saveOnly(rowsIn(ids), edit(rowsIn(ids), cleared), "x");
      for (const [to, expected] of [
        [final, { name: "A-final", icon: undefined }],
        [
          { ...old, icon: sunflower },
          { name: "A-new", icon: sunflower },
        ],
      ] as const) {
        const second = saveOnly(first.threads, edit(first.threads, to), "z");
        expect(labelIn(retry(second.threads, second.unsaved), "x")).toEqual(expected);
      }
    });

    it.each(
      SUBSETS.flatMap((first) =>
        SUBSETS.flatMap((second) =>
          ([0, 2] as const).map((failures) => ({ first, second, failures })),
        ),
      ),
    )(
      "keeps the later edit when [$first] then [$second] saved and $failures retries failed",
      ({ first, second, failures }) => {
        const run = (ids: string, to: Label, newerFirst: boolean) => {
          const one = saveOnly(rowsIn(ids), edit(rowsIn(ids), cleared), first);
          const two = saveOnly(one.threads, edit(one.threads, to), second);
          const both = newerFirst ? [two.unsaved, one.unsaved] : [one.unsaved, two.unsaved];
          let left: Unsaved = [];
          const threads = both.reduce((all, unsaved) => {
            const writes = threadGroupRetries(all, failAgain(all, unsaved, failures));
            left = writes;
            return store(all, writes);
          }, two.threads);
          return { labels: ["x", "y", "z"].map((id) => labelIn(threads, id)), left };
        };
        for (const newerFirst of [true, false]) {
          const sameField = ORDERS.map((ids) => run(ids, final, newerFirst));
          const otherField = ORDERS.map((ids) => run(ids, { ...old, icon: sunflower }, newerFirst));
          // 读取顺序不影响结果。
          for (const runs of [sameField, otherField]) {
            expect(new Set(runs.map(({ labels }) => JSON.stringify(labels))).size).toBe(1);
          }
          const names = sameField[0]!.labels.map(({ name }) => name);
          // 后一次改名一个都没保存、又先点了前一次的重试时，分不清是谁改成 A-new 的：保留并提示核对。
          const undecided = !newerFirst && second === "" && first !== "xyz";
          expect(new Set(names)).toEqual(new Set([undecided ? "A-new" : "A-final"]));
          if (undecided) expect(sameField[0]!.left).toEqual([]);
          expect(new Set(otherField[0]!.labels.map(({ name }) => name))).toEqual(
            new Set(["A-new"]),
          );
        }
      },
    );

    it.each(ORDERS)("never copies a third name from another thread, read as %s", (ids) => {
      const { threads, unsaved } = saveOnly(rowsIn(ids), edit(rowsIn(ids), cleared), "zx");
      // 另一端之后只改了 z 的名称；y 的图标没有冲突，照样清空。
      const remote = setLabel(threads, "z", { name: "A-remote" });
      const writes = threadGroupRetries(remote, failAgain(remote, unsaved, 2));
      expect(sent(writes)).toEqual(["y"]);
      expect(labelIn(store(remote, writes), "y")).toEqual({ name: "A", icon: undefined });
      expect(labelIn(store(remote, writes), "z").name).toBe("A-remote");
      expect(threadGroupRetryNotice(writes, mSource)).toMatch(/^Some names or icons changed/);

      const nameOnly = saveOnly(rowsIn(ids), edit(rowsIn(ids), { ...old, name: "A-new" }), "zx");
      const only = setLabel(nameOnly.threads, "z", { ...old, name: "A-remote" });
      expect(threadGroupRetries(only, nameOnly.unsaved)).toEqual([]);
      expect(threadGroupRetryNotice([], mSource)).toMatch(/^Nothing was updated\./);
    });

    it("keeps what was changed on the thread itself and fills in the rest", () => {
      const to = { name: "A-new", icon: sunflower };
      const { threads, unsaved } = saveOnly(rowsIn("xyz"), edit(rowsIn("xyz"), to), "x");
      const renamed = setLabel(threads, "y", { ...old, name: "Mine" });
      const writes = threadGroupRetries(renamed, unsaved);
      // y 自己改过名，z 看不出该跟谁，名称都保留；图标没有冲突。
      expect(labelIn(store(renamed, writes), "y")).toEqual({ name: "Mine", icon: sunflower });
      expect(labelIn(store(renamed, writes), "z")).toEqual({ name: "A", icon: sunflower });
      expect(threadGroupRetryNotice(writes, mSource)).not.toBeNull();

      const noIcon = setLabel(setLabel(threads, "y", { name: "A" }), "z", { name: "A" });
      const kept = retry(noIcon, failAgain(noIcon, unsaved, 2));
      expect(["y", "z"].map((id) => labelIn(kept, id))).toEqual([
        { name: "A-new", icon: undefined },
        { name: "A-new", icon: undefined },
      ]);
    });

    it("notices a saved thread that was changed back to the old name", () => {
      const { threads, unsaved } = saveOnly(rowsIn("xyz"), edit(rowsIn("xyz"), final), "x");
      const back = setLabel(threads, "x", old);
      expect(threadGroupRetries(back, unsaved)).toEqual([]);
      // 重试时才保存成功的 y 也一样。
      const again = saveOnly(threads, threadGroupRetries(threads, unsaved), "y");
      const undone = setLabel(again.threads, "y", old);
      expect(threadGroupRetries(undone, again.unsaved)).toEqual([]);
      expect(sent(threadGroupRetries(again.threads, again.unsaved))).toEqual(["z"]);
    });

    it("does not take differences from before the edit for later changes", () => {
      const start = setLabel(setLabel(rowsIn("xyz"), "x", { name: "Other" }), "y", old);
      const { threads, unsaved } = saveOnly(start, edit(start, final), "y");
      const done = retry(threads, unsaved);
      expect(["x", "y", "z"].map((id) => labelIn(done, id).name)).toEqual([
        "A-final",
        "A-final",
        "A-final",
      ]);
      expect(threadGroupRetryNotice(threadGroupRetries(threads, unsaved), mSource)).toBeNull();
    });

    it("takes the labels above a new place as they are now, or as first sent when unclear", () => {
      const start = [...rowsIn("xyz"), thread("one", B), thread("two", B)];
      const writes = threadGroupWrites(start, threadGroupMoves(start, "a", B)!);
      const { threads, unsaved } = saveOnly(start, writes, "x");
      const target = (rows: readonly Thread[]) =>
        threadGroupRetries(rows, unsaved).map(({ group }) => group!.parents![0]!.name);
      const renamed = patch(threads, "two", { group: { ...B, name: "B-new" } });
      expect(target(renamed)).toEqual(["B-new", "B-new"]);
      expect(threadGroupRetryNotice(threadGroupRetries(renamed, unsaved), mSource)).toBeNull();
      const twice = patch(renamed, "one", { group: { ...B, name: "B-other" } });
      for (const rows of [twice, twice.toReversed()]) {
        expect(target(rows)).toEqual(["B", "B"]);
        expect(threadGroupRetryNotice(threadGroupRetries(rows, unsaved), mSource)).not.toBeNull();
      }
    });

    it("keeps a dissolved group's parent as each thread holds it", () => {
      const { threads, unsaved } = saveOnly(rowsIn("xyz"), edit(rowsIn("xyz"), cleared), "x");
      const lifted = saveOnly(
        threads,
        threadGroupWrites(threads, threadGroupDissolves(threads, "c")),
        "z",
      );
      for (const rows of [lifted.threads, lifted.threads.toReversed()]) {
        const done = retry(rows, lifted.unsaved);
        expect(["x", "y", "z"].map((id) => labelOf(groupOf(done, id)))).toEqual([
          { name: "A-new", icon: undefined },
          old,
          old,
        ]);
        const finished = retry(done, unsaved);
        expect(finished.map(({ group }) => group)).toEqual(
          finished.map(() => ({ id: "a", name: "A-new", placedAt: 3, parents: [] })),
        );
      }
    });

    it("says so when a failed retry also kept something", () => {
      const { threads, unsaved } = saveOnly(rowsIn("xyz"), edit(rowsIn("xyz"), cleared), "x");
      const remote = setLabel(threads, "x", { name: "A-remote" });
      const writes = threadGroupRetries(remote, unsaved);
      const offline = AsyncResult.failure(Cause.fail(new Error("Offline.")));
      const outcome = unsavedThreadGroups(writes, [offline, offline], mSource)!;
      expect(outcome.description).toMatch(/^Not saved: y, z\. Some names or icons changed/);
      expect(outcome.description).toMatch(/Offline\.$/);
    });
  });

  describe("a thread that has yet to join a group", () => {
    const apple: Label = { name: "A", icon: { kind: "emoji", emoji: "🍎" } };
    const live: Label = { name: "Live" };
    const entry = ({ name, icon }: Label) => ({
      id: "a",
      name,
      placedAt: 3,
      ...(icon ? { icon } : {}),
    });
    const inC = (label: Label): ThreadGroup => ({ ...C, placedAt: 5, parents: [entry(label)] });
    const join = (threads: readonly Thread[], id: string, group: ThreadGroup) =>
      threadGroupWrites(threads, [{ thread: threads.find((row) => row.id === id)!, group }]);
    /** 存到服务端再读回来。 */
    const reload = (threads: readonly Thread[]): Thread[] => JSON.parse(JSON.stringify(threads));
    const notice = (threads: readonly Thread[], unsaved: Unsaved) =>
      threadGroupRetryNotice(threadGroupRetries(threads, unsaved), mSource);
    const KEPT = /^Some names or icons changed/;
    const UNCLEAR = /^Threads in this group have different names or icons/;
    const set = (threads: readonly Thread[], id: string, group: ThreadGroup | null) =>
      patch(threads, id, { group });
    const archived = { archivedAt: "2026-12-27T00:00:00.000Z" };

    it.each(
      (["the subgroup", "a new subgroup"] as const).flatMap((into) =>
        ([0, 1, 3] as const).flatMap((failures) =>
          (["x first", "z first"] as const).flatMap((order) =>
            (["local", "remote"] as const).map((other) => ({ into, failures, order, other })),
          ),
        ),
      ),
    )(
      "keeps the parent's later name when joining $into after $failures failed retries, $order, $other",
      ({ into, failures, order, other }) => {
        const z = { ...thread("z", inC(apple)), environmentId: EnvironmentId.make(other) };
        const rows = [thread("x", entry(apple)), z];
        const start = order === "x first" ? rows : rows.toReversed();
        const target = into === "the subgroup" ? C : { id: "n", name: "New" };
        const unsaved = join(start, "x", threadSubgroup(entry(apple), { ...target, placedAt: 5 }));
        // 两次编辑各只存进一条：x 清了图标，z 之后又改了名称和图标。
        const edit = (threads: readonly Thread[], to: Label, only: string) =>
          settle(
            threads,
            threadGroupWrites(threads, threadGroupLabelEdits(threads, "a", apple, to)),
            only === "x" ? ["z"] : ["x"],
          ).threads;
        const later = { name: "Z", icon: { kind: "emoji", emoji: "🍒" } } as const;
        const threads = edit(edit(start, { name: "X" }, "x"), later, "z");
        const again = failAgain(threads, unsaved, failures);

        const done = reload(retry(threads, again));
        expect(groupOf(done, "x")).toEqual({
          ...target,
          placedAt: 5,
          parents: [entry({ name: "X" })],
        });
        expect(groupOf(done, "z")).toEqual(inC(later));
        expect(notice(threads, again)).toMatch(KEPT);
        expect(threadGroupRetries(done, again)).toEqual([]);
        expect(place(set(done, "z", null), "x")).toBe(`X / ${target.name}`);
      },
    );

    it("keeps only what was changed on the thread and takes the rest from the group", () => {
      const start = [thread("x", entry(apple)), thread("z", inC(apple))];
      const unsaved = join(start, "x", inC(apple));
      const renamed = set(start, "x", entry({ ...apple, name: "Mine" }));
      const both = set(renamed, "z", inC({ name: "Theirs" }));
      expect(groupOf(retry(both, unsaved), "x")).toEqual(inC({ name: "Mine" }));
      expect(notice(both, unsaved)).toMatch(KEPT);
      // 名称只有 x 改过，x 的就是最新的，不用提示。
      const threads = set(renamed, "z", inC({ name: "A" }));
      expect(groupOf(retry(threads, unsaved), "x")).toEqual(inC({ name: "Mine" }));
      expect(notice(threads, unsaved)).toBeNull();
      expect(groupOf(retry(renamed, unsaved), "x")).toEqual(inC({ ...apple, name: "Mine" }));
      expect(notice(renamed, unsaved)).toBeNull();
      const cleared = set(start, "x", entry({ name: "A" }));
      expect(groupOf(retry(cleared, unsaved), "x")).toEqual(inC({ name: "A" }));
    });

    it("keeps its own copy of a parent when the group's threads disagree about it", () => {
      const start = [thread("x", entry(apple)), thread("y", inC(apple)), thread("z", inC(apple))];
      const unsaved = join(start, "x", inC(apple));
      const cherry = { name: "Y", icon: { kind: "emoji", emoji: "🍒" } } as const;
      const split = set(set(start, "y", inC(cherry)), "z", inC(live));
      for (const threads of [split, split.toReversed()]) {
        expect(groupOf(retry(threads, unsaved), "x")).toEqual(inC(apple));
        expect(notice(threads, unsaved)).toMatch(UNCLEAR);
      }
    });

    describe.each<[string, (threads: readonly Thread[], id: string) => readonly Thread[]]>([
      ["left", (rows, id) => set(rows, id, null)],
      ["moved to another group", (rows, id) => set(rows, id, B)],
      ["was archived", (rows, id) => patch(rows, id, archived)],
      ["is gone", (rows, id) => rows.filter((row) => row.id !== id)],
    ])("after the thread that showed the group's name %s", (_, leave) => {
      const start = [
        thread("x", null),
        thread("z", entry(apple)),
        thread("y", entry(live)),
        thread("last", { ...B, placedAt: 1 }),
      ];
      it.each([0, 2])("takes the name still in use, after %s failed retries", (failures) => {
        for (const rows of [start, start.toReversed()]) {
          const unsaved = join(rows, "x", { ...entry(apple), parents: [] });
          const threads = leave(rows, "z");
          const again = failAgain(threads, unsaved, failures);
          const done = reload(retry(threads, again));
          expect(groupOf(done, "x")).toEqual({ ...entry(live), parents: [] });
          expect(notice(threads, again)).toBeNull();
          expect(threadGroupRetries(done, again)).toEqual([]);
          expect(threadGroupRetries(leave(threads, "y"), again)).toEqual([]);
        }
      });

      it("takes it above a subgroup, old or new, and above a group moved there", () => {
        const inside = (label: Label, id = "c") => ({ ...inC(label), id });
        const joined = [
          thread("x", null),
          thread("z", inside(apple)),
          thread("y", inside(live)),
          thread("last", { ...B, placedAt: 1 }),
        ];
        const parentOf = (threads: readonly Thread[], id: string) => groupOf(threads, id)!.parents;
        const left = leave(joined, "z");
        for (const target of [inside(apple), inside(apple, "n")]) {
          const unsaved = join(joined, "x", target);
          expect(parentOf(retry(left, unsaved), "x")).toEqual([entry(live)]);
          expect(notice(left, unsaved)).toBeNull();
        }
        const moving = patch(start, "x", { group: C });
        const moved = settle(moving, move(moving, "c", entry(apple)), ["x"]);
        const rest = leave(moved.threads, "z");
        expect(parentOf(retry(rest, failAgain(rest, moved.unsaved, 2)), "x")).toEqual([
          entry(live),
        ]);
      });

      it("uses a name still in use and says so when the others disagree", () => {
        const more = [...start, thread("w", entry({ name: "Other" }))];
        const unsaved = join(more, "x", { ...entry(apple), parents: [] });
        const threads = leave(more, "z");
        for (const rows of [threads, threads.toReversed()]) {
          expect(groupOf(retry(rows, unsaved), "x")).toEqual({
            ...entry({ name: "Other" }),
            parents: [],
          });
          expect(notice(rows, unsaved)).toMatch(UNCLEAR);
        }
      });
    });

    it.each<[string, Label, Label, Label]>([
      ["nothing changed", apple, live, apple],
      ["one thread was renamed", { ...apple, name: "New" }, live, { ...apple, name: "New" }],
      ["one lost its icon", { name: "A" }, apple, { name: "A" }],
      ["both got the same name", live, live, live],
    ])("takes the group's current name when %s", (_, z, y, expected) => {
      const start = [thread("x", null), thread("z", entry(apple)), thread("y", entry(y))];
      const unsaved = join(start, "x", { ...entry(apple), parents: [] });
      const threads = set(start, "z", entry(z));
      for (const rows of [threads, threads.toReversed()]) {
        expect(groupOf(retry(rows, unsaved), "x")).toEqual({ ...entry(expected), parents: [] });
        expect(notice(rows, unsaved)).toBeNull();
      }
    });

    it("tells threads with the same id on two machines apart", () => {
      const remote = { ...thread("x", entry(live)), environmentId: EnvironmentId.make("remote") };
      const start = [thread("x", null), remote, thread("z", entry(apple))];
      const unsaved = threadGroupWrites(start, [
        { thread: start[0]!, group: { ...entry(apple), parents: [] } },
      ]);
      const left = set(start, "z", null);
      for (const rows of [left, left.toReversed()]) {
        const [write, ...rest] = threadGroupRetries(rows, failAgain(rows, unsaved, 1));
        expect(rest).toEqual([]);
        expect(write!.thread.environmentId).toBe(environmentId);
        expect(write!.group).toEqual({ ...entry(live), parents: [] });
      }
    });

    it("does not take what an earlier retry wrote for a later rename", () => {
      const start = [
        thread("w", null),
        thread("x", null),
        thread("y", entry(live)),
        thread("z", entry(apple)),
      ];
      const target = { ...entry(apple), parents: [] };
      const both = threadGroupWrites(
        start,
        start.slice(0, 2).map((row) => ({ thread: row, group: target })),
      );
      const left = set(start, "z", null);
      const half = settle(left, threadGroupRetries(left, both), ["x"]);
      expect(groupOf(half.threads, "w")).toEqual({ ...entry(live), parents: [] });
      const renamed = set(half.threads, "y", entry({ name: "Newest" }));
      expect(groupOf(retry(renamed, half.unsaved), "x")).toEqual({
        ...entry({ name: "Newest" }),
        parents: [],
      });
      expect(notice(renamed, half.unsaved)).toBeNull();
    });

    it("does not take a name an earlier retry left alone for a later rename", () => {
      const start = [
        thread("w", entry({ name: "A" })),
        thread("x", entry({ name: "A" })),
        thread("y", inC({ name: "A" })),
        thread("z", inC(apple)),
      ];
      const both = threadGroupWrites(
        start,
        start.slice(0, 2).map((row) => ({ thread: row, group: inC(live) })),
      );
      const half = settle(start, threadGroupRetries(start, both), ["x"]);
      expect(groupOf(half.threads, "w")).toEqual(inC({ name: "A" }));
      const renamed = set(half.threads, "y", inC({ name: "Newest" }));
      expect(groupOf(retry(renamed, half.unsaved), "x")).toEqual(inC({ name: "Newest" }));
      expect(notice(renamed, half.unsaved)).toBeNull();
    });

    /** 只有 `ids` 保存成功；两台设备上可以有同 ID 的会话。 */
    const save = (threads: readonly Thread[], writes: Unsaved, ...ids: string[]) => {
      const key = ({ thread }: Write) => `${thread.environmentId}:${thread.id}`;
      const saved = (index: number) => ids.includes(key(writes[index]!));
      const done = writes.filter((_, index) => saved(index));
      expect(done).toHaveLength(ids.length);
      return { threads: store(threads, done), unsaved: unsavedThreadGroupWrites(writes, saved) };
    };
    const joinAll = (threads: readonly Thread[], ids: string, group: ThreadGroup) =>
      threadGroupWrites(
        threads,
        threads.filter((row) => ids.includes(row.id)).map((row) => ({ thread: row, group })),
      );
    const cherry: Label = { name: "A", icon: { kind: "emoji", emoji: "🍒" } };

    describe.each<[string, Label, Label, Label]>([
      ["icon", apple, { name: "A" }, cherry],
      ["name", live, { name: "A" }, { name: "Newest" }],
    ])("whose %s was changed to the one first chosen", (_, mine, chosen, newest) => {
      it.each(
        [0, 2].flatMap((failures) => [false, true].map((reversed) => ({ failures, reversed }))),
      )("is still a later change after it is saved, %o", ({ failures, reversed }) => {
        const y = { ...thread("x", inC(mine)), environmentId: EnvironmentId.make("remote") };
        const rows = [thread("x", inC(mine)), y, thread("z", entry(chosen))];
        const start = reversed ? rows.toReversed() : rows;
        const unsaved = joinAll(start, "x", { ...entry(chosen), parents: [] });
        const edited = start.map((row) => {
          if (row.id === "z") return { ...row, group: entry(newest) };
          return row.environmentId === environmentId ? { ...row, group: inC(chosen) } : row;
        });
        const one = threadGroupRetries(edited, failAgain(edited, unsaved, failures));
        const half = save(edited, one, "local:x");
        const again = failAgain(half.threads, half.unsaved, failures);
        const [write, ...rest] = threadGroupRetries(half.threads, again);
        expect(rest).toEqual([]);
        expect(write!.thread.environmentId).toBe("remote");
        expect(write!.group).toEqual({ ...entry(mine), parents: [] });
        expect(notice(half.threads, again)).toMatch(UNCLEAR);
      });
    });

    it("keeps an icon that was removed and put back between failed retries", () => {
      const start = [thread("x", inC(apple)), thread("z", entry({ name: "A" }))];
      const unsaved = join(start, "x", { ...entry({ name: "A" }), parents: [] });
      const again = failAgain(set(start, "x", inC({ name: "A" })), unsaved, 1);
      expect(groupOf(retry(start, again), "x")).toEqual({ ...entry(apple), parents: [] });
    });

    describe("once a retry has seen a change", () => {
      const remote = { environmentId: EnvironmentId.make("remote") };
      const ROUNDS = [1, 3].flatMap((failures) =>
        [false, true].map((reversed) => ({ failures, reversed })),
      );
      const FIELDS: [string, Label, Label, Label][] = [
        ["icon", apple, { name: "A" }, cherry],
        ["name", live, { name: "A" }, { name: "Newest" }],
      ];
      const top = (label: Label) => ({ ...entry(label), parents: [] });

      it.each(
        [
          {
            what: "icon",
            to: { name: "New" },
            seen: { name: "A" },
            kept: { ...apple, name: "New" },
          },
          {
            what: "name",
            to: { ...cherry, name: "New" },
            seen: { ...apple, name: "New" },
            kept: cherry,
          },
        ].flatMap((row) => ROUNDS.map((round) => ({ ...row, ...round }))),
      )("keeps the old $what put back over the one being saved, %o", (row) => {
        const rows = [thread("x", inC(apple)), { ...thread("x", inC(apple)), ...remote }];
        const start = row.reversed ? rows.toReversed() : rows;
        const unsaved = threadGroupWrites(
          start,
          threadGroupLabelEdits(start, "a", entry(apple), row.to),
        );
        const change = (label: Label) =>
          start.map((t) => (t.environmentId === environmentId ? { ...t, group: inC(label) } : t));
        const again = failAgain(change(row.seen), unsaved, row.failures);
        const done = retry(change(apple), again);
        expect(done.map(({ group }) => group)).toEqual([inC(row.kept), inC(row.kept)]);
        expect(notice(change(apple), again)).toMatch(KEPT);
      });

      describe.each(FIELDS)("to the %s", (_, mine, chosen, newest) => {
        it.each(ROUNDS)("keeps it while the group is away from that parent, %o", (round) => {
          const inB = (label: Label) => ({ ...B, placedAt: 1, parents: [entry(label)] });
          const rows = (x: Label, c: ThreadGroup) => {
            const all = [thread("x", inB(x)), { ...thread("x", c), ...remote }];
            return round.reversed ? all.toReversed() : all;
          };
          const start = rows(mine, inC(chosen));
          const unsaved = threadGroupWrites(start, [
            { thread: start.find((t) => t.environmentId === environmentId)!, group: inC(chosen) },
          ]);
          const away = rows(chosen, { ...C, placedAt: 6, parents: [] });
          const again = failAgain(away, unsaved, round.failures);
          const back = rows(mine, { ...inC(chosen), placedAt: 7 });
          const [write, ...rest] = threadGroupRetries(back, again);
          expect(rest).toEqual([]);
          expect(write!.thread.environmentId).toBe(environmentId);
          expect(write!.group).toEqual({ ...inC(mine), placedAt: 7 });
          expect(notice(back, again)).toBeNull();
        });

        it.each(ROUNDS.flatMap((round) => [true, false].map((partly) => ({ ...round, partly }))))(
          "remembers it on a thread that was already saved, %o",
          (round) => {
            const rows = [
              { ...thread("x", inC(mine)), ...remote },
              thread("x", inC(mine)),
              thread("q", inC(mine)),
              thread("z", entry(chosen)),
            ];
            const start = round.reversed ? rows.toReversed() : rows;
            const half = save(start, joinAll(start, "xq", top(chosen)), "remote:x");
            const change = (threads: readonly Thread[], label: Label) =>
              threads.map((t) =>
                t.environmentId === environmentId ? t : { ...t, group: top(label) },
              );
            const seen = change(set(half.threads, "z", entry(newest)), mine);
            let next = { threads: seen, unsaved: failAgain(seen, half.unsaved, round.failures) };
            if (round.partly) next = save(seen, threadGroupRetries(seen, next.unsaved), "local:q");
            const again = failAgain(next.threads, next.unsaved, round.failures);
            const cleared = change(next.threads, chosen);
            const writes = threadGroupRetries(cleared, again);
            expect(
              writes.map(({ thread: { environmentId, id }, group }) => [environmentId, id, group]),
            ).toEqual(
              (round.partly ? ["x"] : round.reversed ? ["q", "x"] : ["x", "q"]).map((id) => [
                environmentId,
                id,
                top(mine),
              ]),
            );
            expect(notice(cleared, again)).toMatch(UNCLEAR);
          },
        );

        it.each(ROUNDS)("does not count what the retries saved themselves, %o", (round) => {
          const rows = [..."pqx"].map((id) => thread(id, inC(mine)));
          const all = [...rows, thread("z", entry(chosen))];
          const start = round.reversed ? all.toReversed() : all;
          let next = save(start, joinAll(start, "pqx", top(chosen)), "local:p");
          const again = failAgain(next.threads, next.unsaved, round.failures);
          next = save(next.threads, threadGroupRetries(next.threads, again), "local:q");
          const renamed = set(next.threads, "z", entry(newest));
          const last = failAgain(renamed, next.unsaved, round.failures);
          expect(groupOf(retry(renamed, last), "x")).toEqual(top(newest));
          expect(notice(renamed, last)).toBeNull();
        });

        it.each(ROUNDS)("counts it on a thread that came into the group later, %o", (round) => {
          const rows = [thread("x", inC(mine)), thread("w", null), thread("z", entry(chosen))];
          const start = round.reversed ? rows.toReversed() : rows;
          const came = set(start, "w", top(chosen));
          const unsaved = joinAll(start, "x", top(chosen));
          expect(groupOf(retry(came, unsaved), "x")).toEqual(top(chosen));
          const again = failAgain(came, unsaved, round.failures);
          const changed = set(came, "w", top(mine));
          expect(groupOf(retry(changed, again), "x")).toEqual(top(mine));
          expect(notice(changed, again)).toBeNull();
        });
      });

      it("does not count a saved name that a thread joining later copied", () => {
        const start = [thread("p", null), thread("w", null), thread("x", null)];
        const half = save(start, joinAll(start, "px", top(live)), "local:p");
        const came = set(half.threads, "w", top(live));
        const again = failAgain(came, half.unsaved, 1);
        const renamed = set(came, "p", top({ name: "Newest" }));
        expect(groupOf(retry(renamed, again), "x")).toEqual(top({ name: "Newest" }));
        expect(notice(renamed, again)).toBeNull();
      });
    });

    describe("once that group was moved under a parent the thread did not choose", () => {
      const top: ThreadGroup = { ...C, placedAt: 2 };
      /** x 加入顶层的 C 失败，之后 C 移到 A 下面，只有 z 存下了新位置。 */
      const moved = (x: ThreadGroup | null, one: Label, two: Label, reversed = false) => {
        const rows = [
          thread("x", x),
          { ...thread("x", entry(one)), environmentId: EnvironmentId.make("remote") },
          thread("w", entry(two)),
          thread("z", top),
        ];
        const start = reversed ? rows.toReversed() : rows;
        const unsaved = threadGroupWrites(start, [
          { thread: start.find((row) => row.group === x)!, group: top },
        ]);
        return {
          threads: set(start, "z", { ...top, placedAt: 5, parents: [entry(one)] }),
          unsaved,
        };
      };
      const SKIPPED = /^Skipped: x\. .*Choose their group again\.$/;
      const DISAGREE: [string, Label, Label][] = [
        ["names and icons", apple, { name: "Other" }],
        ["names", apple, { ...apple, name: "Other" }],
        ["icons", apple, { name: "A" }],
        ["icons, one of them newer,", apple, cherry],
      ];

      it.each(
        DISAGREE.flatMap(([what, one, two]) =>
          [0, 2].flatMap((failures) =>
            [false, true].map((reversed) => ({ what, one, two, failures, reversed })),
          ),
        ),
      )("skips it and names it when $what differ there, %o", ({ one, two, failures, reversed }) => {
        for (const x of [null, B]) {
          const { threads, unsaved } = moved(x, one, two, reversed);
          const again =
            failures > 0 ? unsavedThreadGroupWrites(unsaved, () => false, true) : unsaved;
          expect(threadGroupRetries(threads, again)).toHaveLength(0);
          expect(notice(threads, again)).toMatch(SKIPPED);
          expect(retry(threads, again)).toEqual(threads);
        }
      });

      it.each(DISAGREE)("keeps its own copy of that parent when %s differ there", (_, one, two) => {
        for (const reversed of [false, true]) {
          const { threads, unsaved } = moved(entry(live), one, two, reversed);
          const again = failAgain(threads, unsaved, 2);
          const [write, ...rest] = threadGroupRetries(threads, again);
          expect(rest).toEqual([]);
          expect(write!.group).toEqual(inC(live));
          expect(notice(threads, again)).toMatch(UNCLEAR);
        }
      });

      it("uses that parent's name and icon when its threads agree", () => {
        for (const x of [null, entry(apple)]) {
          const { threads, unsaved } = moved(x, apple, apple);
          expect(threadGroupRetries(threads, unsaved)[0]!.group).toEqual(inC(apple));
          expect(notice(threads, unsaved)).toBeNull();
        }
      });

      it("saves the others, names the skipped ones once and retries only what failed", () => {
        const names = ["p", "q", "r", "s"];
        const start = [
          ...names.map((id) => thread(id, null)),
          thread("x", entry(live)),
          thread("y", entry(live)),
          thread("z", top),
          thread("w", entry(apple)),
        ];
        const unsaved = joinAll(start, "pqrsxy", top);
        const threads = set(start, "z", inC(apple));
        const writes = threadGroupRetries(threads, unsaved);
        expect(sent(writes)).toEqual(["x", "y"]);
        const saved = AsyncResult.success(undefined);
        const offline = AsyncResult.failure(Cause.fail(new Error("Offline.")));
        const outcome = unsavedThreadGroups(writes, [saved, offline], mSource)!;
        expect(outcome.description).toMatch(
          /^Saved 1 of 2\. Not saved: y\. Threads in this group .* Skipped: p, q, r and 1 more\. .* Offline\.$/,
        );
        const after = store(threads, writes.slice(0, 1));
        const last = threadGroupRetries(after, outcome.unsaved);
        expect(sent(last)).toEqual(["y"]);
        expect(last[0]!.group).toEqual(inC(live));
        expect(threadGroupRetryNotice(last, mSource)).toMatch(UNCLEAR);
        expect(threadGroupRetryNotice(last, mSource)).not.toMatch(/Skipped/);
        for (const id of names) expect(groupOf(store(after, last), id)).toBeNull();
      });

      it("treats a group moved below it the same way", () => {
        const start = [
          thread("x", top),
          thread("y", { ...top, parents: [entry(live)] }),
          thread("b", { ...B, placedAt: 1 }),
          thread("w", entry(apple)),
        ];
        const unsaved = move(start, "c", B);
        const { placedAt } = unsaved[0]!.move!;
        const above = { ...B, placedAt: placedAt + 1 };
        const threads = set(start, "b", { ...above, parents: [entry(apple)] });
        const writes = threadGroupRetries(threads, unsaved);
        expect(writes.map(({ thread: { id }, group }) => [id, group])).toEqual([
          ["y", { ...top, placedAt, parents: [entry(live), above] }],
        ]);
        expect(threadGroupRetryNotice(writes, mSource)).toMatch(/^Threads in this .* Skipped: x\./);
      });
    });
  });

  it("renames archived threads from the web form only", () => {
    const rows = [thread("open", A), { ...thread("old", inA), archivedAt: "2026-12-26" }];
    const to = { name: "Release" };
    expect(sent(threadGroupLabelEdits(rows, "a", A, to))).toEqual(["open", "old"]);
    const draft = { ...groupDraft(A, []), ...to };
    expect(sent(threadGroupEdits(draft, rows as never))).toEqual(["open"]);
  });

  describe("a dissolve that saved only some threads", () => {
    const dissolve = (threads: readonly Thread[], id: string) =>
      threadGroupWrites(threads, threadGroupDissolves(threads, id));
    /** 解散 C 只有 y 保存；`sub` 在 C 的子组里，也没保存。 */
    const half = (threads: readonly Thread[]) =>
      settle(threads, dissolve(threads, "c"), ["x", "sub"]);
    const rows = [
      thread("x", inParent),
      thread("y", inParent),
      thread("sub", threadSubgroup(inParent, { id: "d", name: "D" })),
      thread("host", B),
    ];

    it.each(
      LABELS.flatMap(([change, label]) =>
        [0, 1, 2, 4].flatMap((failures) =>
          (["x first", "y first"] as const).flatMap((order) =>
            (["before", "during"] as const).map((when) => ({
              change,
              label,
              failures,
              order,
              when,
            })),
          ),
        ),
      ),
    )(
      "keeps $change saved $when it after $failures failed retries, $order",
      ({ label, failures, order, when }) => {
        const start = order === "x first" ? rows : rows.toReversed();
        // 改名没存进 y。
        const renamed = settle(start, relabel(start, label), ["y"]);
        const lifted = half(when === "before" ? renamed.threads : start);
        const threads = lifted.threads.map((row, index) =>
          row.id === "y" ? row : renamed.threads[index]!,
        );
        const unsaved = failAgain(threads, lifted.unsaved, failures);
        expect(sent(threadGroupRetries(threads, unsaved)).toSorted()).toEqual(["sub", "x"]);

        const done = retry(threads, unsaved);
        expect(groupOf(done, "x")).toEqual({ id: "a", ...label, parents: [] });
        expect(groupOf(done, "sub")).toMatchObject({ id: "d", name: "D" });
        expect(groupOf(done, "sub")!.parents).toEqual([{ id: "a", ...label }]);
        expect(threadGroupRetries(done, unsaved)).toEqual([]);

        // 没改成名称的 y 已经离开 C，补名称时留在 A。
        const finished = retry(done, failAgain(done, renamed.unsaved, failures));
        expect(groupOf(finished, "y")).toEqual({ id: "a", ...label, parents: [] });
        expect(threadGroupRetries(finished, renamed.unsaved)).toEqual([]);
        const gone = patch(done, "y", { group: null });
        expect(threadGroupTree(gone).get("a")).toEqual({ id: "a", ...label });
      },
    );

    it.each([
      ["renamed", { name: "Newest", icon: rocket }],
      ["given another icon", { name: "A", icon: sunflower }],
      ["left without an icon", { name: "A" }],
    ])("keeps a parent %s between two failed retries", (_, label) => {
      const { threads, unsaved } = half(rows);
      const again = failAgain(threads, unsaved, 1);
      const changed = patch(threads, "x", {
        group: { ...C, parents: [{ id: "a", ...label }] },
      });
      const done = retry(changed, failAgain(changed, again, 1));
      expect(groupOf(done, "x")).toEqual({ id: "a", ...label, parents: [] });
    });

    it("follows the parent group to where it is now, and keeps the name", () => {
      const renamed = settle(rows, relabel(rows, { name: "A-new", icon: sunflower }), ["y"]);
      const { threads, unsaved } = half(renamed.threads);
      const moved = settle(threads, move(threads, "a", B), ["x", "sub"]).threads;
      const done = retry(moved, failAgain(moved, unsaved, 2));
      expect(groupOf(done, "x")).toMatchObject({ id: "a", name: "A-new", parents: [B] });
      expect(place(patch(done, "y", { group: null }), "x")).toBe("B / A-new");
    });

    it.each<[string, (threads: readonly Thread[]) => readonly Thread[]]>([
      ["left the group", (all) => patch(all, "x", { group: null })],
      ["joined another group", (all) => patch(all, "x", { group: B })],
      ["was archived", (all) => patch(all, "x", { archivedAt: "2026-12-26T00:00:00.000Z" })],
      [
        "had the group moved away",
        (all) => {
          const more = [...all, thread("late", inParent)];
          return settle(more, move(more, "c", B), ["x", "sub"]).threads;
        },
      ],
      ["had the parent dissolved too", (all) => store(all, threadGroupDissolves(all, "a"))],
    ])("writes nothing for a thread that %s", (_, change) => {
      const { threads, unsaved } = half(rows);
      const again = failAgain(threads, unsaved, 1);
      expect(sent(threadGroupRetries(change(threads), again))).not.toContain("x");
      expect(sent(threadGroupRetries(change(threads), unsaved))).not.toContain("x");
    });

    it("does not take a thread out of a top-level group that has since moved", () => {
      const top = [thread("x", C), thread("y", C), thread("host", B)];
      const { threads, unsaved } = half(top);
      expect(groupOf(retry(threads, unsaved), "x")).toBeNull();
      const late = [...threads, thread("late", C)];
      const moved = settle(late, move(late, "c", B), ["x"]).threads;
      expect(threadGroupRetries(moved, unsaved)).toEqual([]);
    });

    // 手动加入别的组和解散不同：显示的是目标组现在的名称，会话照它存。
    it.each([
      ["the parent", parent],
      ["a sibling", threadSubgroup(parent, { id: "s", name: "S" })],
    ])("still takes the group's own labels when a thread is moved to %s", (_, target) => {
      const start = [thread("y", target), thread("x", inParent)];
      const joins = threadGroupWrites(start, [{ thread: start[1]!, group: target }]);
      const label = { name: "A-new", icon: sunflower };
      const renamed = settle(start, relabel(start, label), ["x"]).threads;
      const done = retry(renamed, failAgain(renamed, joins, 2));
      expect(groupOf(done, "x")).toMatchObject({ id: target.id });
      expect(place(patch(done, "y", { group: null }), "x")).toBe(
        target === parent ? "A-new" : "A-new / S",
      );
      expect(threadGroupTree(patch(done, "y", { group: null })).get("a")).toMatchObject(label);
    });
  });

  it("does not bring back a new group whose save may have gone through", () => {
    const rows = [thread("one", null), thread("two", null)];
    const created = threadGroupWrites(
      rows,
      rows.map((row) => ({ thread: row, group: { id: "new", name: "New" } })),
    );
    const failure = (error: Error) => AsyncResult.failure(Cause.fail(error));
    const offline = { environmentId, message: "Box is not connected." };
    const notSent = failure(new EnvironmentRpcUnavailableError(offline));
    const lost = failure(new EnvironmentRpcUnavailableError({ ...offline, outcomeUnknown: true }));
    const refused = failure(new Error("The thread group changed. Try again."));
    const unsavedAfter = (...results: (typeof lost)[]) =>
      unsavedThreadGroups(created, results, mSource)!.unsaved;

    // 两条其实都已保存，随后这个组被解散，会话看起来又和写入前一样。
    expect(threadGroupRetries(rows, unsavedAfter(lost, lost))).toEqual([]);
    expect(threadGroupRetries(rows, unsavedAfter(refused, lost))).toEqual([]);
    expect(sent(threadGroupRetries(rows, unsavedAfter(notSent, refused)))).toEqual(["one", "two"]);
    // 组还在就照常补齐。
    const half = patch(rows, "one", { group: { id: "new", name: "New" } });
    expect(sent(threadGroupRetries(half, unsavedAfter(lost, lost)))).toEqual(["two"]);
  });

  it("finishes a dissolve, but not into a parent that is gone", () => {
    const rows = [...START, thread("other", inA)];
    const { threads, unsaved } = settle(
      rows,
      threadGroupWrites(rows, threadGroupDissolves(rows, "c")),
      ["other"],
    );
    expect(place(store(threads, threadGroupRetries(threads, unsaved)), "other")).toBe("A");
    const dissolved = store(threads, threadGroupDissolves(threads, "a"));
    expect(threadGroupRetries(dissolved, unsaved)).toEqual([]);
  });

  it("joins a group where it is now, and only creates one that was never saved", () => {
    const loose = [...START, thread("one", null), thread("two", null)];
    const joins = threadGroupWrites(loose, [{ thread: loose[3]!, group: A }]);
    const moved = store(loose, move(loose, "a", B));
    expect(place(store(moved, threadGroupRetries(moved, joins)), "one")).toBe("B / A");
    const gone = moved.filter(({ id }) => id !== "direct" && id !== "sub");
    expect(threadGroupRetries(gone, joins)).toEqual([]);

    const created = threadGroupWrites(loose, [
      { thread: loose[3]!, group: threadSubgroup(A, { id: "new", name: "New" }) },
      { thread: loose[4]!, group: threadSubgroup(A, { id: "new", name: "New" }) },
    ]);
    const none = settle(loose, created, ["one", "two"]);
    const inMoved = store(none.threads, move(none.threads, "a", B));
    expect(place(store(inMoved, threadGroupRetries(inMoved, none.unsaved)), "one")).toBe(
      "B / A / New",
    );
    const half = settle(loose, created, ["two"]);
    expect(place(store(half.threads, threadGroupRetries(half.threads, half.unsaved)), "two")).toBe(
      "A / New",
    );
    const dissolved = store(half.threads, threadGroupDissolves(half.threads, "new"));
    expect(threadGroupRetries(dissolved, half.unsaved)).toEqual([]);
  });

  describe("while other changes are still saving", () => {
    const rows = [...START, thread("loose", null)];
    const join = (shown: readonly Thread[], group: ThreadGroup) =>
      threadGroupWrites(rows, [{ thread: shown[3]!, group }], shown);

    it.each<[string, (threads: readonly Thread[]) => readonly Write[], ThreadGroup]>([
      ["name and icon", (shown) => relabel(shown, { name: "A-new", icon: sunflower }), A],
      ["place", (shown) => move(shown, "a", B), { ...A, parents: [] }],
    ])("joins a group with the %s the server has", (_, change, saved) => {
      const shown = store(rows, change(rows));
      const writes = join(shown, threadGroupTree(shown).get("a")!);
      expect(writes[0]!.group).toEqual(saved);
      const again = threadGroupRetries(rows, writes, shown);
      expect(threadGroupRetries(rows, again)[0]!.group).toEqual(saved);
    });

    it("keeps a name typed for the group", () => {
      const shown = store(rows, relabel(rows, { name: "A-new" }));
      expect(join(shown, { ...A, name: "Mine" })[0]!.group).toEqual({ ...A, name: "Mine" });
    });

    it("retries from where the thread fell back to when its own earlier move failed", () => {
      const shown = patch(rows, "loose", { group: B });
      const [write] = threadGroupRetries(rows, join(shown, A));
      expect(write).toMatchObject({ thread: { group: null }, group: A });
    });

    it("retries into a group that is still being created, but does not create it", () => {
      const made = { id: "new", name: "New" };
      const shown = patch(rows, "direct", { group: made });
      const writes = join(shown, made);
      expect(threadGroupRetries(rows, writes, shown)[0]!.group).toEqual(made);
      expect(threadGroupRetries(rows, writes)).toEqual([]);
    });
  });

  it("says how much was saved, names three threads and gives each kind of reason once", () => {
    const threads = ["one", "two", "three", "four", "five"].map((id) => thread(id, A));
    const writes = move([...threads, thread("target", B)], "a", B);
    const failure = (message: string) => AsyncResult.failure(Cause.fail(new Error(message)));
    const results = [
      AsyncResult.success(undefined),
      failure("The thread group changed. Try again."),
      failure("The thread group changed. Try again."),
      failure("Offline."),
      null,
    ];
    expect(unsavedThreadGroups(writes, results, mSource)).toMatchObject({
      description:
        "Saved 1 of 5. Not saved: two, three, four and 1 more. The thread group changed. Try again. Offline.",
      unsaved: writes.slice(1),
      failed: [{ conflict: true }, { conflict: true }, { conflict: false }, { conflict: false }],
    });
    expect(unsavedThreadGroups(writes.slice(4), [null], mSource)?.description).toBe(
      "Not saved: five. Update the server to use subgroups",
    );
    expect(unsavedThreadGroups(writes.slice(0, 1), results.slice(0, 1), mSource)).toBeNull();
  });
});
