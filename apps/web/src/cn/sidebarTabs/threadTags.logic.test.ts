import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { majorTagTone } from "./majorTagTone.cn";
import {
  AUTO_TAG_MARKER_PREFIX,
  AUTO_UNTAG_PREFIX,
  DEFAULT_SUGGESTED_TAGS,
  collectSidebarTagCounts,
  collectTagSuggestions,
  findStoredAutoTagMarker,
  findStoredMatchingTag,
  findStoredSuppressionTag,
  getEffectiveThreadTagNames,
  getEffectiveThreadTags,
  getSuppressedAutoTagKeys,
  getSuppressedAutoTagLabels,
  getUserThreadTags,
  inferAutoThreadTags,
  isInternalThreadTag,
  isIsolatedWorkTag,
  isSameThreadTag,
  isTagInList,
  majorTagRank,
  makeAutoMarkerInternalTag,
  makeAutoUntagInternalTag,
  normalizeUserTagInput,
  planThreadTagEdit,
  resolveIsolatedWorkTag,
  resolveMajorTags,
  setServerAutoTagTitleRules,
  threadHasAnyEffectiveTag,
  threadHasEffectiveTag,
  toggleTagInList,
  withPinnedSidebarTags,
  threadHasUserTag,
  type ServerAutoTagTitleRule,
  type SidebarTagThreadLike,
} from "./threadTags.logic";

const NOW = "2026-12-04T10:00:00.000Z";

const NEUTRAL_SERVER_RULES: ReadonlyArray<ServerAutoTagTitleRule> = [
  {
    tag: "WORK",
    titlePatterns: [
      "^\\d{4}_(?:[A-Za-z][A-Za-z0-9]*-\\d+\\s+)?(?:demo-ops|acme|batch|work)(?![A-Za-z0-9-])",
      "(?<![a-z0-9])(?:ACME|DEMO)-\\d+(?![a-z0-9])",
      "(?<![a-z0-9])(?:acme|alpha-portal|ops-ticketing|legacy-sir)(?![a-z0-9])",
    ],
    projectNamePatterns: ["^demo-work$"],
  },
];

const TWO_MAJOR_RULES: ReadonlyArray<ServerAutoTagTitleRule> = [
  ...NEUTRAL_SERVER_RULES,
  { tag: "HOME", titlePatterns: ["^\\d{4}_home"] },
];

function makeTagThread(over: Partial<SidebarTagThreadLike> = {}): SidebarTagThreadLike {
  return {
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    snoozedAt: null,
    snoozedUntil: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    ...over,
  };
}

afterEach(() => {
  setServerAutoTagTitleRules([]);
});

describe("threadTags.logic", () => {
  it("detects internal cn: tags, untag prefixes, and resolves isolated work tags from server rules", () => {
    expect(isInternalThreadTag("cn:favorite")).toBe(true);
    expect(isInternalThreadTag("cn:untag:work")).toBe(true);
    expect(isInternalThreadTag("cn:custom")).toBe(true);
    expect(isInternalThreadTag("WORK")).toBe(false);

    expect(AUTO_UNTAG_PREFIX).toBe("cn:untag:");
    expect(makeAutoUntagInternalTag("  WORK  ")).toBe("cn:untag:work");

    expect(resolveIsolatedWorkTag([])).toBeNull();
    expect(resolveIsolatedWorkTag(NEUTRAL_SERVER_RULES)).toBe("WORK");
    expect(isSameThreadTag("WORK", " work ")).toBe(true);
    expect(isIsolatedWorkTag("WORK", "WORK")).toBe(true);
    expect(isIsolatedWorkTag("work", "WORK")).toBe(true);
    expect(isIsolatedWorkTag(" Work ", "WORK")).toBe(true);
    expect(isIsolatedWorkTag("WORK", null)).toBe(false);
    expect(isIsolatedWorkTag("开源", "WORK")).toBe(false);
  });

  it("treats every server rule tag as a major tag while only the first isolates work", () => {
    expect(resolveMajorTags([])).toEqual([]);
    expect(resolveMajorTags([...TWO_MAJOR_RULES, { tag: "cn:x" }, { tag: " home " }])).toEqual([
      "WORK",
      "HOME",
    ]);
    expect(resolveIsolatedWorkTag(TWO_MAJOR_RULES)).toBe("WORK");
    expect(isIsolatedWorkTag("HOME", resolveIsolatedWorkTag(TWO_MAJOR_RULES))).toBe(false);

    const majorTags = resolveMajorTags(TWO_MAJOR_RULES);
    expect(majorTagRank("work", majorTags)).toBe(0);
    expect(majorTagRank("HOME", majorTags)).toBe(1);
    expect(majorTagRank("开源", majorTags)).toBe(-1);
    expect(majorTagTone(0)?.badge).toContain("primary");
    expect(majorTagTone(1)?.badge).not.toContain("primary");
    expect(majorTagTone(-1)).toBeNull();
  });

  it("sorts major tags before ordinary tags in counts and in a thread's own tags", () => {
    const threads = [
      makeTagThread({ title: "1211_home 事", tags: ["开源"] }),
      makeTagThread({ title: "闲聊 1", tags: ["开源"] }),
      makeTagThread({ title: "闲聊 2", tags: ["开源"] }),
      makeTagThread({ title: "ACME-1 业务" }),
    ];
    expect(
      collectSidebarTagCounts(threads, () => null, NOW, true, TWO_MAJOR_RULES).map((c) => c.tag),
    ).toEqual(["WORK", "HOME", "开源"]);
    expect(
      collectSidebarTagCounts(threads, () => null, NOW, false, TWO_MAJOR_RULES).map((c) => c.tag),
    ).toEqual(["HOME", "开源"]);
    expect(
      getEffectiveThreadTagNames(
        makeTagThread({ title: "ACME-1 业务", tags: ["开源", "HOME"] }),
        null,
        TWO_MAJOR_RULES,
      ),
    ).toEqual(["WORK", "HOME", "开源"]);
  });

  it("extracts user tags, filters cn:*, trims and deduplicates case-insensitively", () => {
    expect(
      getUserThreadTags({
        tags: ["cn:favorite", "  开源 ", "", "OPEN", "open", "个人", "cn:pin"],
      }),
    ).toEqual(["开源", "OPEN", "个人"]);

    expect(
      getUserThreadTags({
        source: { tags: ["cn:favorite", "紧急"] },
      }),
    ).toEqual(["紧急"]);

    expect(threadHasUserTag({ tags: ["cn:favorite", "OpenSource"] }, "opensource")).toBe(true);
    expect(threadHasUserTag({ tags: ["cn:favorite"] }, "cn:favorite")).toBe(false);
  });

  it("validates user tag input against empty, control chars, max length, and cn: prefix", () => {
    expect(normalizeUserTagInput("  开源  ")).toEqual({ ok: true, value: "开源" });
    expect(normalizeUserTagInput("   ").ok).toBe(false);
    expect(normalizeUserTagInput("line1\nline2").ok).toBe(false);
    expect(normalizeUserTagInput("bad\u0007tag").ok).toBe(false);
    expect(normalizeUserTagInput("a".repeat(65)).ok).toBe(false);
    expect(normalizeUserTagInput("a".repeat(64))).toEqual({ ok: true, value: "a".repeat(64) });
    expect(normalizeUserTagInput("cn:favorite").ok).toBe(false);
    expect(normalizeUserTagInput("CN:test").ok).toBe(false);
  });

  it("finds the exact stored string for case-insensitive tag removal", () => {
    expect(findStoredMatchingTag({ tags: ["cn:favorite", "WorkItem", "开源"] }, "workitem")).toBe(
      "WorkItem",
    );
    expect(findStoredMatchingTag({ source: { tags: ["  CustomTag "] } }, "customtag")).toBe(
      "  CustomTag ",
    );
    expect(findStoredMatchingTag({ tags: ["cn:favorite"] }, "cn:favorite")).toBeNull();
  });

  it("collects sidebar tag counts excluding configured isolated-work tag, internal tags, archived, deleted and subagent threads", () => {
    setServerAutoTagTitleRules(NEUTRAL_SERVER_RULES);
    const rootId = ThreadId.make("root");
    const subId = ThreadId.make("sub");

    const threads: SidebarTagThreadLike[] = [
      makeTagThread({ tags: ["cn:favorite", "WORK", "开源", "紧急"] }),
      makeTagThread({ tags: ["开源", "个人"] }),
      makeTagThread({ tags: ["开源"], settledOverride: "settled" }),
      makeTagThread({
        tags: ["个人"],
        snoozedAt: "2026-12-04T09:00:00.000Z",
        snoozedUntil: "2026-12-05T09:00:00.000Z",
      }),
      makeTagThread({ tags: ["个人"], settledOverride: "settled" }),
      makeTagThread({ tags: ["归档标签"], archivedAt: "2026-12-01T00:00:00.000Z" }),
      makeTagThread({ tags: ["删除标签"], deletedAt: "2026-12-01T00:00:00.000Z" }),
      makeTagThread({
        tags: ["子代理标签"],
        lineage: { rootThreadId: rootId, parentThreadId: rootId, relationshipToParent: "subagent" },
      }),
      makeTagThread({
        tags: ["分支标签"],
        lineage: { rootThreadId: rootId, parentThreadId: subId, relationshipToParent: "fork" },
      }),
    ];

    expect(collectSidebarTagCounts(threads, undefined, NOW)).toEqual([
      { tag: "开源", activeCount: 2, totalCount: 3 },
      { tag: "个人", activeCount: 1, totalCount: 3 },
      { tag: "分支标签", activeCount: 1, totalCount: 1 },
      { tag: "紧急", activeCount: 1, totalCount: 1 },
    ]);
  });

  it("does not infer WORK without server rules while keeping local rules and stored WORK tags intact", () => {
    expect(inferAutoThreadTags({ title: "1208_batch 某事" }, "jieyuexing-universe", [])).toEqual(
      [],
    );
    expect(inferAutoThreadTags({ title: "1208_ABC-12 work 某事" }, "demo-work", [])).toEqual([]);
    expect(inferAutoThreadTags({ title: "t3code-cn 分栏融合" }, "jieyuexing-universe", [])).toEqual(
      ["T3"],
    );
    expect(
      getEffectiveThreadTags({ title: "普通会话", tags: ["WORK", "cn:auto:work"] }, "universe", []),
    ).toEqual([{ tag: "WORK", source: "auto" }]);
  });

  it("只显示手动 ETECH，兼容旧规则、旧自动标签和后台标记", () => {
    const rules = [
      { tag: " ETECH ", titlePatterns: ["^旧标题$"], projectNamePatterns: ["^旧项目$"] },
      { tag: "总仓", titlePatterns: ["^仓库标题$"] },
    ];
    const legacy = makeTagThread({ tags: [" ETECH ", "CN:AUTO:ETECH", "cn:company", "紧急"] });
    const manual = makeTagThread({ title: "仓库标题", tags: ["紧急", "ETECH", "cn:company"] });
    expect.soft(getEffectiveThreadTagNames({ title: "旧标题" }, null, rules)).toEqual([]);
    expect.soft(getEffectiveThreadTagNames({ title: "普通会话" }, "旧项目", rules)).toEqual([]);
    expect.soft(getEffectiveThreadTagNames(legacy, null, rules)).toEqual(["紧急"]);
    expect.soft(getEffectiveThreadTags(manual, null, rules)).toEqual([
      { tag: "ETECH", source: "manual" },
      { tag: "总仓", source: "auto" },
      { tag: "紧急", source: "manual" },
    ]);
    expect.soft(collectSidebarTagCounts([legacy, manual], undefined, NOW, true, rules)).toEqual([
      { tag: "ETECH", activeCount: 1, totalCount: 1 },
      { tag: "总仓", activeCount: 1, totalCount: 1 },
      { tag: "紧急", activeCount: 2, totalCount: 2 },
    ]);
    expect
      .soft(resolveMajorTags([{ tag: "cn:company" }, { tag: "ETECH" }, ...rules.slice(1)]))
      .toEqual(["ETECH", "总仓"]);
    expect
      .soft(
        getSuppressedAutoTagLabels(
          { tags: ["cn:untag:etech", "cn:untag:cn:company", "cn:untag:总仓"] },
          null,
          rules,
        ),
      )
      .toEqual(["总仓"]);
    expect.soft(collectTagSuggestions([legacy, manual], [], undefined, rules)).toContain("ETECH");
    for (const input of ["ETECH", "etech", " #eTeCh "]) {
      expect.soft(normalizeUserTagInput(input)).toEqual({ ok: true, value: "ETECH" });
    }
  });

  it("在管理窗口把隐藏的旧 ETECH 转为手动标签，移除后仍可重新添加", () => {
    const tags = new Set(["ETECH", "cn:auto:etech", "cn:company", "紧急"]);
    const edit = (tagged: boolean) => {
      const thread = { tags: [...tags] };
      for (const change of planThreadTagEdit(thread, "ETECH", tagged, null)) {
        if (change.tagged) tags.add(change.tag);
        else tags.delete(change.tag);
      }
      return getEffectiveThreadTagNames({ tags: [...tags] });
    };
    expect(getEffectiveThreadTagNames({ tags: [...tags] })).toEqual(["紧急"]);
    expect(edit(true)).toContain("ETECH");
    expect(edit(false)).toEqual(["紧急"]);
    expect(tags.has("cn:company")).toBe(true);
    expect(edit(true)).toContain("ETECH");
    expect(tags.has("cn:auto:etech")).toBe(false);
  });

  it("规则自动打上的 ETECH 正常显示，移除时写撤标记录，手动添加则升为手动", () => {
    const auto = ["ETECH", "cn:auto-visible:etech", "cn:company", "紧急"];
    expect(getEffectiveThreadTags({ tags: auto })).toContainEqual({ tag: "ETECH", source: "auto" });
    expect(getEffectiveThreadTagNames({ tags: auto })).toEqual(["ETECH", "紧急"]);
    expect(planThreadTagEdit({ tags: auto }, "ETECH", false, null)).toEqual([
      { tag: "cn:untag:etech", tagged: true },
      { tag: "ETECH", tagged: false },
      { tag: "cn:auto-visible:etech", tagged: false },
    ]);
    expect(planThreadTagEdit({ tags: auto }, "ETECH", true, null)).toEqual([
      { tag: "cn:auto-visible:etech", tagged: false },
    ]);
    const removed = ["cn:untag:etech", "cn:company", "紧急"];
    expect(planThreadTagEdit({ tags: removed }, "ETECH", false, null)).toEqual([]);
    expect(planThreadTagEdit({ tags: removed }, "ETECH", true, null)).toEqual([
      { tag: "cn:untag:etech", tagged: false },
      { tag: "ETECH", tagged: true },
    ]);
  });

  it("infers WORK from server title/project rules including known bad samples and local rules", () => {
    setServerAutoTagTitleRules(NEUTRAL_SERVER_RULES);

    expect(inferAutoThreadTags({ title: "1208_batch 某事" }, "jieyuexing-universe")).toEqual([
      "WORK",
    ]);
    expect(inferAutoThreadTags({ title: "1208_ABC-12 work 某事" }, "jieyuexing-universe")).toEqual([
      "WORK",
    ]);
    expect(inferAutoThreadTags({ title: "1204_ACME-564 停用菜单" }, "jieyuexing-universe")).toEqual(
      ["WORK"],
    );

    expect(
      inferAutoThreadTags({ title: "1208_universe work 是否拆出总仓" }, "jieyuexing-universe"),
    ).toEqual(["总仓"]);
    expect(
      inferAutoThreadTags({ title: "1208_universe Work Buddy 游戏平台" }, "jieyuexing-universe"),
    ).toEqual(["总仓", "游戏"]);

    expect(inferAutoThreadTags({ title: "t3code-cn 分栏融合" }, "jieyuexing-universe")).toEqual([
      "T3",
    ]);

    expect(
      inferAutoThreadTags(
        {
          title: "Fix sidebar alignment",
          pullRequests: [{ repository: "jieyuexing/t3code-cn" }],
        },
        "jieyuexing-universe",
      ),
    ).toEqual(["T3"]);

    expect(
      inferAutoThreadTags({ title: "总仓 workspaces 与台式机同步" }, "jieyuexing-universe"),
    ).toEqual(["总仓"]);

    expect(inferAutoThreadTags({ title: "每日同步与 cron 巡检" }, "jieyuexing-universe")).toEqual([
      "定时",
    ]);

    expect(
      inferAutoThreadTags({ title: "inline-brief 与 pluginradar 联合重构" }, "jieyuexing-universe"),
    ).toEqual(["T3", "开源"]);

    expect(inferAutoThreadTags({ title: "关卡数值调整" }, "game-planet")).toEqual(["游戏"]);
    expect(inferAutoThreadTags({ title: "博客与 X 运营排期" }, "writing")).toEqual(["写作"]);
    expect(inferAutoThreadTags({ title: "随便聊聊" }, "jieyuexing-universe")).toEqual([]);

    const titleTags = (title: string) => inferAutoThreadTags({ title }, "jieyuexing-universe");
    expect(titleTags("Work Buddy 游戏平台可行性")).toEqual(["游戏"]);
    expect(titleTags("R1: T3 共享工作台 100x 架构审视")).toEqual(["T3"]);
    expect(titleTags("P2 t3code-cn 会话推进小精灵护栏")).toEqual(["T3"]);
    expect(titleTags("日历到期提醒（每天 08:15）")).toEqual(["定时"]);
    expect(titleTags("开工快进钩子真实会话复核（12-08 一次性）")).toEqual(["定时"]);
    expect(titleTags("每日微信价值提取")).toEqual([]);
    expect(titleTags("haken 解析多个固定时间（R2）")).toEqual(["开源"]);
    expect(titleTags("1207_page-imagery-skill 并入代码画封面路线")).toEqual(["开源"]);
    expect(titleTags("Neon 汴梁城像素基座讨论（Ultra 重派）")).toEqual(["游戏"]);
  });

  it("resolves effective tags with manual spelling override, cn:untag suppression, and suppression lookup", () => {
    setServerAutoTagTitleRules(NEUTRAL_SERVER_RULES);

    const threadWithOverrides = {
      title: "1204_ACME-564 t3code-cn 巡检",
      tags: ["cn:favorite", "t3", "cn:untag:work", "紧急"],
    };

    expect(getSuppressedAutoTagKeys(threadWithOverrides)).toEqual(new Set(["work"]));
    expect(findStoredSuppressionTag(threadWithOverrides, "WORK")).toBe("cn:untag:work");
    expect(findStoredSuppressionTag(threadWithOverrides, "T3")).toBeNull();

    expect(getEffectiveThreadTags(threadWithOverrides, "jieyuexing-universe")).toEqual([
      { tag: "t3", source: "manual" },
      { tag: "定时", source: "auto" },
      { tag: "紧急", source: "manual" },
    ]);
    expect(getEffectiveThreadTagNames(threadWithOverrides, "jieyuexing-universe")).toEqual([
      "t3",
      "定时",
      "紧急",
    ]);
    expect(threadHasEffectiveTag(threadWithOverrides, "WORK", "jieyuexing-universe")).toBe(false);
    expect(threadHasEffectiveTag(threadWithOverrides, "T3", "jieyuexing-universe")).toBe(true);
    expect(threadHasEffectiveTag(threadWithOverrides, "定时", "jieyuexing-universe")).toBe(true);
  });

  it("collects sidebar tag counts from effective tags including auto tags while excluding WORK", () => {
    setServerAutoTagTitleRules(NEUTRAL_SERVER_RULES);

    const threads: SidebarTagThreadLike[] = [
      makeTagThread({ title: "1204_ACME-564 停用菜单" }),
      makeTagThread({ title: "t3code-cn 定时任务巡检" }),
      makeTagThread({ title: "总仓台式机配置", settledOverride: "settled" }),
      makeTagThread({ title: "1204_ACME-100 被屏蔽", tags: ["cn:untag:work", "总仓"] }),
    ];

    expect(collectSidebarTagCounts(threads, () => "jieyuexing-universe", NOW)).toEqual([
      { tag: "总仓", activeCount: 1, totalCount: 2 },
      { tag: "定时", activeCount: 1, totalCount: 1 },
      { tag: "T3", activeCount: 1, totalCount: 1 },
    ]);
    const withIsolatedWork = collectSidebarTagCounts(
      threads,
      () => "jieyuexing-universe",
      NOW,
      true,
    );
    expect(withIsolatedWork).toHaveLength(4);
    expect(withIsolatedWork).toContainEqual({ tag: "WORK", activeCount: 1, totalCount: 1 });
  });

  it("collects tag suggestions from visible threads, current tags, server rules, and default presets without duplicates", () => {
    const suggestions = collectTagSuggestions(
      [
        { title: "t3code-cn 调试", tags: ["cn:favorite", "自定义", "开源"], archivedAt: null },
        { tags: ["已归档"], archivedAt: "2026-12-01T00:00:00.000Z" },
      ],
      ["当前标签", "demo-ops"],
      () => "jieyuexing-universe",
      NEUTRAL_SERVER_RULES,
    );

    expect(suggestions).toEqual([
      "T3",
      "自定义",
      "开源",
      "当前标签",
      "demo-ops",
      "WORK",
      ...DEFAULT_SUGGESTED_TAGS.filter((t) => t !== "T3" && t !== "开源"),
    ]);
    expect(suggestions.some((t) => t.toLowerCase().startsWith("cn:"))).toBe(false);
  });

  it("toggles excluded tags case-insensitively and keeps multiple exclusions", () => {
    const first = toggleTagInList([], " 开源 ");
    expect(first).toEqual(["开源"]);
    const second = toggleTagInList(first, "T3");
    expect(second).toEqual(["开源", "T3"]);
    expect(isTagInList(second, "t3")).toBe(true);
    expect(toggleTagInList(second, "t3")).toEqual(["开源"]);
  });

  it("matches a thread against any excluded effective tag, including inferred WORK", () => {
    setServerAutoTagTitleRules(NEUTRAL_SERVER_RULES);

    const workThread = { title: "1204_ACME-564 停用菜单", tags: ["紧急"] };
    expect(threadHasAnyEffectiveTag(workThread, [])).toBe(false);
    expect(threadHasAnyEffectiveTag(workThread, ["work"])).toBe(true);
    expect(threadHasAnyEffectiveTag(workThread, ["开源", "紧急"])).toBe(true);
    expect(threadHasAnyEffectiveTag(workThread, ["开源"])).toBe(false);
    expect(threadHasAnyEffectiveTag({ title: "随便", tags: [] }, ["work"], "demo-work")).toBe(true);
  });

  it("pins selected and excluded tags missing from counts at zero without duplicating counted tags", () => {
    const counts = [{ tag: "T3", activeCount: 2, totalCount: 3 }];
    expect(withPinnedSidebarTags(counts, [])).toBe(counts);
    expect(withPinnedSidebarTags(counts, ["t3", "开源", "开源"])).toEqual([
      { tag: "开源", activeCount: 0, totalCount: 0 },
      { tag: "T3", activeCount: 2, totalCount: 3 },
    ]);
  });

  it("treats server cn:auto:* markers as auto tags and resolves suppressed server auto tag labels", () => {
    setServerAutoTagTitleRules(NEUTRAL_SERVER_RULES);
    expect(AUTO_TAG_MARKER_PREFIX).toBe("cn:auto:");
    expect(makeAutoMarkerInternalTag("WORK")).toBe("cn:auto:work");

    const serverTagged = {
      title: "0408_工作排查",
      tags: ["WORK", "cn:auto:work"],
    };
    expect(findStoredAutoTagMarker(serverTagged, "WORK")).toBe("cn:auto:work");
    expect(getEffectiveThreadTags(serverTagged, "jieyuexing-universe")).toEqual([
      { tag: "WORK", source: "auto" },
    ]);

    const suppressedServerTag = {
      title: "0408_工作排查",
      tags: ["cn:untag:work"],
    };
    expect(getEffectiveThreadTags(suppressedServerTag, "jieyuexing-universe")).toEqual([]);
    expect(getSuppressedAutoTagLabels(suppressedServerTag, "jieyuexing-universe")).toEqual([
      "WORK",
    ]);
  });
});
