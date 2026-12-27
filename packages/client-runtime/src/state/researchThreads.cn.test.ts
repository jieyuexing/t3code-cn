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
import { filterVisibleThreadListThreads } from "./threadList.ts";
import {
  createResearchNester,
  isInProjectScope,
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
const nest = (threads: Thread[], scoped: string[] | null = null, listed = threads) =>
  createResearchNester<Thread>()({
    links: researchLinks(threads),
    threads: listed,
    delegatedUnderParent: new Set(),
    scopedProjectKeys: scoped && new Set(scoped),
    now: "2026-06-21T00:00:00.000Z",
  });
const nestedIds = (...args: Parameters<typeof nest>) =>
  nest(...args).nestedThreads.map(({ id }) => id);
const problem = (threads: Thread[], child: Thread, main: Thread) =>
  researchLinkProblem(researchLinks(threads), child, main);

const none: ReadonlySet<string> = new Set();
const settled = { settledOverride: "settled" as const };
const snoozed = {
  snoozedAt: v2ThreadShell.createdAt,
  snoozedUntil: Schema.decodeSync(Schema.DateTimeUtcFromString)("2027-01-01T00:00:00.000Z"),
};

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

  it("drops the same half of a cycle or chain whatever order threads arrive in", () => {
    const a = thread("a", { mains: ["b"] });
    const b = thread("b", { mains: ["a"] });
    expect(pairs([a, b])).toEqual([["env:a", "b"]]);
    expect(pairs([b, a])).toEqual([["env:a", "b"]]);
    const chain = [a, thread("b", { mains: ["c"] }), thread("c")];
    expect(pairs(chain)).toEqual(pairs(chain.toReversed()));
    expect(pairs(chain)).toEqual([["env:a", "b"]]);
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
    expect(pairs([thread("main", { archivedAt: v2ThreadShell.createdAt }), child])).toEqual([]);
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

describe("createResearchNester", () => {
  const main = thread("main");
  const child = thread("child", { mains: ["main"] });

  it("nests a child only when both pass the filter", () => {
    expect(nestedIds([main, child])).toEqual(["child"]);
    expect(nestedIds([main, child], null, [child])).toEqual([]);
    expect(nestedIds([main, child], null, [main])).toEqual([]);
  });

  it("takes a nested child out of the list, so it never shows twice", () => {
    const { underParent } = nest([main, child]);
    expect(
      filterVisibleThreadListThreads([main, child], { delegatedUnderParent: underParent }),
    ).toEqual([main]);
  });

  it("does not let a project filter hide or leak a child from another project", () => {
    const far = thread("child", { project: "far", mains: ["main"] });
    expect(nestedIds([main, far])).toEqual(["child"]);
    expect(nestedIds([main, far], ["env:far"])).toEqual([]);
    expect(nestedIds([main, far], ["env:project"])).toEqual([]);
    expect(nestedIds([main, far], ["env:project", "env:far"])).toEqual(["child"]);
  });

  it("keeps nested threads outside the final project scope out of search", () => {
    const threads = [main, child];
    const { nestedThreads } = nest(threads, ["env:other"]);
    expect(
      nestedThreads.filter((nested) => isInProjectScope(nested, new Set(["env:other"]))),
    ).toEqual([]);
    expect(nestedThreads.filter((nested) => isInProjectScope(nested, null))).toEqual([child]);
  });

  it("reuses the whole result until an input changes, unless a snooze can end", () => {
    const nester = createResearchNester<Thread>();
    const run = (threads: Thread[], now: string) =>
      nester({
        links: researchLinks(threads),
        threads,
        delegatedUnderParent: none,
        scopedProjectKeys: null,
        now,
      });
    const awake = [main, child];
    expect(run(awake, "2026-06-21T00:00:00.000Z")).toBe(run(awake, "2026-06-22T00:00:00.000Z"));
    const asleep = [main, thread("child", { mains: ["main"], ...snoozed })];
    expect(run(asleep, "2026-06-21T00:00:00.000Z").nestedThreads).toEqual([]);
    expect(run(asleep, "2027-02-01T00:00:00.000Z").nestedThreads).toHaveLength(1);
  });

  it("lists running research on its own once its main thread is put away", () => {
    expect(nestedIds([thread("main", settled), child])).toEqual([]);
    expect(nestedIds([thread("main", snoozed), child])).toEqual([]);
    expect(nestedIds([main, thread("child", { mains: ["main"], ...snoozed })])).toEqual([]);
    const doneChild = thread("child", { mains: ["main"], ...settled });
    expect(nestedIds([main, doneChild])).toEqual(["child"]);
    expect(nestedIds([thread("main", settled), doneChild])).toEqual(["child"]);
  });

  it("keeps unchanged child lists, so their main rows do not render again", () => {
    const nester = createResearchNester<Thread>();
    const run = (threads: Thread[]) =>
      nester({
        links: researchLinks(threads),
        threads,
        delegatedUnderParent: new Set(),
        scopedProjectKeys: null,
        now: "2026-06-21T00:00:00.000Z",
      }).childrenByMain.get("env:main");
    const first = run([main, child]);
    expect(run([thread("main", { title: "Renamed" }), child])).toBe(first);
    expect(run([main, thread("child", { mains: ["main"], title: "Renamed" })])).not.toBe(first);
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
