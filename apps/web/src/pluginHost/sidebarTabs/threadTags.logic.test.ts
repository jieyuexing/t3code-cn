import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_SUGGESTED_TAGS,
  collectSidebarTagCounts,
  collectTagSuggestions,
  findStoredMatchingTag,
  getUserThreadTags,
  isEtechTag,
  isInternalThreadTag,
  normalizeUserTagInput,
  threadHasUserTag,
  type SidebarTagThreadLike,
} from "./threadTags.logic";

const NOW = "2026-12-04T10:00:00.000Z";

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

describe("threadTags.logic", () => {
  it("detects internal cn: tags and case-insensitive ETECH tags", () => {
    expect(isInternalThreadTag("cn:favorite")).toBe(true);
    expect(isInternalThreadTag("cn:custom")).toBe(true);
    expect(isInternalThreadTag("ETECH")).toBe(false);

    expect(isEtechTag("ETECH")).toBe(true);
    expect(isEtechTag("etech")).toBe(true);
    expect(isEtechTag(" ETech ")).toBe(true);
    expect(isEtechTag("开源")).toBe(false);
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

  it("collects sidebar tag counts excluding ETECH, internal tags, archived, deleted and subagent threads", () => {
    const rootId = ThreadId.make("root");
    const subId = ThreadId.make("sub");

    const threads: SidebarTagThreadLike[] = [
      makeTagThread({ tags: ["cn:favorite", "ETECH", "开源", "紧急"] }),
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

    expect(collectSidebarTagCounts(threads, NOW)).toEqual([
      { tag: "开源", activeCount: 2, totalCount: 3 },
      { tag: "个人", activeCount: 1, totalCount: 3 },
      { tag: "分支标签", activeCount: 1, totalCount: 1 },
      { tag: "紧急", activeCount: 1, totalCount: 1 },
    ]);
  });

  it("collects tag suggestions from visible threads, current tags, and default presets without duplicates", () => {
    const suggestions = collectTagSuggestions(
      [
        { tags: ["cn:favorite", "自定义", "开源"], archivedAt: null },
        { tags: ["已归档"], archivedAt: "2026-12-01T00:00:00.000Z" },
      ],
      ["当前标签", "etech"],
    );

    expect(suggestions).toEqual([
      "自定义",
      "开源",
      "当前标签",
      "etech",
      ...DEFAULT_SUGGESTED_TAGS.filter((t) => t !== "开源" && t !== "ETECH"),
    ]);
    expect(suggestions.some((t) => t.toLowerCase().startsWith("cn:"))).toBe(false);
  });
});
