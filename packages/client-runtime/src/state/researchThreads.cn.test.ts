import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ThreadTag } from "@t3tools/contracts/threadTags";
import {
  collectComposerContextReferences,
  formatComposerContextReference,
  projectComposerContextForProvider,
  threadContextRecord,
} from "@t3tools/shared/composerContextReferences";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import { presentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  isResearchThreadReady,
  researchBrief,
  researchChildren,
  researchLinkProblem,
  researchLinks,
  researchSummarySources,
  researchTagChanges,
  researchTagFor,
  waitForResearchThread,
} from "./researchThreads.cn.ts";

const decodeTag = Schema.decodeSync(ThreadTag);

type Patch = Partial<typeof v2ThreadShell> & { env?: string; project?: string; mains?: string[] };

function thread(
  id: string,
  { env = "env", project = "project", mains = [], ...patch }: Patch = {},
) {
  return presentThreadShell(EnvironmentId.make(env), {
    ...v2ThreadShell,
    id: ThreadId.make(id),
    projectId: ProjectId.make(project),
    tags: mains.map((main) => researchTagFor(ThreadId.make(main))),
    ...patch,
  });
}
type Thread = ReturnType<typeof thread>;

const pairs = (threads: Thread[]) =>
  [...researchLinks(threads)].map(([key, main]) => [key, main.id] as const);
const problem = (threads: Thread[], child: Thread, main: Thread) =>
  researchLinkProblem(researchLinks(threads), child, main);

describe("waitForResearchThread", () => {
  const main = thread("main", { runtimeMode: "approval-required" });
  const linked = thread("child", { mains: ["main"] });
  const strict = thread("child", { mains: ["main"], runtimeMode: "approval-required" });
  const wait = () => {
    const shell = Atom.make<Thread | null>(null);
    const registry = AtomRegistry.make();
    const result = waitForResearchThread(registry, shell, (candidate) =>
      isResearchThreadReady(candidate, { ...main, tags: [] }),
    );
    return { result, arrive: (next: Thread) => registry.set(shell, next) };
  };

  it("waits past a wider and an unlinked copy for the finished one", async () => {
    vi.useFakeTimers();
    try {
      const { result, arrive } = wait();
      let ready: boolean | undefined;
      void result.then((value) => (ready = value));
      for (const early of [linked, thread("child", { runtimeMode: "approval-required" })]) {
        arrive(early);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(ready).toBeUndefined();
      }
      arrive(strict);
      await vi.advanceTimersByTimeAsync(0);
      expect(ready).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up on a thread that never gets its settings", async () => {
    vi.useFakeTimers();
    try {
      const { result, arrive } = wait();
      arrive(linked);
      await vi.advanceTimersByTimeAsync(5_000);
      arrive(strict);
      expect(await result).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("researchLinks", () => {
  it("keeps the tag inside the wire limit for agent-made thread ids", () => {
    const tag = researchTagFor(ThreadId.make(`thread:${"x".repeat(200)}`));
    expect(decodeTag(tag)).toBe(tag);
  });

  it("links within one environment only, and never a thread to itself", () => {
    const main = thread("main");
    expect(pairs([main, thread("a", { mains: ["main"] })])).toEqual([["env:a", "main"]]);
    expect(pairs([main, thread("a", { env: "other", mains: ["main"] })])).toEqual([]);
    expect(pairs([thread("main", { mains: ["main"] })])).toEqual([]);
  });

  it("refuses both halves of a mutual link and the lower half of a chain in any order", () => {
    const a = thread("a", { mains: ["b"] });
    const b = thread("b", { mains: ["a"] });
    expect(pairs([a, b])).toEqual([]);
    expect(pairs([b, a])).toEqual([]);
    // c → b → a：只有 b → a 算数。两种 key 顺序结果一样。
    for (const [top, middle, bottom] of [
      ["a", "b", "c"],
      ["c", "b", "a"],
    ] as const) {
      const chain = [
        thread(top),
        thread(middle, { mains: [top] }),
        thread(bottom, { mains: [middle] }),
      ];
      expect(pairs(chain)).toEqual([[`env:${middle}`, top]]);
      expect(pairs(chain.toReversed())).toEqual([[`env:${middle}`, top]]);
    }
  });

  it("keeps old conflicts unusable for new links until one side is released", () => {
    const a = thread("a", { mains: ["b"] });
    const b = thread("b", { mains: ["a"] });
    const free = thread("free");
    const all = [a, b, free];
    expect(problem(all, free, a)).toBe("main-is-child");
    expect(problem(all, a, free)).toBe("has-children");
    expect(problem(all, a, b)).toBe("main-is-child");
    expect(pairs([thread("a"), b, free])).toEqual([["env:b", "a"]]);
  });

  it("follows the newest tag, and moves by adding before removing", () => {
    const child = thread("a", { mains: ["old", "new"] });
    expect(pairs([thread("old"), thread("new"), child])).toEqual([["env:a", "new"]]);
    const [oldTag, newTag] = ["old", "new"].map((id) => researchTagFor(ThreadId.make(id)));
    expect(researchTagChanges(thread("a", { mains: ["old"] }), newTag!)).toEqual([
      { tag: newTag, tagged: true },
      { tag: oldTag, tagged: false },
    ]);
    expect(researchTagChanges(child, null).map(({ tagged }) => tagged)).toEqual([false, false]);
  });

  it("lets go while the main thread is archived", () => {
    const child = thread("a", { mains: ["main"] });
    const archived = thread("main", { archivedAt: v2ThreadShell.createdAt });
    expect(pairs([archived, child])).toEqual([]);
    // 主会话归档期间子会话又带上了别人，恢复后只认上面那一层。
    const grandchild = thread("b", { mains: ["a"] });
    expect(pairs([archived, child, grandchild])).toEqual([["env:b", "a"]]);
    expect(pairs([thread("main"), child, grandchild])).toEqual([["env:a", "main"]]);
  });
});

describe("researchLinkProblem", () => {
  const main = thread("main");
  const child = thread("child", { mains: ["main"] });
  const free = thread("free");
  const all = [main, child, free];

  it("refuses links that would nest twice, loop, or cross environments", () => {
    expect(problem(all, free, main)).toBeNull();
    expect(problem(all, child, free)).toBeNull();
    expect(problem(all, main, main)).toBe("self");
    expect(problem(all, main, child)).toBe("main-is-child");
    expect(problem(all, free, child)).toBe("main-is-child");
    expect(problem(all, main, free)).toBe("has-children");
    expect(problem(all, child, main)).toBe("linked");
    expect(problem(all, thread("far", { env: "other" }), main)).toBe("environment");
    const side = thread("side", { lineage: { ...v2ThreadShell.lineage, sideChat: true } });
    expect(problem([...all, side], side, main)).toBe("unavailable");
    expect(researchChildren(all, researchLinks(all), main)).toEqual([child]);
  });
});

describe("researchSummarySources", () => {
  it("uses only ticked threads that are still visible, linked, and have content", () => {
    const main = thread("main");
    const line = (id: string, patch: Patch = {}) =>
      thread(id, { mains: ["main"], visibleItemCount: 1, ...patch });
    const all = [
      main,
      line("kept"),
      line("hidden"),
      line("moved", { mains: ["other"] }),
      line("late"),
      line("empty", { visibleItemCount: 0, latestRunId: null }),
      thread("other"),
    ];
    const picked = new Set(["env:kept", "env:hidden", "env:moved", "env:empty"]);
    const visible = all.filter(({ id }) => id !== "hidden");
    const sources = researchSummarySources(visible, researchLinks(all), main, picked);
    expect(sources.map(({ id }) => id)).toEqual(["kept"]);
  });
});

describe("researchBrief", () => {
  const message = (role: "user" | "assistant", text: string, patch = {}) => ({
    role,
    text,
    streaming: false,
    createdBy: role === "user" ? "user" : "agent",
    ...patch,
  });

  it("quotes recent requests and the last finished answer, clipped", () => {
    const brief = researchBrief([
      message("user", "one"),
      message("user", "two"),
      message("user", "from an agent", { createdBy: "agent" }),
      message("user", "three"),
      message("assistant", "x".repeat(5_000)),
      message("user", "four"),
      message("assistant", "still writing", { streaming: true }),
    ]);
    expect(brief.requests).toEqual(["two", "three", "four"]);
    expect(brief.answer).toBe(`${"x".repeat(2_000)}…`);
    expect(researchBrief([])).toEqual({ requests: [], answer: null });
  });

  it("keeps only the names of what the messages referred to", () => {
    // 另一台机器上有同 ID 的会话，而新会话的草稿里正好登记了本机这条。
    const record = threadContextRecord(
      { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("same") },
      "存储方案",
    );
    const link = formatComposerContextReference(record);
    const marker = projectComposerContextForProvider({ text: link, records: [record] }).split(
      "\n",
    )[0]!;
    expect(marker).toContain(`ref=${record.contextId}`);
    const cases = [
      [link, "存储方案"],
      [`\`${link}\``, "存储方案"],
      [`> - ${link}\n> 然后`, "存储方案"],
      [`[外层 ${link}](https://example.test)`, "存储方案"],
      [marker, "存储方案"],
      [`${"字".repeat(380)}${link}`, "字"],
    ] as const;
    for (const [text, kept] of cases) {
      const brief = researchBrief([message("user", text), message("assistant", text)]);
      for (const quoted of [brief.requests[0]!, brief.answer!]) {
        expect(quoted).toContain(kept);
        expect(quoted).not.toContain("t3-context:");
        expect(quoted).not.toContain(record.contextId);
        expect(collectComposerContextReferences(quoted)).toEqual([]);
      }
    }
  });
});
