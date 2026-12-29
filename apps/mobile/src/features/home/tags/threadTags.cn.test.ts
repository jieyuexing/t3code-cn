import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { ownerPresets } from "../../../lib/ownerPresets.cn";
import { ownerPresets as publicPresets } from "../../../lib/ownerPresets.public.cn";
import { mobileMajorTagTone } from "./majorTagTone.cn";
import {
  collectMobileTagCounts,
  collectMobileTagSuggestions,
  filterMobileThreadsByTags,
  findStoredAutoTagMarker,
  findStoredMatchingTag,
  findStoredSuppressionTag,
  getEffectiveMobileThreadTagNames,
  getEffectiveMobileThreadTags,
  getSuppressedAutoTagLabels,
  majorTagRank,
  normalizeUserTagInput,
  planThreadTagEdit,
  resolveIsolatedWorkTag,
  resolveMajorTags,
  isMissingRulesRoute,
  resolveTagEditRules,
  toggleTagInList,
  withPinnedMobileTags,
  type MobileTagThreadLike,
  type ServerAutoTagTitleRule,
} from "./threadTags.cn";

const NOW = "2026-12-10T10:00:00.000Z";

const SERVER_RULES: ReadonlyArray<ServerAutoTagTitleRule> = [
  {
    tag: "WORK",
    titlePatterns: ["(?<![a-z0-9])ACME-\\d+(?![a-z0-9])"],
    projectNamePatterns: ["^demo-work$"],
  },
];

const makeThread = (
  title: string,
  over: {
    readonly tags?: ReadonlyArray<string>;
    readonly settledOverride?: string | null;
    readonly archivedAt?: string | null;
  } = {},
): MobileTagThreadLike => ({
  title,
  source: { tags: over.tags ?? [] },
  archivedAt: over.archivedAt ?? null,
  deletedAt: null,
  settledOverride: over.settledOverride ?? null,
  snoozedAt: null,
  snoozedUntil: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
});

describe("mobile threadTags.cn", () => {
  it("resolves server auto tags, built-in tags, manual tags, and cn:untag suppressions", () => {
    const work = makeThread("ACME-42 迁移排查", { tags: ["cn:auto:work", "紧急"] });
    const suppressed = makeThread("ACME-99 误判", { tags: ["cn:untag:work"] });
    const t3 = makeThread("t3code-cn 手机端标签过滤");

    expect(getEffectiveMobileThreadTagNames(work, "jieyuexing-universe", SERVER_RULES)).toEqual([
      "WORK",
      "紧急",
    ]);
    expect(
      getEffectiveMobileThreadTagNames(suppressed, "jieyuexing-universe", SERVER_RULES),
    ).toEqual([]);
    expect(getEffectiveMobileThreadTagNames(t3, "jieyuexing-universe", SERVER_RULES)).toEqual([
      "T3",
    ]);
  });

  it("pins isolated-work tag first even when another tag has higher count", () => {
    const threads = [
      makeThread("ACME-1 业务", {}),
      makeThread("t3code 任务 1", {}),
      makeThread("t3code 任务 2", {}),
      makeThread("t3code 任务 3", {}),
    ];
    const counts = collectMobileTagCounts(threads, () => null, NOW, SERVER_RULES);
    expect(counts.map((c) => `${c.tag}:${c.activeCount}`)).toEqual(["WORK:1", "T3:3"]);
  });

  it("旧规则和自动 ETECH 不参与筛选，手动标签仍可筛选", () => {
    const rules = [
      { tag: " ETECH ", titlePatterns: ["^旧标题$"], projectNamePatterns: ["^旧项目$"] },
      { tag: "总仓", titlePatterns: ["^仓库标题$"] },
    ];
    const byTitle = makeThread("旧标题");
    const byProject = makeThread("普通会话");
    const legacy = makeThread("仓库标题", { tags: [" ETECH ", "CN:AUTO:ETECH", "cn:company"] });
    const manual = makeThread("手动记录", { tags: ["ETECH", "cn:company"] });
    const threads = [byTitle, byProject, legacy, manual];
    const projectTitleOf = (thread: MobileTagThreadLike) =>
      thread === byProject ? "旧项目" : null;
    expect.soft(getEffectiveMobileThreadTagNames(legacy, null, rules)).toEqual(["总仓"]);
    expect
      .soft(filterMobileThreadsByTags(threads, projectTitleOf, "ETECH", [], rules))
      .toEqual([manual]);
    expect
      .soft(filterMobileThreadsByTags(threads, projectTitleOf, null, ["ETECH"], rules))
      .toEqual([byTitle, byProject, legacy]);
    expect.soft(collectMobileTagCounts(threads, projectTitleOf, NOW, rules)).toEqual([
      { tag: "ETECH", activeCount: 1, totalCount: 1 },
      { tag: "总仓", activeCount: 1, totalCount: 1 },
    ]);
    expect
      .soft(resolveMajorTags([{ tag: "cn:company" }, { tag: "ETECH" }, ...rules.slice(1)]))
      .toEqual(["ETECH", "总仓"]);
    const suppressed = makeThread("普通会话", {
      tags: ["cn:untag:etech", "cn:untag:cn:company", "cn:untag:总仓"],
    });
    expect.soft(getSuppressedAutoTagLabels(suppressed, null, rules)).toEqual(["总仓"]);
    expect.soft(collectMobileTagSuggestions(threads, [], projectTitleOf, rules)).toContain("ETECH");
    for (const input of ["ETECH", "etech", " #eTeCh "]) {
      expect.soft(normalizeUserTagInput(input)).toEqual({ ok: true, value: "ETECH" });
    }
  });

  it("手动添加 ETECH 保留保护，失败重试只写未完成的旧标记", () => {
    const legacy = ["eTech", "CN:AUTO:ETECH", "CN:UNTAG:ETECH", "紧急"];
    const change = (tags: ReadonlyArray<string>, tagged: boolean) =>
      planThreadTagEdit(makeThread("普通会话", { tags }), "ETECH", tagged, null);
    const planned = change(legacy, true);
    expect(planned).toEqual([
      { tag: "cn:company", tagged: true },
      { tag: "CN:UNTAG:ETECH", tagged: false },
      { tag: "ETECH", tagged: true },
      { tag: "eTech", tagged: false },
      { tag: "CN:AUTO:ETECH", tagged: false },
    ]);
    const afterPartial = ["CN:COMPANY", "ETECH", "CN:AUTO:ETECH", "紧急"];
    expect(
      getEffectiveMobileThreadTagNames(makeThread("普通会话", { tags: afterPartial }), null),
    ).toEqual(["紧急"]);
    expect(change(afterPartial, true)).toEqual([{ tag: "CN:AUTO:ETECH", tagged: false }]);
    expect(change(["CN:COMPANY", "ETECH", "紧急"], false)).toEqual([
      { tag: "cn:untag:etech", tagged: true },
      { tag: "ETECH", tagged: false },
    ]);
    expect(change(["CN:COMPANY", "紧急"], true)).toEqual([{ tag: "ETECH", tagged: true }]);
  });

  it("规则自动打上的 ETECH 正常显示，移除时写撤标记录，手动添加则升为手动", () => {
    const auto = ["ETECH", "cn:auto-visible:etech", "cn:company", "紧急"];
    expect(
      getEffectiveMobileThreadTags(makeThread("普通会话", { tags: auto }), null),
    ).toContainEqual({ tag: "ETECH", source: "auto" });
    const change = (tags: ReadonlyArray<string>, tagged: boolean) =>
      planThreadTagEdit(makeThread("普通会话", { tags }), "ETECH", tagged, null);
    expect(getEffectiveMobileThreadTagNames(makeThread("普通会话", { tags: auto }), null)).toEqual([
      "ETECH",
      "紧急",
    ]);
    expect(change(auto, false)).toEqual([
      { tag: "cn:untag:etech", tagged: true },
      { tag: "ETECH", tagged: false },
      { tag: "cn:auto-visible:etech", tagged: false },
    ]);
    expect(change(auto, true)).toEqual([{ tag: "cn:auto-visible:etech", tagged: false }]);
    const removed = ["cn:untag:etech", "cn:company", "紧急"];
    expect(change(removed, false)).toEqual([]);
    expect(change(removed, true)).toEqual([
      { tag: "cn:untag:etech", tagged: false },
      { tag: "ETECH", tagged: true },
    ]);
  });

  it("treats every rule tag as major, sorts them first, and isolates only the first", () => {
    const rules: ReadonlyArray<ServerAutoTagTitleRule> = [
      ...SERVER_RULES,
      { tag: "HOME", titlePatterns: ["^\\d{4}_home"] },
    ];
    expect(resolveMajorTags(rules)).toEqual(["WORK", "HOME"]);
    expect(resolveIsolatedWorkTag(rules)).toBe("WORK");
    expect(majorTagRank("home", ["WORK", "HOME"])).toBe(1);
    expect(majorTagRank("开源", ["WORK", "HOME"])).toBe(-1);
    expect(mobileMajorTagTone(0)?.chip).toContain("primary");
    expect(mobileMajorTagTone(1)?.chip).not.toContain("primary");
    expect(mobileMajorTagTone(-1)).toBeNull();

    const threads = [
      makeThread("1211_home 事", { tags: ["开源"] }),
      makeThread("闲聊 1", { tags: ["开源"] }),
      makeThread("闲聊 2", { tags: ["开源"] }),
      makeThread("ACME-1 业务"),
    ];
    expect(collectMobileTagCounts(threads, () => null, NOW, rules).map((c) => c.tag)).toEqual([
      "WORK",
      "HOME",
      "开源",
    ]);
  });

  it("filters threads by include and exclude tags and keeps pinned zero-count tags reversible", () => {
    const tWork = makeThread("ACME-1 业务");
    const tT3 = makeThread("t3code 修复", { tags: ["开源"] });
    const tBoth = makeThread("ACME-2 t3code 联调", { tags: ["开源"] });
    const all = [tWork, tT3, tBoth];

    expect(filterMobileThreadsByTags(all, () => null, "WORK", [], SERVER_RULES)).toEqual([
      tWork,
      tBoth,
    ]);
    expect(filterMobileThreadsByTags(all, () => null, null, ["WORK"], SERVER_RULES)).toEqual([tT3]);
    expect(filterMobileThreadsByTags(all, () => null, "开源", ["WORK"], SERVER_RULES)).toEqual([
      tT3,
    ]);

    const toggled = toggleTagInList(["WORK"], "work");
    expect(toggled).toEqual([]);

    const pinned = withPinnedMobileTags([{ tag: "T3", activeCount: 1, totalCount: 1 }], ["WORK"]);
    expect(pinned.map((c) => `${c.tag}:${c.activeCount}`)).toEqual(["WORK:0", "T3:1"]);
  });

  it("validates tag input, finds stored markers/suppressions, and builds suggestions", () => {
    expect(normalizeUserTagInput("  ")).toEqual({ ok: false, error: "Tag can’t be empty" });
    expect(normalizeUserTagInput("cn:auto:work")).toEqual({
      ok: false,
      error: "The prefix cn: is reserved",
    });
    expect(normalizeUserTagInput(" 紧急 ")).toEqual({ ok: true, value: "紧急" });

    const thread = makeThread("ACME-7 测试", {
      tags: ["WORK", "cn:auto:work", "cn:untag:t3", "个人"],
    });
    expect(findStoredMatchingTag(thread, "work")).toBe("WORK");
    expect(findStoredAutoTagMarker(thread, "WORK")).toBe("cn:auto:work");
    expect(findStoredSuppressionTag(thread, "T3")).toBe("cn:untag:t3");
    expect(getSuppressedAutoTagLabels(thread, null, SERVER_RULES)).toEqual(["T3"]);

    const suggestions = collectMobileTagSuggestions([thread], ["个人"], () => null, SERVER_RULES);
    expect(suggestions[0]).toBe("WORK");
    expect(suggestions).toContain("个人");
    expect(suggestions).toContain("T3");
  });
});

describe("公开包预设", () => {
  const own = { ...ownerPresets };
  beforeEach(() => void Object.assign(ownerPresets, publicPresets));
  afterEach(() => void Object.assign(ownerPresets, own));

  it("不再按标题猜标签，已存标签、自定义标签和服务端规则照常", () => {
    const stored = makeThread("t3code 开源游戏", { tags: ["cn:auto:t3", "T3", "个人"] });
    expect(getEffectiveMobileThreadTags(stored, null)).toEqual([
      { tag: "T3", source: "auto" },
      { tag: "个人", source: "manual" },
    ]);
    expect(getEffectiveMobileThreadTagNames(makeThread("t3code 开源游戏"), null)).toEqual([]);
    expect(getEffectiveMobileThreadTagNames(makeThread("ACME-1 业务"), null, SERVER_RULES)).toEqual(
      ["WORK"],
    );
    expect(collectMobileTagSuggestions([], [], () => null)).toEqual(["紧急"]);
  });

  it("服务端只下发名称的规则项仍按受保护标签处理", () => {
    const rules: ReadonlyArray<ServerAutoTagTitleRule> = [{ tag: "WORK" }];
    const tagged = makeThread("普通会话", { tags: ["WORK"] });
    expect(planThreadTagEdit(tagged, "WORK", false, null, rules)).toEqual([
      { tag: "cn:company", tagged: true },
      { tag: "cn:untag:work", tagged: true },
      { tag: "WORK", tagged: false },
    ]);
    expect(planThreadTagEdit(tagged, "WORK", false, null)).toEqual([
      { tag: "WORK", tagged: false },
    ]);
    expect(normalizeUserTagInput(" #work ", rules)).toEqual({ ok: true, value: "WORK" });
    const legacy = makeThread("普通会话", { tags: ["WORK", "cn:auto:work"] });
    expect(getEffectiveMobileThreadTagNames(legacy, null, rules)).toEqual([]);
  });

  it("拿不到规则时按会话自带的同名自动标记撤标和转手动", async () => {
    const thread = makeThread("普通会话", {
      tags: ["WORK", "cn:auto-visible:work", "cn:company", "WORKS"],
    });
    const failed = async () => null;
    expect(getEffectiveMobileThreadTags(thread, null)).toEqual([
      { tag: "WORK", source: "auto" },
      { tag: "WORKS", source: "manual" },
    ]);

    for (const fetchRules of [failed, async () => []]) {
      const rules = await resolveTagEditRules(thread, false, [], fetchRules);
      expect(planThreadTagEdit(thread, "WORK", false, null, rules!)).toEqual([
        { tag: "cn:untag:work", tagged: true },
        { tag: "WORK", tagged: false },
        { tag: "cn:auto-visible:work", tagged: false },
      ]);
    }
    expect(planThreadTagEdit(thread, "work", true, null)).toEqual([
      { tag: "cn:auto-visible:work", tagged: false },
    ]);
    expect(planThreadTagEdit(thread, "WORKS", false, null)).toEqual([
      { tag: "WORKS", tagged: false },
    ]);

    const unmarked = makeThread("普通会话", { tags: ["WORK", "cn:auto-visible:work"] });
    expect(planThreadTagEdit(unmarked, "WORK", false, null)[0]).toEqual({
      tag: "cn:company",
      tagged: true,
    });

    const removed = makeThread("普通会话", { tags: ["cn:company", "cn:untag:work"] });
    expect(planThreadTagEdit(removed, "WORK", true, null)).toEqual([
      { tag: "cn:untag:work", tagged: false },
      { tag: "WORK", tagged: true },
    ]);

    Object.assign(ownerPresets, own);
    expect(planThreadTagEdit(thread, "WORK", false, null)).toEqual([
      { tag: "WORK", tagged: false },
    ]);
  });

  it("改标签只认目标电脑的规则，读不到时只挡可能丢保护的摘标", async () => {
    const shown: ReadonlyArray<ServerAutoTagTitleRule> = [{ tag: "OTHER" }];
    const target: ReadonlyArray<ServerAutoTagTitleRule> = [{ tag: "WORK" }];
    const unmarked = makeThread("普通会话", { tags: ["WORK", "cn:auto:work"] });
    const marked = makeThread("普通会话", { tags: ["WORK", "cn:company"] });
    const failed = async () => null;

    expect(await resolveTagEditRules(unmarked, false, shown, async () => target)).toBe(target);
    expect(await resolveTagEditRules(unmarked, false, shown, async () => [])).toEqual([]);
    expect(await resolveTagEditRules(unmarked, false, shown, failed)).toBeNull();
    expect(await resolveTagEditRules(unmarked, true, shown, failed)).toEqual([]);
    expect(await resolveTagEditRules(marked, false, shown, failed)).toEqual([]);

    Object.assign(ownerPresets, own);
    expect(await resolveTagEditRules(unmarked, false, shown, failed)).toBe(shown);
  });

  it("没有规则接口的服务端按空规则处理，其他失败仍算未知", () => {
    const reply = (status: number, type: string) =>
      new Response("", { status, headers: { "content-type": type } });
    expect(isMissingRulesRoute(reply(404, "text/plain"))).toBe(true);
    expect(isMissingRulesRoute(reply(200, "text/html; charset=utf-8"))).toBe(true);
    expect(isMissingRulesRoute(reply(200, "application/json"))).toBe(false);
    expect(isMissingRulesRoute(reply(502, "text/html"))).toBe(false);
    expect(isMissingRulesRoute(reply(401, "application/json"))).toBe(false);
  });
});
