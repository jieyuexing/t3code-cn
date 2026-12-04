import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  countActiveEtechThreads,
  isEtechSidebarThread,
  resolveSidebarGtdCwd,
  type EtechCountThreadLike,
} from "./sidebarTabs.logic";

const NOW = "2026-12-04T10:00:00.000Z";

const makeThread = (
  title: string,
  over: {
    readonly projectId?: ProjectId;
    readonly tags?: ReadonlyArray<string>;
    readonly source?: { readonly tags?: ReadonlyArray<string> };
    readonly archivedAt?: string | null;
    readonly settledOverride?: string | null;
    readonly snoozedAt?: string | null;
    readonly snoozedUntil?: string | null;
  } = {},
): EtechCountThreadLike => ({
  title,
  projectId: ProjectId.make("p1"),
  archivedAt: null,
  deletedAt: null,
  settledOverride: null,
  snoozedAt: null,
  snoozedUntil: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  ...over,
});

describe("isEtechSidebarThread", () => {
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
    ["NCU / CJP / Jira 研发链路", null, true],
    ["填写工时明细", "jieyuexing-universe", true],
    ["修复权限问题", "work", true],
    ["日常排查", "etech-ops", true],
  ])("matches ETECH clues case-insensitively (%s / %s -> %s)", (title, project, expected) => {
    expect(isEtechSidebarThread({ title }, project)).toBe(expected);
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
    expect(isEtechSidebarThread({ title }, project)).toBe(false);
  });

  it("classifies any thread tagged ETECH (case-insensitively) and excludes cn:untag:etech", () => {
    expect(isEtechSidebarThread({ title: "opencvs CLI 修复", tags: ["ETECH"] }, "opencvs")).toBe(
      true,
    );
    expect(
      isEtechSidebarThread({ title: "个人整理", source: { tags: ["etech"] } }, "personal"),
    ).toBe(true);
    expect(
      isEtechSidebarThread({ title: "个人整理", tags: ["cn:favorite", "开源"] }, "personal"),
    ).toBe(false);
    expect(
      isEtechSidebarThread(
        { title: "1204_GWH-564 误判", tags: ["cn:untag:etech"] },
        "jieyuexing-universe",
      ),
    ).toBe(false);
  });
});

describe("countActiveEtechThreads", () => {
  it("counts only unarchived, unsettled, unsnoozed top-level ETECH threads", () => {
    const threads = [
      makeThread("1204_GWH-564 活跃"),
      makeThread("普通项目任务", { projectId: ProjectId.make("work") }),
      makeThread("1203_work 已归档", { archivedAt: "2026-12-03T00:00:00.000Z" }),
      makeThread("1203_work 已收起", { settledOverride: "settled" }),
      makeThread("1203_work 稍后", {
        snoozedAt: "2026-12-04T09:00:00.000Z",
        snoozedUntil: "2026-12-05T09:00:00.000Z",
      }),
      makeThread("1203_work 唤醒后", {
        snoozedAt: "2026-12-03T09:00:00.000Z",
        snoozedUntil: "2026-12-04T09:00:00.000Z",
      }),
      makeThread("opencvs CLI 修复"),
      makeThread("tagged ETECH", { tags: ["ETECH"] }),
      makeThread("1204_GWH-999 手动移出", { tags: ["cn:untag:etech"] }),
    ];

    expect(
      countActiveEtechThreads(
        threads,
        (thread) => (thread.projectId === "work" ? "work" : "t3code-cn"),
        NOW,
      ),
    ).toBe(4);
  });
});

describe("resolveSidebarGtdCwd", () => {
  const envA = EnvironmentId.make("env-a");
  const envB = EnvironmentId.make("env-b");

  it("prefers exact universe root, then universe substring, then first project root", () => {
    expect(
      resolveSidebarGtdCwd(
        [
          { environmentId: envA, workspaceRoot: "/Users/me/jieyuexing-universe-extra" },
          { environmentId: envA, workspaceRoot: "/Users/me/jieyuexing-universe/" },
          { environmentId: envB, workspaceRoot: "/Users/me/other-b" },
        ],
        envA,
      ),
    ).toBe("/Users/me/jieyuexing-universe/");

    expect(
      resolveSidebarGtdCwd(
        [
          { environmentId: envA, workspaceRoot: "/Users/me/other" },
          { environmentId: envA, workspaceRoot: "C:\\src\\jieyuexing-universe" },
        ],
        envA,
      ),
    ).toBe("C:\\src\\jieyuexing-universe");

    expect(
      resolveSidebarGtdCwd(
        [
          { environmentId: envA, workspaceRoot: "/Users/me/other" },
          { environmentId: envA, workspaceRoot: "/Users/me/jieyuexing-universe-worktree" },
        ],
        envA,
      ),
    ).toBe("/Users/me/jieyuexing-universe-worktree");

    expect(
      resolveSidebarGtdCwd(
        [
          { environmentId: envA, workspaceRoot: "/Users/me/other" },
          { environmentId: envB, workspaceRoot: "/Users/me/jieyuexing-universe" },
        ],
        envA,
      ),
    ).toBe("/Users/me/other");

    expect(resolveSidebarGtdCwd([], envA)).toBeNull();
    expect(resolveSidebarGtdCwd([{ environmentId: envA, workspaceRoot: "/a" }], null)).toBeNull();
  });
});
