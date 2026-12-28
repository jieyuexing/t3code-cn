import { afterEach, describe, expect, it } from "vite-plus/test";

import { majorTagTone } from "./majorTagTone.cn";
import {
  AUTO_TAG_MARKER_PREFIX,
  AUTO_UNTAG_PREFIX,
  DEFAULT_SUGGESTED_TAGS,
  collectTagSuggestions,
  findStoredAutoTagMarker,
  findStoredMatchingTag,
  findStoredSuppressionTag,
  getEffectiveThreadTags,
  getSuppressedAutoTagKeys,
  getSuppressedAutoTagLabels,
  getUserThreadTags,
  inferAutoThreadTags,
  isInternalThreadTag,
  isSameThreadTag,
  majorTagRank,
  makeAutoMarkerInternalTag,
  makeAutoUntagInternalTag,
  normalizeUserTagInput,
  planThreadTagEdit,
  resolveMajorTags,
  setServerAutoTagTitleRules,
  threadHasUserTag,
  type ServerAutoTagTitleRule,
} from "./threadTags.logic";

const tagNames = (...args: Parameters<typeof getEffectiveThreadTags>) =>
  getEffectiveThreadTags(...args).map(({ tag }) => tag);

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

afterEach(() => {
  setServerAutoTagTitleRules([]);
});

describe("threadTags.logic", () => {
  it("detects internal cn: tags and untag prefixes", () => {
    expect(isInternalThreadTag("cn:favorite")).toBe(true);
    expect(isInternalThreadTag("cn:untag:work")).toBe(true);
    expect(isInternalThreadTag("cn:custom")).toBe(true);
    expect(isInternalThreadTag("WORK")).toBe(false);

    expect(AUTO_UNTAG_PREFIX).toBe("cn:untag:");
    expect(makeAutoUntagInternalTag("  WORK  ")).toBe("cn:untag:work");

    expect(isSameThreadTag("WORK", " work ")).toBe(true);
  });

  it("treats every server rule tag as a major tag", () => {
    expect(resolveMajorTags([])).toEqual([]);
    expect(resolveMajorTags([...TWO_MAJOR_RULES, { tag: "cn:x" }, { tag: " home " }])).toEqual([
      "WORK",
      "HOME",
    ]);

    const majorTags = resolveMajorTags(TWO_MAJOR_RULES);
    expect(majorTagRank("work", majorTags)).toBe(0);
    expect(majorTagRank("HOME", majorTags)).toBe(1);
    expect(majorTagRank("开源", majorTags)).toBe(-1);
    expect(majorTagTone(0)?.badge).toContain("primary");
    expect(majorTagTone(1)?.badge).not.toContain("primary");
    expect(majorTagTone(-1)).toBeNull();
  });

  it("sorts major tags before ordinary tags in a thread's own tags", () => {
    expect(
      tagNames({ title: "ACME-1 业务", tags: ["开源", "HOME"] }, null, TWO_MAJOR_RULES),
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
    const legacy = { tags: [" ETECH ", "CN:AUTO:ETECH", "cn:company", "紧急"] };
    const manual = { title: "仓库标题", tags: ["紧急", "ETECH", "cn:company"] };
    expect.soft(tagNames({ title: "旧标题" }, null, rules)).toEqual([]);
    expect.soft(tagNames({ title: "普通会话" }, "旧项目", rules)).toEqual([]);
    expect.soft(tagNames(legacy, null, rules)).toEqual(["紧急"]);
    expect.soft(getEffectiveThreadTags(manual, null, rules)).toEqual([
      { tag: "ETECH", source: "manual" },
      { tag: "总仓", source: "auto" },
      { tag: "紧急", source: "manual" },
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
      return tagNames({ tags: [...tags] });
    };
    expect(tagNames({ tags: [...tags] })).toEqual(["紧急"]);
    expect(edit(true)).toContain("ETECH");
    expect(edit(false)).toEqual(["紧急"]);
    expect(tags.has("cn:company")).toBe(true);
    expect(edit(true)).toContain("ETECH");
    expect(tags.has("cn:auto:etech")).toBe(false);
  });

  it("规则自动打上的 ETECH 正常显示，移除时写撤标记录，手动添加则升为手动", () => {
    const auto = ["ETECH", "cn:auto-visible:etech", "cn:company", "紧急"];
    expect(getEffectiveThreadTags({ tags: auto })).toContainEqual({ tag: "ETECH", source: "auto" });
    expect(tagNames({ tags: auto })).toEqual(["ETECH", "紧急"]);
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
    expect(tagNames(threadWithOverrides, "jieyuexing-universe")).toEqual(["t3", "定时", "紧急"]);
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
