import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { NeedsYouEntry } from "../needsYou/needsYou.logic";
import {
  filterInboxEntries,
  inboxShortcutAction,
  isEtechEntry,
  nextThreadIdAfterRemoval,
  resolveInboxGtdCwd,
  resolveSelectedThreadId,
  stepSelectedThreadId,
  type InboxShortcutEventLike,
} from "./inbox.logic";

const entry = (threadId: string, title: string, project: string | null = null): NeedsYouEntry => ({
  kind: "reply",
  text: "待决摘要",
  thread: {
    threadId,
    title,
    project,
    status: "done",
    request: null,
    requestId: null,
    lastTurnCompletedAt: "2026-12-04T09:00:00.000Z",
    waitingSince: "2026-12-04T09:00:00.000Z",
  },
});

const keyEvent = (
  key: string,
  over: Partial<InboxShortcutEventLike> = {},
): InboxShortcutEventLike => ({
  key,
  target: null,
  ...over,
});

describe("isEtechEntry", () => {
  it.each([
    ["GWH-1234 登录报错排查", null, true],
    ["1204_GWH-564 停用菜单", null, true],
    ["1203_work 台式机排查", null, true],
    ["1130_osn 610上传调查", null, true],
    ["修复 nsnet-42 跳转", null, true],
    ["处理 SIR#789 审批流", null, true],
    ["修复SIR#102 界面兼容", null, true],
    ["Redmine 工时与 SharePoint 同步", null, true],
    ["WebLogic 12c + Eclipse 构建脚本", null, true],
    ["Telin / TET / TEI / GOFCAT / GLGS / OSN / CostMan", null, true],
    ["修复权限问题", "work", true],
    ["日常排查", "etech-ops", true],
  ])("matches ETECH clues case-insensitively (%s / %s -> %s)", (title, project, expected) => {
    expect(isEtechEntry(entry("t1", title, project))).toBe(expected);
  });

  it.each([
    ["opencvs CLI 认证修复", "opencvs"],
    ["intellij-cvs 插件同步", "intellij-cvs"],
    ["t3code worktree 清理", "t3code-cn"],
    ["t3-plugins 邮箱订阅", "t3-plugins"],
    ["inline-brief 布局优化", "inline-brief"],
    ["game-planet 关卡数值", "game-planet"],
    ["network timeout retry", "personal-tools"],
    ["workflow parser", "my-repo"],
  ])("does not misclassify open-source or personal projects (%s / %s)", (title, project) => {
    expect(isEtechEntry(entry("t2", title, project))).toBe(false);
  });
});

describe("filterInboxEntries", () => {
  it("filters entries by tab", () => {
    const list = [
      entry("e1", "GWH-101 修复", "work"),
      entry("p1", "opencvs 支持", "opencvs"),
      entry("e2", "CostMan 对账", "t3code-cn"),
    ];
    expect(filterInboxEntries(list, "all").map((item) => item.thread.threadId)).toEqual([
      "e1",
      "p1",
      "e2",
    ]);
    expect(filterInboxEntries(list, "etech").map((item) => item.thread.threadId)).toEqual([
      "e1",
      "e2",
    ]);
    expect(filterInboxEntries(list, "gtd")).toEqual([]);
  });
});

describe("selection helpers", () => {
  const list = [entry("a", "A"), entry("b", "B"), entry("c", "C")];

  it("keeps current selection if present and falls back to the first item when missing", () => {
    expect(resolveSelectedThreadId(list, "b")).toBe("b");
    expect(resolveSelectedThreadId(list, "missing")).toBe("a");
    expect(resolveSelectedThreadId(list, null)).toBe("a");
    expect(resolveSelectedThreadId([], "a")).toBeNull();
  });

  it("advances to the next neighbor after removal, or previous if last", () => {
    expect(nextThreadIdAfterRemoval(list, "a")).toBe("b");
    expect(nextThreadIdAfterRemoval(list, "b")).toBe("c");
    expect(nextThreadIdAfterRemoval(list, "c")).toBe("b");
    expect(nextThreadIdAfterRemoval([entry("only", "Only")], "only")).toBeNull();
  });

  it("steps selection with bounds", () => {
    expect(stepSelectedThreadId(list, null, 1)).toBe("a");
    expect(stepSelectedThreadId(list, "a", 1)).toBe("b");
    expect(stepSelectedThreadId(list, "c", 1)).toBe("c");
    expect(stepSelectedThreadId(list, "b", -1)).toBe("a");
    expect(stepSelectedThreadId(list, "a", -1)).toBe("a");
    expect(stepSelectedThreadId([], null, 1)).toBeNull();
  });
});

describe("inboxShortcutAction", () => {
  it("parses supported shortcut keys", () => {
    expect(inboxShortcutAction(keyEvent("j"))).toBe("next");
    expect(inboxShortcutAction(keyEvent("ArrowDown"))).toBe("next");
    expect(inboxShortcutAction(keyEvent("k"))).toBe("prev");
    expect(inboxShortcutAction(keyEvent("ArrowUp"))).toBe("prev");
    expect(inboxShortcutAction(keyEvent("1"))).toBe("primary");
    expect(inboxShortcutAction(keyEvent("h"))).toBe("snooze");
    expect(inboxShortcutAction(keyEvent("e"))).toBe("settle");
    expect(inboxShortcutAction(keyEvent("o"))).toBe("open");
    expect(inboxShortcutAction(keyEvent("x"))).toBeNull();
  });

  it("ignores modified, prevented, composing, editable, and side-chat events", () => {
    expect(inboxShortcutAction(keyEvent("j", { defaultPrevented: true }))).toBeNull();
    expect(inboxShortcutAction(keyEvent("j", { isComposing: true }))).toBeNull();
    expect(inboxShortcutAction(keyEvent("j", { metaKey: true }))).toBeNull();
    expect(inboxShortcutAction(keyEvent("j", { ctrlKey: true }))).toBeNull();
    expect(inboxShortcutAction(keyEvent("j", { altKey: true }))).toBeNull();
    expect(inboxShortcutAction(keyEvent("j", { shiftKey: true }))).toBeNull();

    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
      expect(
        inboxShortcutAction(keyEvent("j", { target: { tagName } as unknown as EventTarget })),
      ).toBeNull();
    }
    expect(
      inboxShortcutAction(
        keyEvent("1", {
          target: { tagName: "DIV", isContentEditable: true } as unknown as EventTarget,
        }),
      ),
    ).toBeNull();
    expect(
      inboxShortcutAction(
        keyEvent("e", {
          target: {
            tagName: "DIV",
            closest: (selector: string) => (selector.includes("data-side-chat-pane") ? {} : null),
          } as unknown as EventTarget,
        }),
      ),
    ).toBeNull();
  });
});

describe("resolveInboxGtdCwd", () => {
  const envA = EnvironmentId.make("env-a");
  const envB = EnvironmentId.make("env-b");

  it("prefers the universe root in the target environment and falls back to the first project root", () => {
    expect(
      resolveInboxGtdCwd(
        [
          { environmentId: envA, workspaceRoot: "/Users/me/other" },
          { environmentId: envA, workspaceRoot: "/Users/me/jieyuexing-universe" },
          { environmentId: envB, workspaceRoot: "/Users/me/other-b" },
        ],
        envA,
      ),
    ).toBe("/Users/me/jieyuexing-universe");

    expect(
      resolveInboxGtdCwd(
        [
          { environmentId: envA, workspaceRoot: "/Users/me/other" },
          { environmentId: envB, workspaceRoot: "/Users/me/jieyuexing-universe" },
        ],
        envA,
      ),
    ).toBe("/Users/me/other");

    expect(resolveInboxGtdCwd([], envA)).toBeNull();
    expect(resolveInboxGtdCwd([{ environmentId: envA, workspaceRoot: "/a" }], null)).toBeNull();
  });
});
