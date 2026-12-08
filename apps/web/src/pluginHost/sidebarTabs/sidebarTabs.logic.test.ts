import { ProjectId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  countActiveEtechThreads,
  isEtechSidebarThread,
  type EtechCountThreadLike,
} from "./sidebarTabs.logic";
import { setServerAutoTagTitleRules, type ServerAutoTagTitleRule } from "./threadTags.logic";

const NOW = "2026-12-04T10:00:00.000Z";

const NEUTRAL_SERVER_RULES: ReadonlyArray<ServerAutoTagTitleRule> = [
  {
    tag: "ETECH",
    titlePatterns: [
      "^\\d{4}_(?:[A-Za-z][A-Za-z0-9]*-\\d+\\s+)?(?:demo-ops|acme|batch|work)(?![A-Za-z0-9-])",
      "(?<![a-z0-9])(?:ACME|DEMO)-\\d+(?![a-z0-9])",
      "(?<![a-z0-9])(?:acme|alpha-portal|ops-ticketing|legacy-sir)(?![a-z0-9])",
    ],
    projectNamePatterns: ["^work$", "^demo-ops$"],
  },
];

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

beforeEach(() => {
  setServerAutoTagTitleRules(NEUTRAL_SERVER_RULES);
});

afterEach(() => {
  setServerAutoTagTitleRules([]);
});

describe("isEtechSidebarThread", () => {
  it.each([
    ["ACME-1234 登录报错排查", null, true],
    ["1204_ACME-564 停用菜单", null, true],
    ["1203_work 台式机排查", null, true],
    ["1208_batch 某事", null, true],
    ["1208_ABC-12 work 某事", null, true],
    ["1130_demo-ops 610上传调查", null, true],
    ["修复 alpha-portal 跳转", null, true],
    ["处理 legacy-sir 审批流", null, true],
    ["修复权限问题", "work", true],
    ["日常排查", "demo-ops", true],
  ])("matches ETECH rules case-insensitively (%s / %s -> %s)", (title, project, expected) => {
    expect(isEtechSidebarThread({ title }, project)).toBe(expected);
  });

  it.each([
    ["1208_universe work 是否拆出总仓", "jieyuexing-universe"],
    ["1208_universe Work Buddy 游戏平台", "jieyuexing-universe"],
    ["opencvs CLI 认证修复", "opencvs"],
    ["intellij-cvs 插件同步", "intellij-cvs"],
    ["t3code worktree 清理", "t3code-cn"],
    ["t3-plugins 邮箱订阅", "t3-plugins"],
    ["inline-brief 布局优化", "inline-brief"],
    ["game-planet 关卡数值", "game-planet"],
    ["network timeout retry", "personal-tools"],
    ["workflow parser", "my-repo"],
  ])(
    "does not misclassify open-source, personal, or non-matching titles (%s / %s)",
    (title, project) => {
      expect(isEtechSidebarThread({ title }, project)).toBe(false);
    },
  );

  it("does not infer ETECH when server rules are absent, unless tagged directly", () => {
    setServerAutoTagTitleRules([]);
    expect(isEtechSidebarThread({ title: "1208_batch 某事" }, "jieyuexing-universe")).toBe(false);
    expect(isEtechSidebarThread({ title: "1208_batch 某事", tags: ["ETECH"] }, "universe")).toBe(
      true,
    );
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
        { title: "1204_ACME-564 误判", tags: ["cn:untag:etech"] },
        "jieyuexing-universe",
      ),
    ).toBe(false);
  });
});

describe("countActiveEtechThreads", () => {
  it("counts only unarchived, unsettled, unsnoozed top-level ETECH threads", () => {
    const threads = [
      makeThread("1204_ACME-564 活跃"),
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
      makeThread("1204_ACME-999 手动移出", { tags: ["cn:untag:etech"] }),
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
