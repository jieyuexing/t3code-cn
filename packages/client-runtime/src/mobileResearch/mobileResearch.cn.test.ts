import { buildThreadListItems } from "../state/threadList.ts";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { ThreadTag } from "@t3tools/contracts/threadTags";
import {
  formatComposerContextReference,
  projectComposerContextForProvider,
  threadContextRecord,
} from "@t3tools/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import { mSource } from "gt-i18n";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import { mountedChildActivity, visibleMountedChildren } from "../state/childThreads.cn.ts";
import { type EnvironmentThreadShell, presentThreadShell } from "../state/models.ts";
import { v2ThreadShell } from "../state/orchestrationV2TestFixtures.ts";
import { researchTagFor, researchTagsOf } from "../state/researchThreads.cn.ts";
import { hiddenThreadKeys } from "../state/threadTagFilter.ts";
import { createResearchActions, type ResearchHost } from "./actions.cn.ts";
import { researchCopy } from "./copy.cn.ts";
import {
  initialResearchPicks,
  keepsResearchPlanMode,
  keyOf,
  refOf,
  researchMenu,
  researchRoles,
  researchSheet,
  type ThreadRef,
  withoutResearchHidden,
} from "./threads.cn.ts";

const env = EnvironmentId.make("env");
const copy = researchCopy("zh-CN");
type Thread = EnvironmentThreadShell;

function thread(
  id: string,
  { main, tags = [], ...patch }: Partial<Thread> & { main?: string; tags?: string[] } = {},
): Thread {
  const base: Thread = {
    ...presentThreadShell(env, {
      ...v2ThreadShell,
      id: ThreadId.make(id),
      projectId: ProjectId.make("project"),
      title: id,
    }),
    visibleItemCount: 1,
    ...patch,
  };
  const all = [...tags, ...(main ? [researchTagFor(ThreadId.make(main))] : [])];
  return { ...base, source: { ...base.source, tags: all.map((tag) => ThreadTag.make(tag)) } };
}

const run = { runId: RunId.make("run") } as unknown as Thread["latestRun"];

interface Changes {
  readonly hide: (id: string) => void;
  readonly retag: (id: string, tags: readonly string[]) => void;
  readonly revoke: () => void;
}

/** 内存里的两端状态：会话、隐藏名单、草稿，命令直接改会话。 */
function world(
  initial: readonly Thread[],
  options: {
    createFails?: boolean;
    /** 新建期间用户离开了发起的页面。 */
    left?: boolean;
    picked?: RuntimeMode;
    /** 新会话刚到这台设备时还缺的，以及随后陆续到的；都没到齐就算超时。 */
    arrives?: readonly Partial<Thread>[];
    /** 命令或草稿读取等待期间，别处发生的事。 */
    during?: (step: "brief" | "draft" | "create" | "tag", state: Changes) => void;
  } = {},
) {
  let threads = [...initial];
  const hidden = new Set<string>();
  const drafts = new Map<string, Awaited<ReturnType<ResearchHost["readDraft"]>>>();
  const created: unknown[] = [];
  const opened: string[] = [];
  const notices: { message: string; action?: Parameters<ResearchHost["notify"]>[1] }[] = [];
  const alerts: string[] = [];
  const picks: unknown[] = [];
  const draftKey = (ref: ThreadRef) => `${ref.environmentId}:${ref.threadId}`;
  const draft = (id: string) => drafts.get(`${env}:${id}`) ?? { text: "", records: [] };
  let nextId = 0;
  let operable = true;
  const writes: string[] = [];
  const briefs: string[] = [];
  const reasons: string[] = [];
  const changes: Changes = {
    hide: (id) => hidden.add(id),
    retag: (id, tags) => {
      threads = threads.map((shell) =>
        shell.id === id
          ? { ...shell, source: { ...shell.source, tags: tags.map((tag) => ThreadTag.make(tag)) } }
          : shell,
      );
    },
    revoke: () => {
      operable = false;
    },
  };
  const registry = AtomRegistry.make();
  const actions = createResearchActions({
    registry,
    openOverview: (ref) => opened.push(ref.threadId),
    commands: {
      createResearch: {
        label: "create",
        run: (_registry, { input }) =>
          options.createFails
            ? Effect.die("refused")
            : Effect.sync(() => {
                created.push(input);
                threads.push({
                  ...thread(input.targetThreadId, {
                    main: input.main.id,
                    tags: input.main.tags.filter((tag) => tag === "cn:company"),
                    runtimeMode: input.main.runtimeMode,
                    interactionMode: input.main.interactionMode,
                  }),
                  ...options.arrives?.[0],
                });
                options.during?.("create", changes);
              }),
      },
      readResearchBrief: {
        label: "brief",
        run: () =>
          Effect.sync(() => {
            briefs.push("read");
            options.during?.("brief", changes);
            return { requests: ["问题"], answer: "答复" };
          }),
      },
      setTag: {
        label: "tag",
        run: (_registry, { environmentId, input }) =>
          Effect.sync(() => {
            writes.push(input.threadId);
            threads = threads.map((shell) => {
              if (shell.id !== input.threadId || shell.environmentId !== environmentId)
                return shell;
              const rest = (shell.source.tags ?? []).filter((tag) => tag !== input.tag);
              const tags = input.tagged ? [...rest, ThreadTag.make(input.tag)] : rest;
              return { ...shell, source: { ...shell.source, tags } };
            });
            options.during?.("tag", changes);
          }) as never,
      },
    },
    copy: () => copy,
    messages: () => ((message: string) => message) as never,
    newId: () => `new-${++nextId}`,
    canOperate: () => operable,
    threads: () => threads,
    listed: () => threads.filter((shell) => !hidden.has(shell.id)),
    waitForThread: async (ref, ready) => {
      const arrived = () => threads.find((shell) => shell.id === ref.threadId)!;
      for (const patch of options.arrives?.slice(1) ?? []) {
        if (ready(arrived())) return true;
        threads = threads.map((shell) => (shell === arrived() ? { ...shell, ...patch } : shell));
      }
      return ready(arrived());
    },
    pickedRuntimeMode: async () => options.picked,
    watchPage: () => () => !options.left,
    open: (ref) => opened.push(ref.threadId),
    pick: (request) => picks.push(request),
    readDraft: async (ref) => {
      const current = drafts.get(draftKey(ref)) ?? { text: "", records: [] };
      options.during?.("draft", changes);
      return current;
    },
    appendDraft: (ref, text, records) => {
      const current = drafts.get(draftKey(ref)) ?? { text: "", records: [] };
      const byId = new Map([...current.records, ...records].map((item) => [item.contextId, item]));
      drafts.set(draftKey(ref), { text: current.text + text, records: [...byId.values()] });
      return true;
    },
    notify: (message, action) => notices.push({ message, action }),
    alert: (title, message) => {
      alerts.push(title);
      reasons.push(message);
    },
  });
  return {
    actions,
    drafts,
    draft,
    created,
    opened,
    notices,
    alerts,
    reasons,
    picks,
    writes,
    briefs,
    hidden,
    ...changes,
    add: (...more: Thread[]) => (threads = [...threads, ...more]),
    threads: () => threads,
    links: () =>
      Object.fromEntries(
        threads.map((shell) => [shell.id, researchRoles(threads, threads).get(keyOf(shell))]),
      ),
  };
}

describe("create", () => {
  it("keeps plan mode and hands over the main thread's tags, then drafts the brief", async () => {
    const main = thread("main", { interactionMode: "plan", tags: ["cn:company", "业务"] });
    const state = world([main]);
    state.drafts.set(`${env}:new-1`, { text: "已经写的", records: [] });
    await state.actions.create(main, "brief");
    expect(state.created).toMatchObject([
      {
        start: "blank",
        creationSource: "mobile",
        main: { interactionMode: "plan", tags: ["cn:company", "业务"] },
      },
    ]);
    expect(state.draft("new-1").text).toMatch(/^已经写的\n\n[^]*问题[^]*答复/);
    expect(state.opened).toEqual(["new-1"]);
  });

  it("drafts nothing when the thread was not created", async () => {
    const main = thread("main");
    const state = world([main], { createFails: true });
    await state.actions.create(main, "brief");
    expect([state.drafts.size, state.opened, state.alerts]).toEqual([0, [], [copy.createFailed]]);
  });
});

describe("a blank child that takes the caller's own content", () => {
  const main = thread("main", {
    environmentId: EnvironmentId.make("desktop"),
    projectId: ProjectId.make("main-project"),
  });
  const seed = (state: ReturnType<typeof world>) => ({
    prepare: async () => async (target: ThreadRef) => {
      state.drafts.set(`${target.environmentId}:${target.threadId}`, { text: "引文", records: [] });
    },
    busy: "上一个还没建完",
    unwritten: "建好了但没写进去",
    unseen: "引文已经放好",
    ready: "子会话已建好",
    open: "打开",
  });

  it("goes under the chosen main thread, and is opened only from its notice", async () => {
    const state = world([thread("recent"), main]);
    await state.actions.create(main, "blank", seed(state));
    expect(state.created).toMatchObject([
      { start: "blank", main: { id: "main", projectId: "main-project" } },
    ]);
    expect([...state.drafts.keys()]).toEqual(["desktop:new-1"]);
    expect(state.opened).toEqual([]);
    expect(state.notices).toMatchObject([
      { message: "子会话已建好", action: { label: "打开", lingers: true } },
    ]);
    state.notices[0]!.action!.run();
    expect(state.opened).toEqual(["new-1"]);
  });

  it("is not created when there turned out to be nothing to put in it", async () => {
    const state = world([main]);
    await state.actions.create(main, "blank", { ...seed(state), prepare: async () => null });
    expect([state.created, state.notices, state.alerts]).toEqual([[], [], []]);
    await state.actions.create(main, "blank", seed(state));
    expect(state.created).toHaveLength(1);
  });

  it("is neither written nor announced when the child was not created", async () => {
    const state = world([main], { createFails: true });
    await state.actions.create(main, "blank", seed(state));
    expect([state.drafts.size, state.notices, state.alerts]).toEqual([0, [], [copy.createFailed]]);
  });

  it("is announced only after the content is in", async () => {
    const other = thread("other");
    const state = world([main, other]);
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const creating = state.actions.create(main, "blank", {
      ...seed(state),
      ready: "第一条",
      prepare: async () => () => {
        started.resolve();
        return gate.promise;
      },
    });
    await started.promise;
    // 另一条会话完整走完同样的流程；第一条若没在等写入，这时早已弹出提示。
    await state.actions.create(other, "blank", { ...seed(state), ready: "第二条" });
    expect(state.notices.map((notice) => notice.message)).toEqual(["第二条"]);
    gate.resolve();
    await creating;
    expect(state.notices.map((notice) => notice.message)).toEqual(["第二条", "第一条"]);
  });

  it("is reported as created but unwritten when writing fails", async () => {
    const state = world([main]);
    await state.actions.create(main, "blank", {
      ...seed(state),
      prepare: async () => () => Promise.reject(new Error("disk")),
    });
    expect([state.created.length, state.opened, state.notices]).toEqual([1, [], []]);
    expect([state.alerts, state.reasons]).toEqual([[copy.draftFailed], ["建好了但没写进去"]]);
  });

  it("is kept in a child whose settings are late, with no way to open it yet", async () => {
    const marked = thread("marked", { tags: ["cn:company"] });
    const bare = thread("bare", { main: "marked" }).source;
    const state = world([marked], { arrives: [{ source: bare }] });
    await state.actions.create(marked, "blank", seed(state));
    expect([state.drafts.size, state.opened]).toEqual([1, []]);
    expect(state.notices).toEqual([{ message: "引文已经放好", action: undefined }]);
  });

  it("creates one child for repeated taps, from before the content was taken", async () => {
    const state = world([main]);
    const quote = Promise.withResolvers<() => Promise<void>>();
    let asked = 0;
    const slow = { ...seed(state), prepare: () => ((asked += 1), quote.promise) };
    const first = state.actions.create(main, "blank", slow);
    await state.actions.create(main, "blank", slow);
    expect([asked, state.reasons]).toEqual([1, ["上一个还没建完"]]);
    quote.resolve(async () => {});
    await first;
    expect(state.created).toHaveLength(1);
  });

  it.each(["inherit", "brief", "blank"] as const)(
    "leaves a %s child from the menu opening by itself, with no notice",
    async (start) => {
      const state = world([thread("main")]);
      await state.actions.create(thread("main"), start);
      expect([state.opened, state.notices]).toEqual([["new-1"], []]);
    },
  );

  it("stays closed from the menu once the user moved on", async () => {
    const state = world([main], { left: true });
    await state.actions.create(main, "blank");
    expect([state.created.length, state.opened]).toEqual([1, []]);
  });
});

describe("a main thread that stopped qualifying after it was chosen", () => {
  const main = thread("main");

  it.each(["inherit", "brief", "blank"] as const)(
    "gets no %s child once it was put under another thread",
    async (start) => {
      const state = world([main, thread("other")]);
      state.retag("main", [researchTagFor(ThreadId.make("other"))]);
      await state.actions.create(main, start);
      expect([state.created, state.reasons]).toEqual([[], [copy.listChanged]]);
    },
  );

  it("is checked again after the caller's content was taken", async () => {
    const state = world([main, thread("other")]);
    await state.actions.create(main, "blank", {
      prepare: async () => {
        state.retag("main", [researchTagFor(ThreadId.make("other"))]);
        return async () => {};
      },
      busy: "",
      unwritten: "",
      unseen: "",
      ready: "",
      open: "",
    });
    expect([state.created, state.reasons]).toEqual([[], [copy.listChanged]]);
  });

  it("is checked again after the brief was read", async () => {
    const state = world([main, thread("other")], {
      during: (step, changes) =>
        step === "brief" && changes.retag("main", [researchTagFor(ThreadId.make("other"))]),
    });
    await state.actions.create(main, "brief");
    expect([state.created, state.reasons]).toEqual([[], [copy.listChanged]]);
  });

  it("still takes a new child while it already heads others", async () => {
    const state = world([main, thread("child", { main: "main" })]);
    await state.actions.create(main, "blank");
    expect(state.created).toHaveLength(1);
  });
});

describe("a new thread whose settings arrive after it", () => {
  const main = thread("main", {
    interactionMode: "plan",
    runtimeMode: "approval-required",
    tags: ["cn:company"],
  });
  const { source } = thread("complete", { main: "main", tags: ["cn:company"] });

  it.each<[string, Partial<Thread>, Partial<Thread>]>([
    ["permission", { runtimeMode: "full-access" }, { runtimeMode: "approval-required" }],
    ["plan mode", { interactionMode: "default" }, { interactionMode: "plan" }],
    ["research tag", { source: thread("bare", { tags: ["cn:company"] }).source }, { source }],
    ["company tag", { source: thread("bare", { main: "main" }).source }, { source }],
  ])("opens and drafts only once its %s is in", async (_name, early, late) => {
    const waiting = world([main], { arrives: [early] });
    await waiting.actions.create(main, "brief");
    expect([waiting.opened, waiting.drafts.size]).toEqual([[], 0]);
    expect(waiting.notices).toMatchObject([{ message: copy.createdUnseen }]);

    const synced = world([main], { arrives: [early, late] });
    await synced.actions.create(main, "brief");
    expect(synced.opened).toEqual(["new-1"]);
    expect(synced.draft("new-1").text).toContain("答复");
    expect(synced.notices).toEqual([]);
  });

  it.each([
    ["the permission is revoked", ({ revoke }: Changes) => revoke(), copy.notPermitted],
    ["the new thread is hidden", ({ hide }: Changes) => hide("new-1"), copy.listChanged],
    [
      "the new thread loses its link",
      ({ retag }: Changes) => retag("new-1", ["cn:company"]),
      copy.listChanged,
    ],
  ])("drafts no brief when %s while its draft loads", async (_name, change, reason) => {
    const state = world([main], {
      during: (step, changes) => step === "draft" && change(changes),
    });
    await state.actions.create(main, "brief");
    expect([state.drafts.size, state.reasons]).toEqual([0, [reason]]);
  });
});

describe("a main thread hidden while its menu, sheet or a command was open", () => {
  const main = thread("main", { latestRun: run });
  const child = thread("child", { main: "main", latestRun: run });

  it("offers no menu and refuses every action", async () => {
    const state = world([main, child]);
    state.hide("main");
    const roles = researchRoles([main, child], [child]);
    expect(researchMenu(main, roles.get(keyOf(main)), copy)).toEqual([]);
    for (const action of ["add", "attach", "summary"] as const)
      await state.actions.run(action, main);
    await state.actions.run("open-main", child);
    for (const start of ["inherit", "brief", "blank"] as const) {
      await state.actions.create(main, start);
    }
    await state.actions.link([refOf(child)], refOf(main));
    await state.actions.summarize(refOf(main), new Set([keyOf(child)]));
    expect([state.picks, state.opened, state.created, state.writes]).toEqual([[], [], [], []]);
    expect([state.briefs, state.drafts.size]).toEqual([[], 0]);
    expect(new Set(state.reasons)).toEqual(new Set([copy.listChanged]));
    expect(state.reasons).toHaveLength(9);
  });

  it.each(["hide", "revoke"] as const)("creates nothing after %s during the brief", async (how) => {
    const state = world([main], {
      during: (step, changes) => step === "brief" && changes[how]("main"),
    });
    await state.actions.create(main, "brief");
    expect([state.created, state.drafts.size, state.opened]).toEqual([[], 0, []]);
    expect(state.reasons).toEqual([how === "hide" ? copy.listChanged : copy.notPermitted]);
  });

  it.each(["hide", "mark"] as const)("drafts no brief after %s during create", async (how) => {
    const state = world([main], {
      during: (step, { hide, retag }) => {
        if (step !== "create") return;
        if (how === "hide") hide("main");
        else retag("main", ["cn:company"]);
      },
    });
    await state.actions.create(main, "brief");
    expect(state.created).toHaveLength(1);
    expect([state.drafts.size, state.reasons]).toEqual([0, [copy.listChanged]]);
  });

  it.each([
    ["the main thread is hidden", ({ hide }: Changes) => hide("main"), copy.listChanged],
    ["the research thread is hidden", ({ hide }: Changes) => hide("child"), copy.listChanged],
    ["the permission is revoked", ({ revoke }: Changes) => revoke(), copy.notPermitted],
  ])("drafts no summary when %s before the write", async (_name, change, reason) => {
    const state = world([main, child], {
      during: (step, changes) => step === "draft" && change(changes),
    });
    await state.actions.summarize(refOf(main), new Set([keyOf(child)]));
    expect([state.drafts.size, state.opened, state.reasons]).toEqual([0, [], [reason]]);
  });
});

describe("permissions picked in the main thread's composer", () => {
  it.each([
    // 本地选得更严：新会话照它，分叉另传收紧值。
    ["full-access", "approval-required", "approval-required", true],
    // 旧草稿更宽、服务器刚收紧：照服务器的。
    ["approval-required", "full-access", "approval-required", false],
    ["auto-accept-edits", undefined, "auto-accept-edits", false],
  ] as const)("saved %s, picked %s creates with %s", async (saved, picked, expected, override) => {
    for (const start of ["inherit", "brief", "blank"] as const) {
      const main = thread("main", { runtimeMode: saved });
      const state = world([main], picked ? { picked } : {});
      await state.actions.create(main, start);
      const [input] = state.created as { runtimeModeOverride?: RuntimeMode; main: Thread }[];
      expect(input!.main.runtimeMode).toBe(expected);
      expect(input!.runtimeModeOverride).toBe(override ? expected : undefined);
      expect("runtimeModeOverride" in input!).toBe(override);
    }
  });
});

describe("company data", () => {
  const child = thread("child", { main: "main", tags: ["cn:company"], latestRun: run });

  it("keeps protected research out of an unmarked main thread and changes no tags", async () => {
    const main = thread("main");
    const state = world([main, child]);
    const request = { kind: "summary", threadRef: refOf(main) } as const;
    const listed = state.threads();
    expect(initialResearchPicks(request, listed, listed).size).toBe(0);
    const picked = new Set([keyOf(child)]);
    expect(
      researchSheet({ request, threads: listed, listed, query: "", picked, copy })!.rows,
    ).toMatchObject([{ checked: false, disabled: true, note: copy.summaryProtected }]);
    await state.actions.summarize(refOf(main), picked);
    expect([state.drafts.size, state.reasons]).toEqual([0, [copy.draftProtected]]);
    expect([state.writes, state.threads()]).toEqual([[], [main, child]]);
  });

  it("lets a marked main thread summarize it", async () => {
    const main = thread("main", { tags: ["cn:company"] });
    const state = world([main, child]);
    await state.actions.summarize(refOf(main), new Set([keyOf(child)]));
    expect(state.draft("main").records).toMatchObject([{ threadId: "child" }]);
    expect(state.writes).toEqual([]);
  });
});

describe("summarize", () => {
  it("takes only threads picked while the sheet was open that are still visible", async () => {
    const main = thread("main");
    const [kept, hidden, unpicked] = ["kept", "hidden", "unpicked"].map((id) =>
      thread(id, { main: "main" }),
    );
    const state = world([main, kept!, hidden!, unpicked!]);
    const request = { kind: "summary", threadRef: refOf(main) } as const;
    const picked = new Set(initialResearchPicks(request, state.threads(), state.threads()));
    picked.delete(keyOf(unpicked!));
    state.hidden.add("hidden");
    state.add(thread("late", { main: "main" }));
    state.drafts.set(`${env}:main`, { text: "  原文 ", records: [] });

    await state.actions.summarize(refOf(main), picked);
    const drafted = state.draft("main");
    expect(drafted.text.startsWith("  原文 \n\n")).toBe(true);
    expect(drafted.records).toMatchObject([{ threadId: "kept" }]);

    await state.actions.summarize(refOf(main), picked);
    expect(state.draft("main")).toEqual(drafted);
  });

  it("keeps a reference to another machine's thread that has the same id", async () => {
    const main = thread("main");
    const state = world([main, thread("child", { main: "main" })]);
    const other = threadContextRecord(
      { environmentId: EnvironmentId.make("other"), threadId: ThreadId.make("child") },
      "别的机器",
    );
    state.drafts.set(`${env}:main`, { text: "", records: [other] });
    await state.actions.summarize(refOf(main), new Set([`${env}:child`]));
    const { text, records } = state.draft("main");
    expect(records).toMatchObject([{ environmentId: "other" }, { environmentId: "env" }]);
    const sent = projectComposerContextForProvider({
      text: `${formatComposerContextReference(other)} ${text}`,
      records,
    });
    for (const environmentId of ["other", "env"]) {
      expect(sent).toContain(
        `t3_thread_read(${JSON.stringify({ threadId: "child", environmentId })})`,
      );
    }
  });
});

it("links the picked threads that are still visible, and undo restores what each had", async () => {
  const [a, b, child, hidden] = [
    thread("a"),
    thread("b"),
    thread("child", { main: "a" }),
    thread("hidden"),
  ];
  const state = world([a!, b!, child!, hidden!]);
  state.hidden.add("hidden");
  await state.actions.link([refOf(child!), refOf(hidden!)], refOf(b!));
  expect(state.links()).toEqual({ b: "main", child: "child", a: undefined, hidden: undefined });
  state.notices[0]!.action!.run();
  await expect.poll(state.links).toMatchObject({ a: "main", child: "child", b: undefined });
});

describe("links changed elsewhere", () => {
  const threads = () => [
    thread("a"),
    thread("b"),
    thread("c"),
    thread("one", { main: "a" }),
    thread("two"),
  ];
  const tag = (id: string) => researchTagFor(ThreadId.make(id));
  const tagsOf = (state: ReturnType<typeof world>, id: string) =>
    researchTagsOf(state.threads().find((shell) => shell.id === id)!);

  it("undo leaves another device's newer link alone and restores the rest", async () => {
    const all = threads();
    const state = world(all);
    await state.actions.link([refOf(all[3]!), refOf(all[4]!)], refOf(all[1]!));
    state.retag("one", [tag("c")]);
    state.notices[0]!.action!.run();
    await expect.poll(() => tagsOf(state, "two")).toEqual([]);
    expect(tagsOf(state, "one")).toEqual([tag("c")]);
    await expect.poll(() => state.reasons).toEqual([copy.listChanged]);
  });

  it("undo writes both tags while its own link has not synced back yet", async () => {
    const all = threads();
    const state = world(all);
    await state.actions.link([refOf(all[3]!)], refOf(all[1]!));
    // 列表还停在关联之前。
    state.retag("one", [tag("a")]);
    state.writes.length = 0;
    state.notices[0]!.action!.run();
    await expect.poll(() => state.writes).toEqual(["one", "one"]);
    expect(tagsOf(state, "one")).toEqual([tag("a")]);
    expect(state.reasons).toEqual([]);
  });

  it("skips a thread another device links elsewhere while an earlier one is written", async () => {
    const all = threads();
    const state = world(all, {
      during: (step, { retag }) => {
        if (step === "tag") retag("two", [tag("a")]);
      },
    });
    await state.actions.link([refOf(all[2]!), refOf(all[4]!)], refOf(all[1]!));
    expect([tagsOf(state, "c"), tagsOf(state, "two")]).toEqual([[tag("b")], [tag("a")]]);
    expect([state.writes, state.reasons]).toEqual([["c"], [copy.listChanged]]);
  });

  it.each([
    ["child", ({ hide }: Changes) => hide("two")],
    ["main thread", ({ hide }: Changes) => hide("b")],
    ["permission", ({ revoke }: Changes) => revoke()],
  ])("stops a batch from writing after its %s goes away", async (_name, change) => {
    const all = threads();
    const state = world(all, {
      during: (step, changes) => step === "tag" && change(changes),
    });
    await state.actions.link([refOf(all[2]!), refOf(all[4]!)], refOf(all[1]!));
    expect(tagsOf(state, "c")).toEqual([tag("b")]);
    expect([tagsOf(state, "two"), state.writes]).toEqual([[], ["c"]]);
    expect(state.reasons).toHaveLength(1);
  });
});

it("keeps manually linked rows within their own group, settlement shelf and environment", () => {
  const group = { id: "work", name: "Work" };
  const other = { id: "other", name: "Other" };
  const subgroup = { id: "subgroup", name: "Subgroup", parents: [group] };
  const remote = EnvironmentId.make("remote");
  const order = (day: number, activeOrderKey: string) => ({
    createdAt: `2026-06-${String(day).padStart(2, "0")}T00:00:00.000Z`,
    activeOrderKey,
    activeOrderAt: "2026-06-15T00:00:00.000Z",
  });
  const threads = [
    thread("sub-member", { ...order(12, "g"), group: subgroup, main: "lead" }),
    thread("same", { ...order(11, "h"), group, main: "lead" }),
    thread("same", { ...order(10, "i"), environmentId: remote, group, main: "lead" }),
    thread("cross", { ...order(9, "j"), group: other, main: "lead" }),
    thread("loose", { ...order(8, "k"), main: "lead" }),
    thread("done", { ...order(7, "m"), group, main: "lead", settledOverride: "settled" }),
    thread("lead", { ...order(2, "y"), group, groupLeadId: group.id }),
    thread("lead", { ...order(1, "z"), environmentId: remote, group, groupLeadId: group.id }),
  ];
  const list = (environmentId: EnvironmentId | null) =>
    buildThreadListItems({
      threads,
      environmentId,
      searchQuery: "",
      now: "2026-06-21T00:00:00.000Z",
      toggledGroupKeys: new Set(["settled:work"]),
    });
  const layout = list(null);
  const headings = Object.fromEntries(
    layout.groupHeadings!.map(({ heading }) => [heading.key, heading.threadKeys]),
  );
  expect(headings["group:active:work"]).toEqual([
    "env:lead",
    "env:same",
    "remote:lead",
    "remote:same",
  ]);
  expect(headings["group:active:subgroup"]).toEqual(["env:sub-member"]);
  expect(headings["group:active:other"]).toEqual(["env:cross"]);
  expect(headings["group:settled:work"]).toEqual(["env:done"]);
  const itemKeys = (view: typeof layout) => view.items.map(({ thread }) => keyOf(thread));
  expect(itemKeys(layout)).toEqual([
    "env:lead",
    "env:same",
    "remote:lead",
    "remote:same",
    "env:sub-member",
    "env:cross",
    "env:loose",
    "env:done",
  ]);
  expect(itemKeys(list(remote))).toEqual(["remote:lead", "remote:same"]);
  expect(threads.map((item) => researchTagsOf(item))).toEqual([
    ...Array.from({ length: 6 }, () => [researchTagFor(ThreadId.make("lead"))]),
    [],
    [],
  ]);
});

it("lets a member remove its saved link when the source is unavailable", () => {
  const orphan = thread("orphan", { main: "missing" });
  expect(researchMenu(orphan, undefined, copy).map(({ action }) => action)).toEqual([
    "view",
    "attach",
    "unlink",
  ]);
  expect(researchTagsOf(orphan)).toEqual([researchTagFor(ThreadId.make("missing"))]);
});

it("returns only the available candidates for manual linking", () => {
  const main = thread("main", { tags: ["secret"] });
  const child = thread("child", { main: "main", tags: ["private"] });
  const without = (...hiddenTags: string[]) =>
    withoutResearchHidden(
      [main, child],
      hiddenThreadKeys([{ environmentId: env, hiddenTags, threads: [main.source, child.source] }]),
    );
  expect(without("secret").map(({ id }) => id)).toEqual(["child"]);
  expect(without("private").map(({ id }) => id)).toEqual(["main"]);
});

it("keeps plan mode only for research threads and the main threads they report to", () => {
  const plan = { interactionMode: "plan" } as const;
  const main = thread("main", plan);
  const child = thread("child", { main: "main", ...plan });
  const ordinary = thread("ordinary", plan);
  const all = [main, child, ordinary, thread("built", { main: "main" })];
  expect(all.filter((shell) => keepsResearchPlanMode(shell, all)).map(({ id }) => id)).toEqual([
    "main",
    "child",
  ]);
});

it("offers a research thread no way back to a main thread this client hides", () => {
  const main = thread("main", { latestRun: run });
  const child = thread("child", { main: "main" });
  const menu = (shell: Thread, listed: Thread[]) =>
    researchMenu(shell, researchRoles([main, child], listed).get(keyOf(shell)), copy).map(
      ({ action }) => action,
    );
  expect(menu(main, [main, child])).toEqual([
    "view",
    "inherit",
    "brief",
    "blank",
    "add",
    "summary",
  ]);
  expect(menu(main, [main])).toEqual(["view", "inherit", "brief", "blank", "add", "attach"]);
  expect(menu(child, [main, child])).toEqual(["view", "open-main", "attach", "unlink"]);
  expect(menu(child, [child])).toEqual(["view", "attach", "unlink"]);
});

it("lists only directly attached visible children in the selected environment", () => {
  const main = thread("overview-main");
  const child = thread("overview-child", { main: main.id });
  const hidden = thread("overview-hidden", { main: main.id });
  const otherEnvironment = { ...child, environmentId: EnvironmentId.make("another") };
  const native = thread("overview-native", {
    main: main.id,
    lineage: { ...main.lineage, relationshipToParent: "subagent", parentThreadId: main.id },
  });
  const all = [main, child, hidden, otherEnvironment, native];
  expect(visibleMountedChildren(refOf(main), all, [main, child, otherEnvironment, native])).toEqual(
    [child],
  );
  expect(visibleMountedChildren(refOf(main), all, [child])).toEqual([]);
});

it("shows known background work, blocked delegates and user action after the mounted thread's turn", () => {
  const mounted = thread("mounted-activity", {
    pendingBackgroundTasks: [
      { kind: "command", taskId: "seen" },
      { kind: "command", taskId: "seen" },
      { kind: "command", taskId: "hidden", sourceThreadId: ThreadId.make("hidden") },
      {
        kind: "subagent",
        taskId: "already-counted",
        childThreadId: ThreadId.make("visible-agent"),
      },
    ],
  });
  const ownRun = RunId.make("child-run");
  const visibleDelegate = presentThreadShell(env, {
    ...v2ThreadShell,
    id: ThreadId.make("visible-agent"),
    lineage: {
      ...mounted.source.lineage,
      parentThreadId: mounted.id,
      relationshipToParent: "subagent",
    },
    latestRunId: ownRun,
    activeRunId: ownRun,
    status: "running",
    blockedOnThreadWait: true,
  });
  const waiting = {
    ...visibleDelegate,
    id: ThreadId.make("approval-agent"),
    hasPendingApprovals: true,
  };
  const plan = {
    ...visibleDelegate,
    id: ThreadId.make("plan-agent"),
    runtime: null,
    blockedOnThreadWait: false,
    hasActionableProposedPlan: true,
  };
  const userInput = {
    ...plan,
    id: ThreadId.make("input-agent"),
    hasActionableProposedPlan: false,
    pendingSubagentRequest: "user_input",
  } as const;
  const backgroundOnly = { ...visibleDelegate, runtime: null };
  const visible = [mounted, backgroundOnly, waiting, plan, userInput];
  expect(mountedChildActivity(mounted, visible, mSource)).toBe(
    "Visible active agents: 4 · Agents waiting for attention: 3 · Agents waiting on background work: 1 · Visible background tasks: 1",
  );
  expect(mountedChildActivity(mounted, [mounted], mSource)).toBe("Visible background tasks: 1");
  expect(mountedChildActivity({ ...mounted, runtime: visibleDelegate.runtime }, [], mSource)).toBe(
    "Running · Background task details are unavailable during this turn.",
  );
  expect(mountedChildActivity({ ...mounted, connectionPhase: "offline" }, [], mSource)).toBe(
    "Live activity is unavailable.",
  );
});

it("opens the overview from a read-only menu, then rejects a stale hidden source", async () => {
  const main = thread("view-only");
  const state = world([main]);
  state.revoke();
  await state.actions.run("view", main);
  expect(state.opened).toEqual([main.id]);
  state.hide(main.id);
  await state.actions.run("view", main);
  expect(state.opened).toEqual([main.id]);
  expect(state.reasons).toEqual([copy.listChanged]);
});
