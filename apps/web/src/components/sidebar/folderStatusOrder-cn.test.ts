import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { sortFolderThreadsByStatus, ungroupedFirstSections } from "./folderStatusOrder-cn";

const base = {
  hasActionableProposedPlan: false,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  interactionMode: "default" as const,
  latestRun: {
    runId: "turn-1" as never,
    status: "completed" as const,
    assistantMessageId: null,
    requestedAt: "2026-03-09T10:00:00.000Z",
    startedAt: "2026-03-09T10:00:00.000Z",
    completedAt: "2026-03-09T10:05:00.000Z",
  },
  lastVisitedAt: "2026-03-09T10:06:00.000Z",
  runtime: null,
  title: "",
};
const runtime = {
  status: "running" as const,
  activeRunId: null,
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerName: "Codex",
  lastError: null,
  updatedAt: "2026-03-09T10:00:00.000Z",
};
const named = (id: string, overrides: object) => ({ ...base, ...overrides, id });

describe("sortFolderThreadsByStatus", () => {
  const working = named("working", { runtime });
  const waiting = named("waiting", { runtime: { ...runtime, status: "idle" as const } });
  const done = named("done", {});
  const unseen = named("unseen", { lastVisitedAt: "2026-03-09T10:04:00.000Z" });
  const failed = named("failed", { runtime: { ...runtime, status: "failed" as const } });
  const attention = named("attention", { hasPendingUserInput: true });

  it("orders attention, failed, ready (done and unseen in same tier), waiting, working", () => {
    const sorted = sortFolderThreadsByStatus([working, waiting, done, unseen, failed, attention]);
    expect(sorted.map((thread) => thread.id)).toEqual([
      "attention",
      "failed",
      "done",
      "unseen",
      "waiting",
      "working",
    ]);
  });

  it("keeps done and unseen in the same tier sorted by MMDD_ title and incoming order", () => {
    const sorted = sortFolderThreadsByStatus(
      [
        named("unseen-old", {
          title: "1114_unseen",
          lastVisitedAt: "2026-03-09T10:04:00.000Z",
        }),
        named("done-new", { title: "1115_done" }),
        named("unseen-same-day-b", {
          title: "1115_b",
          lastVisitedAt: "2026-03-09T10:04:00.000Z",
        }),
        named("done-same-day-a", { title: "1115_a" }),
        named("done-undated", {}),
        named("unseen-undated", { lastVisitedAt: "2026-03-09T10:04:00.000Z" }),
      ],
      new Date(2026, 10, 15),
    );
    expect(sorted.map((thread) => thread.id)).toEqual([
      "done-same-day-a",
      "unseen-same-day-b",
      "done-new",
      "unseen-old",
      "done-undated",
      "unseen-undated",
    ]);
  });

  it("keeps incoming order within a tier and handles an empty list", () => {
    const secondWorking = named("working-2", { runtime });
    expect(
      sortFolderThreadsByStatus([working, done, secondWorking]).map((thread) => thread.id),
    ).toEqual(["done", "working", "working-2"]);
    expect(sortFolderThreadsByStatus([])).toEqual([]);
  });

  it("orders a tier by MMDD_ title, newest day first, then the rest; undated last", () => {
    const titled = (id: string) => named(id, { title: id });
    const sorted = sortFolderThreadsByStatus(
      [
        titled("新会话"),
        titled("1114_haken 用量"),
        named("plain", {}),
        titled("1115_universe 规则"),
        titled("1115_glgs-poc 提交"),
        named("failed", { title: "0101_x", runtime: { ...runtime, status: "failed" as const } }),
      ],
      new Date(2026, 10, 15),
    );
    expect(sorted.map((thread) => thread.id)).toEqual([
      "failed",
      "1115_glgs-poc 提交",
      "1115_universe 规则",
      "1114_haken 用量",
      "新会话",
      "plain",
    ]);
  });

  it("treats a day after today as last year", () => {
    const titled = (id: string) => named(id, { title: id });
    const sorted = sortFolderThreadsByStatus(
      [titled("1231_old"), titled("0102_new"), titled("0101_mid")],
      new Date(2027, 0, 2),
    );
    expect(sorted.map((thread) => thread.id)).toEqual(["0102_new", "0101_mid", "1231_old"]);
  });

  it("without an MMDD_ prefix the activity date sorts in with dated titles", () => {
    const at = (month: number, day: number) => new Date(2026, month - 1, day, 15).toISOString();
    const sorted = sortFolderThreadsByStatus(
      [
        named("old-1201", { title: "1201_old", createdAt: at(11, 1) }),
        named("new-1202", {
          title: "new",
          createdAt: at(11, 1),
          latestUserAuthoredMessageAt: at(12, 2),
        }),
        named("old-1203", { title: "1203_old", createdAt: at(11, 1) }),
        named("new-1130", { title: "newer", createdAt: at(11, 30) }),
        named("bare", { title: "no dates" }),
      ],
      new Date(2026, 11, 11),
    );
    expect(sorted.map((thread) => thread.id)).toEqual([
      "old-1203",
      "new-1202",
      "old-1201",
      "new-1130",
      "bare",
    ]);
  });
});

describe("ungroupedFirstSections", () => {
  const group = { id: "g" };
  const sections = {
    pinnedThreads: [{ id: "pg", group }, { id: "p" }],
    activeThreads: [{ id: "a1" }, { id: "ag", group }, { id: "a2" }],
    workingThreads: [{ id: "wg", group }, { id: "w" }],
  };
  const ids = (threads: readonly { readonly id: string }[]) => threads.map((thread) => thread.id);

  it("lists ungrouped threads above groups by default, and keeps the mixed order when turned off", () => {
    const on = ungroupedFirstSections(true, false, sections);
    expect(ids(on.pinnedThreads)).toEqual(["p", "pg"]);
    expect(ids(on.activeThreads)).toEqual(["a1", "a2", "ag"]);
    expect(ids(on.workingThreads)).toEqual(["w", "wg"]);

    const off = ungroupedFirstSections(false, false, sections);
    expect(off).toBe(sections);
  });
});
