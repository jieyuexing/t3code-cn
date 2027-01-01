import { mSource } from "gt-react";
import { researchTagFor } from "@t3tools/client-runtime/state/research-threads";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { makeThreadFixture } from "~/test-fixtures";
import type { Thread } from "~/types";

import { resolveResearchCopy } from "./copy.cn";
import { researchMenuItems } from "./researchMenu.cn";

const thread = (id: string, childOf?: Thread) => {
  const made = makeThreadFixture({ id: ThreadId.make(id) });
  return childOf
    ? { ...made, source: { ...made.source, tags: [researchTagFor(childOf.id)] } }
    : made;
};

/** 第一层的 id，子菜单写在方括号里。 */
const shape = (of: Thread, all: readonly Thread[], visible: readonly Thread[] = all) =>
  researchMenuItems(of, all, visible, resolveResearchCopy(mSource, "en")).map((item) =>
    item.children
      ? `${item.id}[${item.children.map(({ id }) => id.replace("research:", "")).join(" ")}]`
      : item.id,
  );

const main = thread("main");
const child = thread("child", main);
const other = thread("other");

it("puts attaching on the first level, directly above the child threads submenu", () => {
  expect(shape(other, [main, child, other])).toEqual([
    "research:attach",
    "research[view inherit brief blank add]",
  ]);
  // 子会话用它换主会话。
  expect(shape(child, [main, child])).toEqual([
    "research:attach",
    "research[view open-main unlink]",
  ]);
});

it("does not offer attaching to a thread that has child threads of its own", () => {
  expect(shape(main, [main, child])).toEqual(["research[view inherit brief blank add summary]"]);
  // 子会话被隐藏时，这里沿用原判断：只按看得见的子会话决定。
  expect(shape(main, [main, child], [main])).toEqual([
    "research:attach",
    "research[view inherit brief blank add]",
  ]);
});

it("does not hint at hidden threads", () => {
  expect(shape(child, [main, child], [child])).toEqual([
    "research:attach",
    "research[view unlink]",
  ]);
  // 直接打开的隐藏会话不能再当主会话，只能解除关联。
  expect(shape(child, [main, child], [main])).toEqual(["research[unlink]"]);
  expect(shape(main, [main, child], [child])).toEqual([]);
});

it("offers nothing for archived threads, side chats and subagents", () => {
  const archived = { ...other, archivedAt: "2026-12-01T00:00:00.000Z" };
  expect(shape(archived, [archived])).toEqual([]);
  for (const lineage of [
    { ...other.lineage, sideChat: true },
    { ...other.lineage, parentThreadId: main.id, relationshipToParent: "subagent" as const },
  ]) {
    expect(shape({ ...other, lineage }, [main, other])).toEqual([]);
  }
});

it("never starts the submenu with a separator", () => {
  for (const [of, all, visible] of [
    [child, [main, child], [child]],
    [child, [main, child], [main]],
  ] as const) {
    const submenu = researchMenuItems(of, all, visible, resolveResearchCopy(mSource, "en")).at(-1)!;
    expect(submenu.children![0]!.separatorBefore).not.toBe(true);
  }
});

it("lets a user inspect and release mutual links without offering to create a nested child", () => {
  const a = thread("a", thread("b"));
  const b = thread("b", a);
  expect(shape(a, [a, b])).toEqual(["research[view unlink]"]);
  expect(shape(b, [a, b])).toEqual(["research[view unlink]"]);
  expect(shape(a, [a])).toContain("research[view inherit brief blank add unlink]");
});
