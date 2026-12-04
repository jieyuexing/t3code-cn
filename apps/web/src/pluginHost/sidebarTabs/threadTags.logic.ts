/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import {
  effectiveSnoozed,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";
import { isListedThreadLineage, type OrchestrationV2AppThreadLineage } from "@t3tools/contracts";

export const DEFAULT_SUGGESTED_TAGS = ["ETECH", "开源", "个人", "紧急"] as const;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const MAX_THREAD_TAG_LENGTH = 64;

export interface ThreadTagSource {
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly source?: { readonly tags?: ReadonlyArray<string> | undefined } | undefined;
}

export interface SidebarTagThreadLike extends ThreadTagSource, Omit<ThreadSnoozeShell, "source"> {
  readonly source?:
    | (NonNullable<ThreadSnoozeShell["source"]> & {
        readonly tags?: ReadonlyArray<string> | undefined;
      })
    | { readonly tags?: ReadonlyArray<string> | undefined }
    | undefined;
  readonly archivedAt: string | null;
  readonly deletedAt?: string | null | undefined;
  readonly settledOverride?: string | null | undefined;
  readonly lineage?: OrchestrationV2AppThreadLineage | undefined;
}

export interface SidebarTagSuggestionThreadLike extends ThreadTagSource {
  readonly archivedAt?: string | null | undefined;
  readonly deletedAt?: string | null | undefined;
  readonly lineage?: OrchestrationV2AppThreadLineage | undefined;
}

export interface SidebarTagCount {
  readonly tag: string;
  readonly activeCount: number;
  readonly totalCount: number;
}

export type NormalizeUserTagResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: string };

export function isInternalThreadTag(tag: string): boolean {
  return tag.startsWith("cn:");
}

export function isEtechTag(tag: string): boolean {
  return tag.trim().toLowerCase() === "etech";
}

function readRawThreadTags(thread: ThreadTagSource): ReadonlyArray<string> {
  return thread.tags ?? thread.source?.tags ?? [];
}

/** Reads visible user tags from a thread, trimming blanks, excluding `cn:*`, and deduplicating case-insensitively. */
export function getUserThreadTags(thread: ThreadTagSource): ReadonlyArray<string> {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of readRawThreadTags(thread)) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || isInternalThreadTag(trimmed)) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

export function threadHasUserTag(thread: ThreadTagSource, tag: string): boolean {
  const needle = tag.trim().toLowerCase();
  if (needle.length === 0) return false;
  return getUserThreadTags(thread).some((candidate) => candidate.toLowerCase() === needle);
}

export function normalizeUserTagInput(raw: string): NormalizeUserTagResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "标签不能为空" };
  }
  if (CONTROL_CHAR_PATTERN.test(trimmed)) {
    return { ok: false, error: "标签只能是单行文本，不能包含控制字符" };
  }
  if (trimmed.length > MAX_THREAD_TAG_LENGTH) {
    return { ok: false, error: "标签长度不能超过 64 个字符" };
  }
  if (trimmed.toLowerCase().startsWith("cn:")) {
    return { ok: false, error: "不能使用系统保留前缀 cn:" };
  }
  return { ok: true, value: trimmed };
}

/** Finds the exact stored tag string on the thread for case-insensitive removal. */
export function findStoredMatchingTag(thread: ThreadTagSource, tag: string): string | null {
  const rawTags = readRawThreadTags(thread);
  const trimmedTarget = tag.trim();
  if (trimmedTarget.length === 0) return null;
  for (const candidate of rawTags) {
    const trimmedCandidate = candidate.trim();
    if (trimmedCandidate.length === 0 || isInternalThreadTag(trimmedCandidate)) continue;
    if (candidate === tag || trimmedCandidate === trimmedTarget) {
      return candidate;
    }
  }
  const needle = trimmedTarget.toLowerCase();
  for (const candidate of rawTags) {
    const trimmedCandidate = candidate.trim();
    if (trimmedCandidate.length === 0 || isInternalThreadTag(trimmedCandidate)) continue;
    if (trimmedCandidate.toLowerCase() === needle) {
      return candidate;
    }
  }
  return null;
}

function isVisibleListedThread(thread: {
  readonly archivedAt?: string | null | undefined;
  readonly deletedAt?: string | null | undefined;
  readonly lineage?: OrchestrationV2AppThreadLineage | undefined;
}): boolean {
  if (thread.archivedAt != null || thread.deletedAt != null) return false;
  if (thread.lineage !== undefined && !isListedThreadLineage(thread.lineage)) return false;
  return true;
}

/** Aggregates non-ETECH user tag counts across unarchived, non-deleted, top-level threads. */
export function collectSidebarTagCounts(
  threads: ReadonlyArray<SidebarTagThreadLike>,
  now: string = new Date().toISOString(),
): ReadonlyArray<SidebarTagCount> {
  const byKey = new Map<string, { tag: string; activeCount: number; totalCount: number }>();

  for (const thread of threads) {
    if (!isVisibleListedThread(thread)) continue;
    const isActive =
      thread.settledOverride !== "settled" &&
      !effectiveSnoozed(thread as ThreadSnoozeShell, { now });

    for (const tag of getUserThreadTags(thread)) {
      if (isEtechTag(tag)) continue;
      const key = tag.toLowerCase();
      const existing = byKey.get(key);
      if (existing) {
        existing.totalCount += 1;
        if (isActive) existing.activeCount += 1;
      } else {
        byKey.set(key, {
          tag,
          activeCount: isActive ? 1 : 0,
          totalCount: 1,
        });
      }
    }
  }

  return [...byKey.values()].toSorted(
    (left, right) =>
      right.activeCount - left.activeCount ||
      right.totalCount - left.totalCount ||
      left.tag.localeCompare(right.tag, "zh-CN"),
  );
}

/** Collects deduplicated suggestions from visible threads, current tags, and default presets. */
export function collectTagSuggestions(
  threads: ReadonlyArray<SidebarTagSuggestionThreadLike>,
  currentTags: ReadonlyArray<string> = [],
): ReadonlyArray<string> {
  const seen = new Set<string>();
  const suggestions: string[] = [];

  const pushTag = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || isInternalThreadTag(trimmed)) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    suggestions.push(trimmed);
  };

  for (const thread of threads) {
    if (!isVisibleListedThread(thread)) continue;
    for (const tag of getUserThreadTags(thread)) {
      pushTag(tag);
    }
  }
  for (const tag of currentTags) {
    pushTag(tag);
  }
  for (const tag of DEFAULT_SUGGESTED_TAGS) {
    pushTag(tag);
  }

  return suggestions;
}
