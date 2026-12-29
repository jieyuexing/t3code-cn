import { mSource } from "gt-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type CreateResearchThreadInput,
  researchTagFor,
} from "@t3tools/client-runtime/state/research-threads";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";

import { useComposerDraftStore } from "~/composerDraftStore";
import { makeThreadFixture, type ThreadFixtureOverrides } from "~/test-fixtures";

import { resolveResearchCopy } from "./copy.cn";
import {
  createResearch,
  linkResearch,
  refOf,
  type ResearchHost,
  summarizeResearch,
  keyOf,
  type Thread,
} from "./researchFlow.cn";

const copy = resolveResearchCopy(mSource, "zh");
const linkTo = (main: string) => researchTagFor(ThreadId.make(main));
const settle = () => Promise.resolve(AsyncResult.success(undefined));

function thread(id: string, tags: string[] = [], patch: ThreadFixtureOverrides = {}): Thread {
  const made = makeThreadFixture({
    id: ThreadId.make(id),
    title: id,
    visibleItemCount: 1,
    ...patch,
  });
  return { ...made, source: { ...made.source, tags } };
}

/** 一台内存里的服务器：命令写进去马上生效，`on` 里的钩子扮演别的设备。 */
function setup(initial: readonly Thread[], draftMode: RuntimeMode | null = null) {
  let threads = [...initial];
  const hidden = new Set<string>();
  const created: CreateResearchThreadInput[] = [];
  const written: [thread: string, tag: string, tagged: boolean][] = [];
  const failures: (string | undefined)[] = [];
  const opened: (string | null)[] = [];
  let undo = () => Promise.resolve();
  const on = {
    canOperate: () => true,
    read: () => {},
    created: () => {},
    tagged: () => {},
    refuse: () => false,
    arrives: (tags: string[]) => tags,
  };
  const setTags = (id: string, change: (tags: readonly string[]) => readonly string[]) => {
    threads = threads.map((each) =>
      each.id === id
        ? { ...each, source: { ...each.source, tags: change(each.source.tags ?? []) } }
        : each,
    );
  };
  const host: ResearchHost = {
    copy,
    canOperate: () => on.canOperate(),
    threads: () => threads,
    visible: () => threads.filter(({ id }) => !hidden.has(id)),
    draftRuntimeMode: () => draftMode,
    readBrief: async () => {
      on.read();
      return AsyncResult.success({ requests: ["先定存储"], answer: "用 SQLite" });
    },
    createResearch: async ({ input }) => {
      created.push(input);
      on.created();
      return settle();
    },
    setTag: async ({ input }) => {
      if (on.refuse()) return AsyncResult.failure(Cause.fail("no permission"));
      written.push([input.threadId, input.tag, input.tagged]);
      setTags(input.threadId, (tags) =>
        input.tagged ? [...tags, input.tag] : tags.filter((tag) => tag !== input.tag),
      );
      on.tagged();
      return settle();
    },
    waitForThread: async (_ref, ready) => {
      const { main: from, targetThreadId } = created.at(-1)!;
      const arrived = thread(targetThreadId, on.arrives([...from.tags, linkTo(from.id)]), {
        runtimeMode: from.runtimeMode,
        interactionMode: from.interactionMode,
      });
      threads.push(arrived);
      return ready(arrived);
    },
    fail: (_title, _failure, hint) => failures.push(hint),
    created: (target) => opened.push(target?.threadId ?? null),
    linked: (_title, _mainKey, run) => {
      undo = run;
    },
  };
  return {
    host,
    on,
    hidden,
    created,
    written,
    failures,
    opened,
    setTags,
    undo: () => undo(),
    tags: (id: string) => threads.find((each) => each.id === id)?.source.tags,
  };
}

const draftOf = (threadId: string) =>
  useComposerDraftStore
    .getState()
    .getComposerDraft(scopeThreadRef(main.environmentId, ThreadId.make(threadId)))?.prompt ?? "";
const main = thread("main");

describe("createResearch", () => {
  it("creates nothing once the main thread went away while its brief was read", async () => {
    const world = setup([main]);
    world.on.read = () => world.hidden.add("main");
    await createResearch(world.host, refOf(main), "brief");
    expect(world.created).toEqual([]);
    expect(world.failures).toEqual([copy.listChanged]);
  });

  it.each(["permission", "main", "target"] as const)(
    "does not draft or navigate if %s becomes unavailable while waiting",
    async (unavailable) => {
      const world = setup([main]);
      world.on.arrives = (tags) => {
        if (unavailable === "permission") world.on.canOperate = () => false;
        else world.hidden.add(unavailable === "main" ? main.id : world.created[0]!.targetThreadId);
        return tags;
      };
      await createResearch(world.host, refOf(main), "brief");
      expect(world.opened).toEqual([]);
      expect(draftOf(world.created[0]!.targetThreadId)).toBe("");
      expect(world.failures).toHaveLength(1);
    },
  );

  it("opens a visible research thread with its brief once synchronized", async () => {
    const world = setup([main]);
    await createResearch(world.host, refOf(main), "brief");
    const target = world.created[0]!.targetThreadId;
    expect(world.opened).toEqual([target]);
    expect(draftOf(target)).toContain("用 SQLite");
    expect(world.failures).toEqual([]);
  });

  it("copies nothing if the main thread gained the company tag", async () => {
    const world = setup([main]);
    world.on.created = () => world.setTags("main", () => ["ETECH"]);
    await createResearch(world.host, refOf(main), "brief");
    const target = world.created[0]!.targetThreadId;
    expect(world.opened).toEqual([target]);
    expect(draftOf(target)).toBe("");
    expect(world.failures).toEqual([copy.briefMainChanged]);
  });

  it.each(["blank", "brief", "inherit"] as const)(
    "uses a stricter permission still waiting in the composer for %s",
    async (start) => {
      const world = setup([main], "approval-required");
      await createResearch(world.host, refOf(main), start);
      expect(world.created[0]).toMatchObject({
        runtimeModeOverride: "approval-required",
        main: { runtimeMode: "approval-required" },
      });
    },
  );

  it("neither opens nor drafts into a thread that arrived without its research tag", async () => {
    const world = setup([main]);
    world.on.arrives = () => [];
    await createResearch(world.host, refOf(main), "brief");
    expect(world.opened).toEqual([null]);
    expect(draftOf(world.created[0]!.targetThreadId)).toBe("");
  });

  it("never lets an old local choice widen what the server allows now", async () => {
    const strict = thread("main", [], { runtimeMode: "approval-required" });
    const world = setup([strict], "full-access");
    await createResearch(world.host, refOf(strict), "inherit");
    expect(world.created[0]!.main.runtimeMode).toBe("approval-required");
    expect(world.created[0]).not.toHaveProperty("runtimeModeOverride");
  });
});

it("does not append a summary after the connection loses operate access", () => {
  const world = setup([main, thread("selected", [linkTo(main.id)])]);
  const child = world.host.threads()[1]!;
  const before = draftOf(main.id);
  world.on.canOperate = () => false;
  expect(summarizeResearch(world.host, refOf(main), new Set([keyOf(child)]))).toBe(false);
  expect(draftOf(main.id)).toBe(before);
});

describe("linkResearch", () => {
  const a = thread("a");
  const b = thread("b");
  const other = thread("other");

  it("undoes its own links, but keeps a move another device made since", async () => {
    const world = setup([main, other, thread("a", [linkTo("other")]), b]);
    await linkResearch(world.host, [refOf(a), refOf(b)], refOf(main));
    world.setTags("b", () => [linkTo("other")]);
    await world.undo();
    expect(world.tags("a")).toEqual([linkTo("other")]);
    expect(world.tags("b")).toEqual([linkTo("other")]);
    expect(world.failures).toEqual([copy.undoChanged]);
  });

  it("does not undo into a main thread that has become a research thread", async () => {
    const world = setup([main, other, thread("a", [linkTo("other")])]);
    await linkResearch(world.host, [refOf(a)], refOf(main));
    world.setTags("other", () => [linkTo("main")]);
    await world.undo();
    expect(world.tags("a")).toEqual([linkTo("main")]);
    expect(world.failures).toEqual([copy.undoChanged]);
  });

  it("skips a thread hidden mid-batch, and stops once the main thread is", async () => {
    const world = setup([main, a, b, other]);
    world.on.tagged = () => world.hidden.add(world.written.length === 1 ? "b" : "main");
    await linkResearch(world.host, [a, b, other, thread("late")].map(refOf), refOf(main));
    expect(world.written.map(([id]) => id)).toEqual(["a", "other"]);
    expect(world.failures).toEqual([copy.listChanged]);
  });

  it("skips a thread another device links elsewhere while an earlier one is written", async () => {
    const world = setup([main, a, b, other]);
    world.on.tagged = () => world.setTags("b", () => [linkTo("other")]);
    await linkResearch(world.host, [refOf(a), refOf(b)], refOf(main));
    expect(world.written.map(([id]) => id)).toEqual(["a"]);
    expect(world.tags("b")).toEqual([linkTo("other")]);
    expect(world.failures).toEqual([copy.listChanged]);
  });

  it("stops at the first refused write", async () => {
    const world = setup([main, a, b]);
    let tries = 0;
    world.on.refuse = () => (tries += 1) > 0;
    await linkResearch(world.host, [refOf(a), refOf(b)], refOf(main));
    expect(tries).toBe(1);
    expect(world.failures).toEqual([undefined]);
  });
});

describe("summarizeResearch", () => {
  const line = (id: string, ...tags: string[]) => thread(id, [linkTo("sum"), ...tags]);
  const sum = thread("sum");
  const secret = line("secret", "cn:company");
  const picked = new Set([line("open"), secret].map(keyOf));

  it("keeps company research out of a main thread that is not marked for it", () => {
    const world = setup([sum, line("open"), secret]);
    expect(summarizeResearch(world.host, refOf(sum), picked)).toBe(false);
    expect(world.failures).toEqual([copy.summaryProtected]);
    expect(draftOf("sum")).toBe("");
    // 主会话自己带上公司标签后才能汇入；这里不替用户加标签。
    expect(world.written).toEqual([]);
    world.setTags("sum", () => ["ETECH"]);
    expect(summarizeResearch(world.host, refOf(sum), picked)).toBe(true);
    expect(draftOf("sum")).toContain("secret");
  });

  it("drafts nothing for a main thread hidden while the dialog was open", () => {
    const gone = thread("gone");
    const world = setup([gone, thread("line", [linkTo("gone")])]);
    world.hidden.add("gone");
    expect(summarizeResearch(world.host, refOf(gone), new Set([keyOf(thread("line"))]))).toBe(
      false,
    );
    expect(draftOf("gone")).toBe("");
  });
});
