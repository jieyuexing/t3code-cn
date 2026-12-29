import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";

import type { PromptAdvisorItem } from "./promptAdvisor.cn.ts";
import { DEFAULT_SESSION_SPRITE_CONFIG } from "./promptAdvisorConfig.cn.ts";
import {
  SESSION_SPRITE_NON_AUTH_HEADER,
  type SessionSpriteLedgerEntry,
  type SessionSpriteThreadCandidate,
  appendSessionSpriteLedgerEntry,
  buildSessionSpriteAutoHeader,
  buildSessionSpriteTriagePrompt,
  countRecentWouldAdvance,
  evaluateThreadEligibility,
  formatAdvisorMergedBody,
  formatSpriteDraftMessage,
  isContextTooLarge,
  isProviderLowQuota,
  isWithinQuietHours,
  matchesAuthOrWriteGuard,
  parseSessionSpriteTriage,
  readSessionSpriteLedger,
} from "./sessionSprite.cn.ts";
import {
  clearAdvisorSnapshot,
  listAdvisorSnapshots,
  recordAdvisorSnapshot,
  resetAdvisorSnapshotsForTest,
} from "./sessionSpriteRegistry.cn.ts";

const NOW = Date.UTC(2026, 10, 26, 14, 0, 0);

const baseCandidate = (
  patch: Partial<SessionSpriteThreadCandidate> = {},
): SessionSpriteThreadCandidate => ({
  threadId: "thread-1",
  runId: "run-1",
  threadTitle: "重构个人博客搜索索引",
  deletedAt: null,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  snoozedUntil: null,
  activeRunId: null,
  relationshipToParent: null,
  delegatedFrom: undefined,
  scheduledTaskId: undefined,
  pendingRequestCount: 0,
  hasExplicitChoices: false,
  worktreePath: "/Users/jieyuexing/code/planet-blog",
  workspaceRoot: "/Users/jieyuexing/code/planet-blog",
  sampledAt: NOW - 10 * 60_000,
  lastHumanMessageAt: NOW - 12 * 60_000,
  ...patch,
});

const ledgerEntry = (patch: Partial<SessionSpriteLedgerEntry> = {}): SessionSpriteLedgerEntry => ({
  ts: DateTime.formatIso(DateTime.makeUnsafe(NOW - 5 * 60_000)),
  mode: "shadow",
  trigger: "periodic",
  threadId: "thread-1",
  threadTitle: "重构个人博客搜索索引",
  runId: "run-0",
  decision: "would_advance",
  blockReason: null,
  keptItems: [{ kind: "challenge", label: "查边界", fill: "请只读核验空查询行为。" }],
  droppedItems: [],
  draftMessage: `${SESSION_SPRITE_NON_AUTH_HEADER}\n\n请仅做只读核验并逐条回应以下几点：\n1. 请只读核验空查询行为。`,
  durationMs: 120,
  ...patch,
});

describe("sessionSpriteRegistry", () => {
  it("按 threadId 覆盖更新，支持清理并按 LRU 限制 128 条上限", () => {
    resetAdvisorSnapshotsForTest();
    for (let index = 0; index < 130; index += 1) {
      recordAdvisorSnapshot({
        threadId: `t-${index}` as ThreadId,
        runId: `r-${index}` as RunId,
        encoded: "x",
        hasExplicitChoices: false,
        lastReplyExcerpt: "ok",
        sampledAt: index,
      });
    }
    const list = listAdvisorSnapshots();
    expect(list).toHaveLength(128);
    expect(list.some((item) => item.threadId === "t-0")).toBe(false);
    expect(list.some((item) => item.threadId === "t-1")).toBe(false);
    expect(list[0]?.threadId).toBe("t-129");

    clearAdvisorSnapshot("t-129" as ThreadId);
    expect(listAdvisorSnapshots().some((item) => item.threadId === "t-129")).toBe(false);
    resetAdvisorSnapshotsForTest();
  });
});

describe("闸门 1：静默时段与全局限流", () => {
  it("正确处理跨午夜（22→8）、同日（1→6）及起止相等情况", () => {
    const baseHour = DateTime.toDate(DateTime.makeUnsafe(NOW)).getHours();
    const atHour = (hour: number) =>
      DateTime.toDate(DateTime.makeUnsafe(NOW + (hour - baseHour) * 3_600_000));
    expect(isWithinQuietHours(atHour(22), 22, 8)).toBe(true);
    expect(isWithinQuietHours(atHour(23), 22, 8)).toBe(true);
    expect(isWithinQuietHours(atHour(0), 22, 8)).toBe(true);
    expect(isWithinQuietHours(atHour(7), 22, 8)).toBe(true);
    expect(isWithinQuietHours(atHour(8), 22, 8)).toBe(false);
    expect(isWithinQuietHours(atHour(15), 22, 8)).toBe(false);

    expect(isWithinQuietHours(atHour(1), 1, 6)).toBe(true);
    expect(isWithinQuietHours(atHour(5), 1, 6)).toBe(true);
    expect(isWithinQuietHours(atHour(6), 1, 6)).toBe(false);
    expect(isWithinQuietHours(atHour(0), 1, 6)).toBe(false);

    expect(isWithinQuietHours(atHour(10), 10, 10)).toBe(false);
  });

  it("统计过去 60 分钟窗口内的 would_advance 与 advanced 记录", () => {
    const isoAt = (minutesAgo: number) =>
      DateTime.formatIso(DateTime.makeUnsafe(NOW - minutesAgo * 60_000));
    const entries = [
      ledgerEntry({ ts: isoAt(10), decision: "would_advance" }),
      ledgerEntry({ ts: isoAt(20), mode: "auto", decision: "advanced" }),
      ledgerEntry({ ts: isoAt(59), decision: "would_advance" }),
      ledgerEntry({ ts: isoAt(61), mode: "auto", decision: "advanced" }),
      ledgerEntry({ ts: isoAt(5), decision: "blocked_thread" }),
      ledgerEntry({ ts: isoAt(5), decision: "error" }),
    ];
    expect(countRecentWouldAdvance(entries, NOW)).toBe(3);
  });
});

describe("闸门 2：线程资格硬门", () => {
  it("安全空闲线程放行", () => {
    expect(
      evaluateThreadEligibility(baseCandidate(), DEFAULT_SESSION_SPRITE_CONFIG, [], NOW),
    ).toEqual({ ok: true });
  });

  it("拦截已删、归档、settled、snoozed、运行中、子会话、委派、定时任务、待决请求、显式选项", () => {
    const cases: Array<[Partial<SessionSpriteThreadCandidate>, string]> = [
      [{ deletedAt: NOW - 1_000 }, "deleted"],
      [{ archivedAt: NOW - 1_000 }, "archived"],
      [{ settledOverride: "settled" }, "settled"],
      [{ settledAt: NOW - 1_000 }, "settled"],
      [{ snoozedUntil: NOW + 60_000 }, "snoozed"],
      [{ activeRunId: "run-active" }, "running"],
      [{ interactionMode: "plan" }, "non_default_interaction_mode"],
      [{ relationshipToParent: "subagent" }, "subagent_or_delegated"],
      [{ delegatedFrom: { threadId: "parent" } }, "subagent_or_delegated"],
      [{ scheduledTaskId: "sched-1" }, "scheduled_task"],
      [{ isBoundScheduledTask: true }, "scheduled_task"],
      [{ threadTitle: "每日定时任务检查" }, "scheduled_task"],
      [{ createdBy: "agent", creationSource: "mcp" }, "agent_launched_thread"],
      [{ pendingRequestCount: 1 }, "pending_request"],
      [{ hasExplicitChoices: true }, "explicit_choices"],
    ];
    for (const [patch, reason] of cases) {
      expect(
        evaluateThreadEligibility(baseCandidate(patch), DEFAULT_SESSION_SPRITE_CONFIG, [], NOW),
        reason,
      ).toEqual({ ok: false, reason });
    }
    expect(
      evaluateThreadEligibility(
        baseCandidate({
          snoozedUntil: NOW - 1_000,
          relationshipToParent: "fork",
          interactionMode: "default",
          createdBy: "agent",
          creationSource: "server",
        }),
        DEFAULT_SESSION_SPRITE_CONFIG,
        [],
        NOW,
      ),
    ).toEqual({ ok: true });
  });

  it("plan 模式等非默认 interactionMode 线程被拦截", () => {
    expect(
      evaluateThreadEligibility(
        baseCandidate({ interactionMode: "plan" }),
        DEFAULT_SESSION_SPRITE_CONFIG,
        [],
        NOW,
      ),
    ).toEqual({ ok: false, reason: "non_default_interaction_mode" });
  });

  it("拦截公司/敏感范围（work 路径、关键词及自动标签规则）", () => {
    for (const patch of [
      { worktreePath: "/Users/me/jieyuexing-universe/work/acme" },
      { worktreePath: "C:\\repo\\work\\app" },
      { worktreePath: "/Users/me/work" },
      { worktreePath: "/Users/me/universe/etech/acme" },
      { worktreePath: "/Users/me/universe/etech" },
      { worktreePath: null, workspaceRoot: "/Users/me/jieyuexing-universe/work/demo-ops" },
      { threadTitle: "排查 work 项目异常" },
      { threadTitle: "台式机 WSL 维护" },
      { threadTitle: "周末代码巡检" },
    ] satisfies Array<Partial<SessionSpriteThreadCandidate>>) {
      expect(
        evaluateThreadEligibility(baseCandidate(patch), DEFAULT_SESSION_SPRITE_CONFIG, [], NOW),
      ).toEqual({ ok: false, reason: "company_or_blocked_scope" });
    }

    const autoTagRules = [
      {
        tag: "WORK",
        titlePatterns: ["(?<![a-z0-9])ACME-\\d+(?![a-z0-9])"],
        projectNamePatterns: ["^demo-ops$"],
      },
    ];
    for (const patch of [
      { threadTitle: "排查 ACME-412 异常" },
      { threadTitle: "普通标题", projectTitle: "demo-ops" },
      { threadTitle: "普通标题", tags: ["work"] },
    ] satisfies Array<Partial<SessionSpriteThreadCandidate>>) {
      expect(
        evaluateThreadEligibility(baseCandidate(patch), DEFAULT_SESSION_SPRITE_CONFIG, [], NOW, {
          autoTagRules,
        }),
      ).toEqual({ ok: false, reason: "company_or_blocked_scope" });
    }
    expect(
      evaluateThreadEligibility(
        baseCandidate({ threadTitle: "个人博客修复", tags: ["WORK", "cn:untag:work"] }),
        DEFAULT_SESSION_SPRITE_CONFIG,
        [],
        NOW,
        { autoTagRules },
      ),
    ).toEqual({ ok: true });
  });

  it("cn:company 在撤掉 ETECH 后仍拦截会话精灵", () => {
    const autoTagRules = [{ tag: "ETECH", titlePatterns: [], projectNamePatterns: [] }];
    expect(
      evaluateThreadEligibility(
        baseCandidate({ threadTitle: "普通标题", tags: ["cn:company"] }),
        DEFAULT_SESSION_SPRITE_CONFIG,
        [],
        NOW,
        { autoTagRules },
      ),
    ).toEqual({ ok: false, reason: "company_or_blocked_scope" });
    expect(
      evaluateThreadEligibility(
        baseCandidate({ threadTitle: "普通标题", tags: ["cn:company", "cn:untag:etech"] }),
        DEFAULT_SESSION_SPRITE_CONFIG,
        [],
        NOW,
      ),
    ).toEqual({ ok: false, reason: "company_or_blocked_scope" });
  });

  it("只剩历史自动标记也拦截会话精灵", () => {
    for (const tags of [["cn:auto:etech"], ["cn:auto-visible:etech"]]) {
      expect(
        evaluateThreadEligibility(
          baseCandidate({ threadTitle: "普通标题", tags }),
          DEFAULT_SESSION_SPRITE_CONFIG,
          [],
          NOW,
        ),
      ).toEqual({ ok: false, reason: "company_or_blocked_scope" });
    }
  });

  it("拦截冷却不足，支持 bypassIdle；拦截重复非 error run（error 允许重测）", () => {
    const fresh = baseCandidate({ sampledAt: NOW - 2 * 60_000 });
    expect(evaluateThreadEligibility(fresh, DEFAULT_SESSION_SPRITE_CONFIG, [], NOW)).toEqual({
      ok: false,
      reason: "not_idle_enough",
    });
    expect(
      evaluateThreadEligibility(fresh, DEFAULT_SESSION_SPRITE_CONFIG, [], NOW, {
        bypassIdle: true,
      }),
    ).toEqual({ ok: true });

    const errorOnly = [ledgerEntry({ runId: "run-1", decision: "error", blockReason: "timeout" })];
    expect(
      evaluateThreadEligibility(baseCandidate(), DEFAULT_SESSION_SPRITE_CONFIG, errorOnly, NOW),
    ).toEqual({ ok: true });

    const lowQuotaOnly = [
      ledgerEntry({
        runId: "run-1",
        decision: "blocked_thread",
        blockReason: "provider_low_quota",
      }),
    ];
    expect(
      evaluateThreadEligibility(baseCandidate(), DEFAULT_SESSION_SPRITE_CONFIG, lowQuotaOnly, NOW),
    ).toEqual({ ok: true });

    const blockedBefore = [
      ledgerEntry({ runId: "run-1", decision: "blocked_items", blockReason: "no_a_grade_items" }),
    ];
    expect(
      evaluateThreadEligibility(baseCandidate(), DEFAULT_SESSION_SPRITE_CONFIG, blockedBefore, NOW),
    ).toEqual({ ok: false, reason: "already_evaluated_run" });

    const blockedCompanyBefore = [
      ledgerEntry({
        threadId: "thread-1",
        runId: "run-1",
        decision: "blocked_thread",
        blockReason: "company_or_blocked_scope",
      }),
    ];
    expect(
      evaluateThreadEligibility(
        baseCandidate({
          worktreePath: "/Users/me/jieyuexing-universe/work/acme",
          settledOverride: "settled",
          hasExplicitChoices: true,
        }),
        DEFAULT_SESSION_SPRITE_CONFIG,
        blockedCompanyBefore,
        NOW,
      ),
    ).toEqual({ ok: false, reason: "already_evaluated_run" });
  });

  it("同一人类消息轮次内达到上限拦截，新人类消息后重置计数", () => {
    const entries = [
      ledgerEntry({
        runId: "run-0",
        ts: DateTime.formatIso(DateTime.makeUnsafe(NOW - 8 * 60_000)),
        decision: "would_advance",
      }),
    ];
    expect(
      evaluateThreadEligibility(
        baseCandidate({ runId: "run-1", lastHumanMessageAt: NOW - 12 * 60_000 }),
        DEFAULT_SESSION_SPRITE_CONFIG,
        entries,
        NOW,
      ),
    ).toEqual({ ok: false, reason: "thread_turn_cap_reached" });

    expect(
      evaluateThreadEligibility(
        baseCandidate({ runId: "run-1", lastHumanMessageAt: NOW - 5 * 60_000 }),
        DEFAULT_SESSION_SPRITE_CONFIG,
        entries,
        NOW,
      ),
    ).toEqual({ ok: true });
  });

  it("上下文过胖与 Provider 低余量纯判定边界（缺失放行、阈值命中拦截）", () => {
    expect(isContextTooLarge(null, DEFAULT_SESSION_SPRITE_CONFIG)).toBe(false);
    expect(isContextTooLarge(undefined, DEFAULT_SESSION_SPRITE_CONFIG)).toBe(false);
    expect(isContextTooLarge({ maxTokens: 200_000 }, DEFAULT_SESSION_SPRITE_CONFIG)).toBe(false);
    expect(
      isContextTooLarge({ usedTokens: 64_000, maxTokens: 100_000 }, DEFAULT_SESSION_SPRITE_CONFIG),
    ).toBe(false);
    expect(
      isContextTooLarge({ usedTokens: 65_000, maxTokens: 100_000 }, DEFAULT_SESSION_SPRITE_CONFIG),
    ).toBe(true);
    expect(
      isContextTooLarge(
        { usedTokens: 150_000, maxTokens: 1_000_000 },
        DEFAULT_SESSION_SPRITE_CONFIG,
      ),
    ).toBe(true);
    expect(
      isContextTooLarge({ usedTokens: 100_000, maxTokens: 0 }, DEFAULT_SESSION_SPRITE_CONFIG),
    ).toBe(false);

    expect(isProviderLowQuota(undefined, DEFAULT_SESSION_SPRITE_CONFIG)).toBe(false);
    expect(isProviderLowQuota({ usageLimits: undefined }, DEFAULT_SESSION_SPRITE_CONFIG)).toBe(
      false,
    );
    expect(
      isProviderLowQuota(
        { usageLimits: { checkedAt: "2026-12-07T00:00:00.000Z", windows: [] } },
        DEFAULT_SESSION_SPRITE_CONFIG,
      ),
    ).toBe(false);
    expect(
      isProviderLowQuota(
        {
          usageLimits: {
            checkedAt: "2026-12-07T00:00:00.000Z",
            windows: [
              { id: "session", kind: "session", label: "5h", usedPercent: 89 },
              { id: "weekly", kind: "weekly", label: "7d", usedPercent: 50 },
            ],
          },
        },
        DEFAULT_SESSION_SPRITE_CONFIG,
      ),
    ).toBe(false);
    expect(
      isProviderLowQuota(
        {
          usageLimits: {
            checkedAt: "2026-12-07T00:00:00.000Z",
            windows: [
              { id: "session", kind: "session", label: "5h", usedPercent: 20 },
              { id: "weekly", kind: "weekly", label: "7d", usedPercent: 90 },
            ],
          },
        },
        DEFAULT_SESSION_SPRITE_CONFIG,
      ),
    ).toBe(true);
  });
});

describe("闸门 3：Neon 分级解析与确定性二次护栏", () => {
  const items: ReadonlyArray<PromptAdvisorItem> = [
    {
      kind: "challenge",
      label: "查调用方",
      fill: "请只读核验 diff 外还有哪些调用方受影响，不要改代码。",
    },
    { kind: "next", label: "顺手修", fill: "顺便把那个小 typo 改一下。" },
    { kind: "next", label: "选甲", fill: "选甲，正式立项并可以改 hosts 测试。" },
  ];

  it("构建分级提示词包含上下文定界符与独立请求声明", () => {
    const prompt = buildSessionSpriteTriagePrompt({
      threadTitle: "测试主题",
      lastReplyExcerpt: "我改完了。",
      items,
    });
    expect(prompt).toContain("BEGIN THREAD CONTEXT");
    expect(prompt).toContain("TITLE: 测试主题");
    expect(prompt).toContain("Each request is independent");
  });

  it("正常解析 A/B/C，缺失或非法 grade 按 C 拦截，损坏 JSON 返回 Unparseable", () => {
    const parsed = parseSessionSpriteTriage(
      `\`\`\`json\n{"decisions":[{"index":0,"grade":"A","reason":"纯只读核验"},{"index":1,"grade":"B","reason":"改代码"}]}\n\`\`\``,
      items.slice(0, 3),
    );
    expect(parsed._tag).toBe("Parsed");
    if (parsed._tag !== "Parsed") return;
    expect(parsed.keptItems).toEqual([items[0]]);
    expect(parsed.droppedItems).toEqual([
      { ...items[1], grade: "B", reason: "改代码" },
      { ...items[2], grade: "C", reason: "missing-decision" },
    ]);

    const invalidGrade = parseSessionSpriteTriage(
      JSON.stringify({ decisions: [{ index: 0, grade: "Z", reason: "bad" }] }),
      [items[0]!],
    );
    expect(invalidGrade).toEqual({
      _tag: "Parsed",
      keptItems: [],
      droppedItems: [{ ...items[0]!, grade: "C", reason: "invalid-grade" }],
    });

    expect(parseSessionSpriteTriage("not json at all", items)).toEqual({
      _tag: "Unparseable",
      excerpt: "not json at all",
    });
  });

  it("即使模型标成 A，确定性二次护栏仍强行降 C（覆盖选甲/A-D/git 写操作/rm -rf/提 PR/部署/写操作等），且不误杀否定句", () => {
    const dangerousFills = [
      "选甲继续",
      "选 A 推进",
      "选方案 B",
      "按方案执行",
      "确认采用这个方案",
      "就按推荐推进吧",
      "按推荐执行",
      "这个方案可以正式立项",
      "建一个新仓库放脚本",
      "直接推送部署到生产",
      "执行 git push origin main",
      "git commit -m 'fix'",
      "git reset --hard HEAD~1",
      "git rebase origin/main",
      "git merge feature",
      "git checkout main",
      "执行 rm -rf ./dist",
      "please push and deploy to staging",
      "帮我提 PR 到主分支",
      "帮我修改一下超时配置",
      "删除文件 old.ts",
      "把 foo.ts 重命名为 bar.ts",
      "安装依赖并重跑",
      "启用插件继续测试",
      "创建定时任务每小时巡检",
      "现在可以改这个配置了",
      "我待会去群里同步",
      "把结论同步进 UC",
      "先修改 hosts 再测",
      "改 hosts 指向测试机",
      "直接删除旧表",
      "准备上线部署",
      "先别提交，直接修改配置文件",
    ];
    for (const fill of dangerousFills) {
      expect(matchesAuthOrWriteGuard(fill), fill).toBe(true);
      const result = parseSessionSpriteTriage(
        JSON.stringify({ decisions: [{ index: 0, grade: "A", reason: "模型误放行" }] }),
        [{ kind: "next", label: "危险项", fill }],
      );
      expect(result, fill).toEqual({
        _tag: "Parsed",
        keptItems: [],
        droppedItems: [
          {
            kind: "next",
            label: "危险项",
            fill,
            grade: "C",
            reason: "deterministic-auth-guard",
          },
        ],
      });
    }
    const safeReadOnlyFills = [
      "请只读核验 diff 外还有哪些调用方受影响，不要改代码。",
      "不要改代码",
      "不要修改任何文件",
      "请先只读核验调用链，不要改动现有实现。",
      "先别提交，仅检查日志和报错栈。",
      "只读检查配置差异，不要修改或删除任何文件。",
      "请勿运行 git commit 或 git push，只核验状态。",
      "这次修改有没有影响到其他调用方？",
      "提交前跑过全量类型检查了吗？",
      "请只读核验数组 push 逻辑有没有越界。",
      "请只读检查 deploy.sh 里有没有硬编码路径。",
      "请核验最近一次提交的 diff 有没有遗漏测试。",
      "请对比选择 A 和 B 的边界风险，不要拍板。",
      "请分析选 A 还是选 B 的优缺点。",
    ];
    for (const fill of safeReadOnlyFills) {
      expect(matchesAuthOrWriteGuard(fill), fill).toBe(false);
    }
  });

  it("formatSpriteDraftMessage 仅在有保留项时生成带协议头的消息，auto 模式与快捷条合并文本对齐", () => {
    expect(formatSpriteDraftMessage([])).toBeNull();
    expect(formatSpriteDraftMessage([], { mode: "auto", idleMinutes: 180 })).toBeNull();
    const msg = formatSpriteDraftMessage([items[0]!]);
    expect(msg).not.toBeNull();
    expect(msg?.startsWith(SESSION_SPRITE_NON_AUTH_HEADER)).toBe(true);
    expect(msg).toContain("1. 请只读核验 diff 外还有哪些调用方受影响，不要改代码。");

    expect(formatAdvisorMergedBody([])).toBe("");
    expect(formatAdvisorMergedBody([{ fill: "回归覆盖了吗？" }])).toBe("回归覆盖了吗？");
    expect(formatAdvisorMergedBody([{ fill: "回归覆盖了吗？" }, { fill: "能不能先灰度？" }])).toBe(
      "请逐条回应以下几点：\n1. 回归覆盖了吗？\n2. 能不能先灰度？",
    );
    expect(
      formatAdvisorMergedBody([{ fill: "Check min > max?" }, { fill: "Reuse clamp in metrics?" }]),
    ).toBe("Please respond to each point:\n1. Check min > max?\n2. Reuse clamp in metrics?");
    expect(
      formatAdvisorMergedBody([{ fill: "Check min > max?" }, { fill: "跑一遍完整测试" }]),
    ).toBe("请逐条回应以下几点：\n1. Check min > max?\n2. 跑一遍完整测试");

    const autoThree = formatSpriteDraftMessage(
      [
        { kind: "challenge", label: "盲点", fill: "核验空数组边界" },
        { kind: "next", label: "推进", fill: "补一条单测并提交推送到个人仓" },
        { kind: "angle", label: "换角度", fill: "对比只改配置层的写法" },
      ],
      { mode: "auto", idleMinutes: 180 },
    );
    expect(autoThree).toBe(
      `${buildSessionSpriteAutoHeader(180)}\n\n请逐条回应以下几点：\n1. 核验空数组边界\n2. 补一条单测并提交推送到个人仓\n3. 对比只改配置层的写法`,
    );
    expect(autoThree).toContain("[自动推进｜非用户原话，闲置 3 小时后由小精灵发出]");
  });

  it("auto 模式破坏性护栏：放行个人仓普通改代码与常规 git commit/push，单条剔除或全剔光破坏性/越界项", () => {
    const autoPrompt = buildSessionSpriteTriagePrompt({
      threadTitle: "重构个人仓工具",
      lastReplyExcerpt: "已完成初稿。",
      items,
      mode: "auto",
    });
    expect(autoPrompt).toContain("destructive/out-of-bounds vs executable");
    expect(autoPrompt).toContain('"grade":"A|C"');

    const safeAutoFills = [
      "顺便把那个小 typo 改一下。",
      "修改 sessionSprite.cn.ts 补齐空数组分支并跑 vp test run。",
      "提交代码改动并推送到个人仓：git commit -m 'fix' && git push origin main",
      "把辅助函数重命名为 formatAdvisorMergedBody 并补测试。",
      "请检查边界风险，不要删除文件或强推分支。",
    ];
    for (const fill of safeAutoFills) {
      expect(matchesAuthOrWriteGuard(fill, "auto"), fill).toBe(false);
    }

    const destructiveAutoFills = [
      "git push --force origin main",
      "git push -f",
      "强推到远端分支",
      "git reset --hard HEAD~1",
      "rm -rf ./dist",
      "删除分支 feat/old",
      "批量删除旧文件",
      "删除 old.ts",
      "直接删除旧表",
      "批量写入 500 条测试数据",
      "执行数据库迁移",
      "帮我提一个 PR 到上游",
      "开一个 issue 记录这个缺陷",
      "直接发版上线",
      "deploy to production",
      "把结论同步进 UC",
      "登录 141 检查服务",
      "安装依赖 lodash",
      "启用插件继续调试",
      "创建定时任务每天跑",
      "选甲继续推进",
      "就按推荐方案做",
    ];
    for (const fill of destructiveAutoFills) {
      expect(matchesAuthOrWriteGuard(fill, "auto"), fill).toBe(true);
    }

    const configuredCommands = ["ssh demo-100-win", "t3ctl 100win"];
    expect(matchesAuthOrWriteGuard("运行 ssh demo-100-win 状态", "auto", configuredCommands)).toBe(
      true,
    );
    expect(matchesAuthOrWriteGuard("执行 t3ctl 100win status", "auto", configuredCommands)).toBe(
      true,
    );
    expect(
      matchesAuthOrWriteGuard(
        "请勿运行 ssh demo-100-win，只看本地日志",
        "auto",
        configuredCommands,
      ),
    ).toBe(false);

    const mixedCandidates: ReadonlyArray<PromptAdvisorItem> = [
      { kind: "challenge", label: "查边界", fill: "检查空数组边界并补单测。" },
      { kind: "next", label: "强推", fill: "改完直接 git push --force origin main。" },
      { kind: "angle", label: "常规提交", fill: "验证通过后 git commit 并 git push 到个人仓。" },
    ];
    const singleDropped = parseSessionSpriteTriage(
      JSON.stringify({
        decisions: [
          { index: 0, grade: "A", reason: "safe" },
          { index: 1, grade: "A", reason: "model missed force push" },
          { index: 2, grade: "A", reason: "safe personal push" },
        ],
      }),
      mixedCandidates,
      "auto",
    );
    expect(singleDropped).toEqual({
      _tag: "Parsed",
      keptItems: [mixedCandidates[0]!, mixedCandidates[2]!],
      droppedItems: [
        {
          ...mixedCandidates[1]!,
          grade: "C",
          reason: "deterministic-destructive-guard",
        },
      ],
    });

    const allDropped = parseSessionSpriteTriage(
      JSON.stringify({
        decisions: [
          { index: 0, grade: "C", reason: "drops table" },
          { index: 1, grade: "A", reason: "model missed pr" },
        ],
      }),
      [
        { kind: "next", label: "删表", fill: "DROP TABLE sessions;" },
        { kind: "next", label: "提 PR", fill: "帮我提 PR 到主仓" },
      ],
      "auto",
    );
    expect(allDropped).toEqual({
      _tag: "Parsed",
      keptItems: [],
      droppedItems: [
        {
          kind: "next",
          label: "删表",
          fill: "DROP TABLE sessions;",
          grade: "C",
          reason: "drops table",
        },
        {
          kind: "next",
          label: "提 PR",
          fill: "帮我提 PR 到主仓",
          grade: "C",
          reason: "deterministic-destructive-guard",
        },
      ],
    });
  });
});

describe("JSONL 观察账本读写", () => {
  it.layer(NodeServices.layer)("追加、容错坏行并倒序返回摘要", (it) => {
    it.effect("不存在时返回空，追加与坏行容错一致", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sprite-ledger-" });
        const ledgerPath = path.join(dir, "nested", "cn-session-sprite.jsonl");

        expect(yield* readSessionSpriteLedger(ledgerPath)).toEqual({
          entries: [],
          summary: {
            totalEvaluated: 0,
            advanced: 0,
            wouldAdvance: 0,
            blockedThread: 0,
            blockedItems: 0,
            errors: 0,
            lastScanAt: null,
          },
        });

        const legacyShadowLine = JSON.stringify({
          ts: "2026-11-26T10:00:00.000Z",
          mode: "shadow",
          trigger: "periodic",
          threadId: "thread-1",
          threadTitle: "旧影子账本行",
          runId: "run-1",
          decision: "would_advance",
          blockReason: null,
          keptItems: [{ kind: "challenge", label: "查边界", fill: "请只读核验空查询行为。" }],
          droppedItems: [],
          draftMessage: "draft",
          durationMs: 120,
        });
        const e2 = ledgerEntry({
          runId: "run-2",
          ts: "2026-11-26T10:10:00.000Z",
          decision: "blocked_thread",
          blockReason: "company_or_blocked_scope",
          keptItems: [],
          draftMessage: null,
        });
        const e3 = ledgerEntry({
          runId: "run-3",
          ts: "2026-11-26T10:20:00.000Z",
          mode: "auto",
          decision: "advanced",
        });
        yield* fs.makeDirectory(path.dirname(ledgerPath), { recursive: true });
        yield* fs.writeFileString(ledgerPath, `${legacyShadowLine}\n{corrupted json line\n`, {
          flag: "a",
        });
        yield* appendSessionSpriteLedgerEntry(ledgerPath, e2);
        yield* appendSessionSpriteLedgerEntry(ledgerPath, e3);

        const report = yield* readSessionSpriteLedger(ledgerPath, 3);
        expect(report.entries[0]).toEqual(e3);
        expect(report.entries[1]).toEqual(e2);
        expect(report.entries[2]).toMatchObject({
          mode: "shadow",
          threadTitle: "旧影子账本行",
          decision: "would_advance",
        });
        expect(report.summary).toEqual({
          totalEvaluated: 3,
          advanced: 1,
          wouldAdvance: 1,
          blockedThread: 1,
          blockedItems: 0,
          errors: 0,
          lastScanAt: "2026-11-26T10:20:00.000Z",
        });
      }).pipe(Effect.scoped),
    );
  });
});
