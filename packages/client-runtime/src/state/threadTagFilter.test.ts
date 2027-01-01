import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { threadKey } from "./entities.ts";
import { hiddenThreadKeys, NO_HIDDEN_THREADS, visibleLinkedThreads } from "./threadTagFilter.ts";

const local = EnvironmentId.make("local");
const linked = EnvironmentId.make("linked");

const thread = (
  id: string,
  tags: Array<string>,
  parent?: { readonly id: string; readonly relationship: "fork" | "subagent" },
  delegatedFrom?: { readonly environmentId: EnvironmentId; readonly id: string },
) => ({
  id: ThreadId.make(id),
  tags,
  lineage: {
    parentThreadId: parent === undefined ? null : ThreadId.make(parent.id),
    relationshipToParent: parent?.relationship ?? null,
    rootThreadId: ThreadId.make(parent?.id ?? id),
  },
  ...(delegatedFrom === undefined
    ? {}
    : {
        delegatedFrom: {
          environmentId: delegatedFrom.environmentId,
          threadId: ThreadId.make(delegatedFrom.id),
          title: "parent",
        },
      }),
});

const localThreads = [
  thread("private", ["private"]),
  thread("private-subagent", [], { id: "private", relationship: "subagent" }),
  thread("private-fork", [], { id: "private", relationship: "fork" }),
  thread("plain", []),
  thread("plain-private-side-chat", ["private"], { id: "plain", relationship: "subagent" }),
];
const linkedThreads = [
  thread("delegated-from-private", [], undefined, { environmentId: local, id: "private" }),
  thread("linked-client", ["client"]),
];
const hiddenIds = (localTags: Array<string> | null, linkedTags: Array<string> | null) =>
  [
    ...hiddenThreadKeys([
      { environmentId: local, threads: localThreads, hiddenTags: localTags },
      { environmentId: linked, threads: linkedThreads, hiddenTags: linkedTags },
    ]),
  ].toSorted();
const key = (environmentId: EnvironmentId, id: string) =>
  threadKey({ environmentId, threadId: ThreadId.make(id) });

describe("hiddenThreadKeys", () => {
  it("hides a tagged thread with its subagents and linked tasks, but not its forks", () => {
    expect(hiddenIds(["private"], null)).toEqual(
      [
        key(local, "private"),
        key(local, "private-subagent"),
        key(linked, "delegated-from-private"),
      ].toSorted(),
    );
  });

  it("judges an archive page against live hidden parents", () => {
    const archived = hiddenThreadKeys(
      [{ environmentId: linked, threads: [linkedThreads[0]!], hiddenTags: null }],
      new Set([key(local, "private")]),
    );
    expect([...archived]).toEqual([key(linked, "delegated-from-private")]);
  });

  it("hides a child whose parent is not loaded while any environment hides tags", () => {
    const orphan = thread("orphan-task", [], undefined, { environmentId: local, id: "archived" });
    const keys = (localTags: Array<string> | null, linkedTags: Array<string> | null) => [
      ...hiddenThreadKeys([
        { environmentId: local, threads: [], hiddenTags: localTags },
        { environmentId: linked, threads: [orphan], hiddenTags: linkedTags },
      ]),
    ];
    expect(keys(["private"], null)).toEqual([key(linked, "orphan-task")]);
    expect(keys(null, ["client"])).toEqual([key(linked, "orphan-task")]);
    expect(keys(null, null)).toEqual([]);
  });

  it("applies each environment's own tags", () => {
    expect(hiddenIds(null, ["client", "private"])).toEqual([key(linked, "linked-client")]);
  });

  it("hides the copies a moved thread left behind with its continuation, not the reverse", () => {
    const movedFrom = (environmentId: EnvironmentId, id: string) => ({
      movedFrom: { environmentId, threadId: ThreadId.make(id) },
    });
    const hidden = hiddenThreadKeys([
      {
        environmentId: local,
        hiddenTags: ["private"],
        threads: [
          thread("first-copy", []),
          thread("first-copy-subagent", [], { id: "first-copy", relationship: "subagent" }),
          {
            ...thread("departed-copy", []),
            handoff: {
              handoffId: "handoff",
              state: "departed" as const,
              environmentId: linked,
              label: "Linked",
              threadId: ThreadId.make("continuation"),
            },
          },
          thread("private-copy", ["private"]),
        ],
      },
      {
        environmentId: linked,
        hiddenTags: ["private"],
        threads: [
          { ...thread("second-copy", []), ...movedFrom(local, "first-copy") },
          { ...thread("continuation", ["private"]), ...movedFrom(linked, "second-copy") },
          { ...thread("visible-continuation", []), ...movedFrom(local, "private-copy") },
        ],
      },
    ]);
    expect([...hidden].toSorted()).toEqual(
      [
        key(local, "first-copy"),
        key(local, "first-copy-subagent"),
        key(local, "departed-copy"),
        key(local, "private-copy"),
        key(linked, "second-copy"),
        key(linked, "continuation"),
      ].toSorted(),
    );
  });

  it("judges loaded PR rows by visibility and leaves out unloaded rows while hiding", () => {
    const hidden = hiddenThreadKeys([
      { environmentId: local, threads: localThreads, hiddenTags: ["private"] },
    ]);
    const rows = [
      { id: ThreadId.make("private-subagent") },
      { id: ThreadId.make("plain-private-side-chat") },
      { id: ThreadId.make("off-shell") },
    ];
    const loaded = localThreads.map((entry) => ({ environmentId: local, threadId: entry.id }));
    const visible = (hiding: boolean) =>
      visibleLinkedThreads(rows, local, loaded, hidden, hiding).map((row) => row.id);
    expect(visible(true)).toEqual(["plain-private-side-chat"]);
    // Another machine hides tags while nothing here is hidden: unloaded rows still stay out.
    expect(
      visibleLinkedThreads(rows, local, loaded, NO_HIDDEN_THREADS, true).map((row) => row.id),
    ).toEqual(["private-subagent", "plain-private-side-chat"]);
    expect(visibleLinkedThreads(rows, local, loaded, NO_HIDDEN_THREADS, false)).toBe(rows);
  });
});

describe("hiddenThreadKeys with a hidden ETECH tag", () => {
  const ids = (
    threads: ReadonlyArray<ReturnType<typeof thread>>,
    hiddenTags: Array<string> | null,
    ...archivePage: [alreadyHidden?: Set<string>, loadedElsewhere?: Set<string>]
  ) =>
    [
      ...hiddenThreadKeys([{ environmentId: local, threads, hiddenTags }], ...archivePage),
    ].toSorted();
  const keys = (...names: Array<string>) => names.map((id) => key(local, id)).toSorted();

  const company = [
    thread("marker", ["cn:company"]),
    thread("legacy", [" Etech "]),
    thread("auto", ["cn:auto:etech"]),
    thread("auto-visible", ["CN:Auto-Visible:ETECH"]),
  ];
  const unprotected = [
    thread("plain", []),
    thread("untagged", ["cn:untag:etech"]),
    thread("grouped", ["cn:grouped:etech"]),
  ];

  it("hides threads that carry company data however the setting is spelled", () => {
    for (const setting of ["ETECH", " etech "]) {
      expect(ids([...company, ...unprotected], [setting])).toEqual(
        keys("marker", "legacy", "auto", "auto-visible"),
      );
    }
  });

  it("leaves company threads alone unless ETECH is hidden, and other tags exact", () => {
    expect(ids(company, null)).toEqual([]);
    expect(ids(company, ["private", "cn"])).toEqual([]);
    expect(ids([thread("cased", ["Private"])], ["private", "ETECH"])).toEqual([]);
  });

  it("标签设置尚未加载时隐藏带公司标记的子会话，保留无标记的父会话", () => {
    const threads = [
      thread("plain", []),
      thread("child", ["cn:company"], { id: "plain", relationship: "subagent" }),
    ];
    expect([
      ...hiddenThreadKeys([{ environmentId: local, threads, hiddenTags: "unread" }]),
    ]).toEqual([key(local, "child")]);
  });

  it("keeps a company child hidden under a visible parent, live or archived", () => {
    const parent = { id: "plain", relationship: "subagent" } as const;
    const children = [
      thread("company-subagent", ["cn:company"], parent),
      thread("company-task", ["cn:company"], undefined, { environmentId: local, id: "plain" }),
      thread("grandchild", [], { id: "company-subagent", relationship: "subagent" }),
      thread("ordinary-subagent", ["private"], parent),
    ];
    const expected = keys("company-subagent", "company-task", "grandchild");
    expect(ids([thread("plain", []), ...children], ["ETECH", "private"])).toEqual(expected);
    expect(ids(children, ["ETECH", "private"], new Set(), new Set(keys("plain")))).toEqual(
      expected,
    );
  });

  it("hides the children of a company thread across environments", () => {
    const task = thread("task", [], undefined, { environmentId: local, id: "marker" });
    const hidden = hiddenThreadKeys([
      { environmentId: local, threads: company.slice(0, 1), hiddenTags: ["ETECH"] },
      { environmentId: linked, threads: [task, thread("own", ["cn:company"])], hiddenTags: null },
    ]);
    expect([...hidden].toSorted()).toEqual([key(linked, "task"), key(local, "marker")].toSorted());
  });
});
