import { describe, expect, it } from "vite-plus/test";

import { mobileMajorTagTone } from "./majorTagTone.cn";
import {
  collectMobileTagCounts,
  collectMobileTagSuggestions,
  filterMobileThreadsByTags,
  findStoredAutoTagMarker,
  findStoredMatchingTag,
  findStoredSuppressionTag,
  getEffectiveMobileThreadTagNames,
  getSuppressedAutoTagLabels,
  majorTagRank,
  normalizeUserTagInput,
  resolveIsolatedWorkTag,
  resolveMajorTags,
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
    expect(normalizeUserTagInput("  ")).toEqual({ ok: false, error: "标签不能为空" });
    expect(normalizeUserTagInput("cn:auto:work")).toEqual({
      ok: false,
      error: "不能使用系统保留前缀 cn:",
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
