import { msg } from "gt-react-native";
import {
  effectiveSnoozed,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  isListedThreadLineage,
  type OrchestrationV2AppThreadLineage,
} from "@t3tools/contracts/orchestrationV2";

import { ownerPresets } from "../../../lib/ownerPresets.cn";

export const AUTO_TAG_MARKER_PREFIX = "cn:auto:";
export const AUTO_UNTAG_PREFIX = "cn:untag:";

const COMPANY_MARKER_TAG = "cn:company";
const AUTO_VISIBLE_PREFIX = "cn:auto-visible:";
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const MAX_THREAD_TAG_LENGTH = 64;

export interface ServerAutoTagTitleRule {
  readonly tag: string;
  readonly titlePatterns?: ReadonlyArray<string> | undefined;
  readonly projectNamePatterns?: ReadonlyArray<string> | undefined;
}

export interface MobileTagPullRequestLike {
  readonly repository?: string | null | undefined;
}

export interface MobileTagThreadSource {
  readonly title?: string | null | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly pullRequests?: ReadonlyArray<MobileTagPullRequestLike> | undefined;
  readonly source?:
    | {
        readonly tags?: ReadonlyArray<string> | undefined;
        readonly pullRequests?: ReadonlyArray<MobileTagPullRequestLike> | undefined;
      }
    | undefined;
}

export interface MobileTagThreadLike
  extends MobileTagThreadSource, Omit<ThreadSnoozeShell, "source"> {
  readonly source?:
    | (NonNullable<ThreadSnoozeShell["source"]> & {
        readonly tags?: ReadonlyArray<string> | undefined;
        readonly pullRequests?: ReadonlyArray<MobileTagPullRequestLike> | undefined;
      })
    | MobileTagThreadSource["source"]
    | undefined;
  readonly archivedAt: string | null;
  readonly deletedAt?: string | null | undefined;
  readonly settledOverride?: string | null | undefined;
  readonly lineage?: OrchestrationV2AppThreadLineage | undefined;
}

export interface ResolvedMobileThreadTag {
  readonly tag: string;
  readonly source: "auto" | "manual";
}

export interface MobileTagCount {
  readonly tag: string;
  readonly activeCount: number;
  readonly totalCount: number;
}

export type NormalizeUserTagResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: string };

interface CompiledServerRule {
  readonly tag: string;
  readonly titleRegexes: ReadonlyArray<RegExp>;
  readonly projectNameRegexes: ReadonlyArray<RegExp>;
}

const compiledRuleCache = new WeakMap<
  ReadonlyArray<ServerAutoTagTitleRule>,
  ReadonlyArray<CompiledServerRule>
>();

const isInternalTag = (tag: string): boolean => tag.trim().toLowerCase().startsWith("cn:");

export const isSameTag = (left: string, right: string): boolean =>
  left.trim().toLowerCase() === right.trim().toLowerCase();

export const isTagInList = (tags: ReadonlyArray<string>, tag: string): boolean =>
  tags.some((candidate) => isSameTag(candidate, tag));

export const toggleTagInList = (tags: ReadonlyArray<string>, tag: string): ReadonlyArray<string> =>
  isTagInList(tags, tag)
    ? tags.filter((candidate) => !isSameTag(candidate, tag))
    : [...tags, tag.trim()];

export const makeAutoMarkerInternalTag = (tag: string): string =>
  `${AUTO_TAG_MARKER_PREFIX}${tag.trim().toLowerCase()}`;

export const makeAutoUntagInternalTag = (tag: string): string =>
  `${AUTO_UNTAG_PREFIX}${tag.trim().toLowerCase()}`;

/** 公开包不内置受保护标签的名字，认服务端下发的无匹配规则项（公司规则只下发名称）。 */
export function protectedTagOf(serverRules: ReadonlyArray<ServerAutoTagTitleRule>): string | null {
  if (ownerPresets.protectedTag !== null) return ownerPresets.protectedTag;
  const named = serverRules.find(
    (rule) => !rule.titlePatterns?.length && !rule.projectNamePatterns?.length,
  );
  const tag = named?.tag.trim() ?? "";
  return tag.length > 0 && !isInternalTag(tag) ? tag : null;
}

const isProtected = (tag: string, protectedTag: string | null): boolean =>
  protectedTag !== null && isSameTag(tag, protectedTag);

function compilePattern(source: string): RegExp | null {
  if (source.length === 0) return null;
  try {
    return new RegExp(source, "i");
  } catch {
    return null;
  }
}

function compileServerRules(
  rules: ReadonlyArray<ServerAutoTagTitleRule>,
): ReadonlyArray<CompiledServerRule> {
  const cached = compiledRuleCache.get(rules);
  if (cached !== undefined) return cached;
  const compiled: CompiledServerRule[] = [];
  const protectedTag = protectedTagOf(rules);
  for (const rule of rules) {
    const tag = rule.tag.trim();
    if (tag.length === 0 || isInternalTag(tag) || isProtected(tag, protectedTag)) continue;
    const titleRegexes = (rule.titlePatterns ?? [])
      .map(compilePattern)
      .filter((re): re is RegExp => re !== null);
    const projectNameRegexes = (rule.projectNamePatterns ?? [])
      .map(compilePattern)
      .filter((re): re is RegExp => re !== null);
    if (titleRegexes.length > 0 || projectNameRegexes.length > 0) {
      compiled.push({ tag, titleRegexes, projectNameRegexes });
    }
  }
  compiledRuleCache.set(rules, compiled);
  return compiled;
}

/** 大类沿用服务端顺序，手动打的受保护标签保留原来的位置和配色。 */
export function resolveMajorTags(
  serverRules: ReadonlyArray<ServerAutoTagTitleRule>,
): ReadonlyArray<string> {
  const tags: string[] = [];
  for (const rule of serverRules) {
    const tag = rule.tag.trim();
    if (tag.length === 0 || isInternalTag(tag)) continue;
    if (!tags.some((candidate) => isSameTag(candidate, tag))) tags.push(tag);
  }
  return tags;
}

/** Position of `tag` among the major tags, or -1 for an ordinary tag. */
export function majorTagRank(tag: string, majorTags: ReadonlyArray<string>): number {
  return majorTags.findIndex((candidate) => isSameTag(candidate, tag));
}

/** Only the first major tag isolates work; later ones are styled and sorted but never isolate. */
export function resolveIsolatedWorkTag(
  serverRules: ReadonlyArray<ServerAutoTagTitleRule>,
): string | null {
  return resolveMajorTags(serverRules)[0] ?? null;
}

function readRawTags(thread: MobileTagThreadSource): ReadonlyArray<string> {
  return thread.tags ?? thread.source?.tags ?? [];
}

function readPullRequestRepos(thread: MobileTagThreadSource): ReadonlyArray<string> {
  const prs = thread.pullRequests ?? thread.source?.pullRequests ?? [];
  const repos: string[] = [];
  for (const pr of prs) {
    if (typeof pr.repository === "string" && pr.repository.trim().length > 0) {
      repos.push(pr.repository);
    }
  }
  return repos;
}

function getSuppressedAutoTagKeys(thread: MobileTagThreadSource): ReadonlySet<string> {
  const suppressed = new Set<string>();
  for (const raw of readRawTags(thread)) {
    const lower = raw.trim().toLowerCase();
    if (!lower.startsWith(AUTO_UNTAG_PREFIX)) continue;
    const key = lower.slice(AUTO_UNTAG_PREFIX.length).trim();
    if (key.length > 0) suppressed.add(key);
  }
  return suppressed;
}

function getAutoMarkerKeys(
  thread: MobileTagThreadSource,
  protectedTag: string | null,
): ReadonlySet<string> {
  const markers = new Set<string>();
  const protectedKey = protectedTag?.toLowerCase() ?? null;
  for (const raw of readRawTags(thread)) {
    const lower = raw.trim().toLowerCase();
    if (lower.startsWith(AUTO_VISIBLE_PREFIX)) {
      const key = lower.slice(AUTO_VISIBLE_PREFIX.length);
      if (key === protectedKey || hasAutoVisibleMarker(thread, key)) markers.add(key);
    }
    if (!lower.startsWith(AUTO_TAG_MARKER_PREFIX)) continue;
    const key = lower.slice(AUTO_TAG_MARKER_PREFIX.length).trim();
    if (key.length > 0) markers.add(key);
  }
  return markers;
}

function getUserThreadTags(
  thread: MobileTagThreadSource,
  protectedTag: string | null,
): ReadonlyArray<string> {
  const rawTags = readRawTags(thread);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of rawTags) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || isInternalTag(trimmed)) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    const legacyMarker = makeAutoMarkerInternalTag(key);
    if (isProtected(key, protectedTag) && rawTags.some((tag) => isSameTag(tag, legacyMarker))) {
      continue;
    }
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

export function findStoredMatchingTag(thread: MobileTagThreadSource, tag: string): string | null {
  const rawTags = readRawTags(thread);
  const trimmedTarget = tag.trim();
  if (trimmedTarget.length === 0) return null;
  for (const candidate of rawTags) {
    const trimmedCandidate = candidate.trim();
    if (trimmedCandidate.length === 0 || isInternalTag(trimmedCandidate)) continue;
    if (candidate === tag || trimmedCandidate === trimmedTarget) return candidate;
  }
  const needle = trimmedTarget.toLowerCase();
  for (const candidate of rawTags) {
    const trimmedCandidate = candidate.trim();
    if (trimmedCandidate.length === 0 || isInternalTag(trimmedCandidate)) continue;
    if (trimmedCandidate.toLowerCase() === needle) return candidate;
  }
  return null;
}

export function findStoredAutoTagMarker(thread: MobileTagThreadSource, tag: string): string | null {
  const trimmedTarget = tag.trim();
  if (trimmedTarget.length === 0) return null;
  const targetInternal = makeAutoMarkerInternalTag(trimmedTarget);
  for (const candidate of readRawTags(thread)) {
    if (candidate.trim().toLowerCase() === targetInternal) return candidate;
  }
  return null;
}

/** 服务端只给受保护标签写 cn:auto-visible:，公开包拿不到规则时这条标记就是依据。 */
export function hasAutoVisibleMarker(thread: MobileTagThreadSource, tag: string): boolean {
  return (
    ownerPresets.protectedTag === null &&
    isTagInList(readRawTags(thread), `${AUTO_VISIBLE_PREFIX}${tag.trim()}`)
  );
}

export function findStoredSuppressionTag(
  thread: MobileTagThreadSource,
  tag: string,
): string | null {
  const trimmedTarget = tag.trim();
  if (trimmedTarget.length === 0) return null;
  const targetInternal = makeAutoUntagInternalTag(trimmedTarget);
  for (const candidate of readRawTags(thread)) {
    if (candidate.trim().toLowerCase() === targetInternal) return candidate;
  }
  return null;
}

function normalizeTagName(tag: string, protectedTag: string | null): string {
  return protectedTag !== null && isSameTag(tag.replace(/^#/, ""), protectedTag)
    ? protectedTag
    : tag;
}

export interface ThreadTagChange {
  readonly tag: string;
  readonly tagged: boolean;
}

export function planThreadTagEdit(
  thread: MobileTagThreadSource,
  tag: string,
  tagged: boolean,
  inferredTag: string | null,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = [],
): ReadonlyArray<ThreadTagChange> {
  const ruledTag = protectedTagOf(serverRules);
  const protectedTag =
    ruledTag !== null && isSameTag(tag, ruledTag)
      ? ruledTag
      : hasAutoVisibleMarker(thread, tag)
        ? (findStoredMatchingTag(thread, tag) ?? tag.trim())
        : null;
  if (protectedTag !== null) {
    const rawTags = [...new Set(readRawTags(thread))];
    const storedTags = rawTags.filter((item) => isSameTag(item, protectedTag));
    const suppression = makeAutoUntagInternalTag(protectedTag);
    const legacyMarker = makeAutoMarkerInternalTag(protectedTag);
    const visibleMarker = `${AUTO_VISIBLE_PREFIX}${protectedTag.toLowerCase()}`;
    const changes: ThreadTagChange[] = [];

    // 清除旧标记或可见标签前，先确保后台公司资料保护仍然有效。
    if ((tagged || storedTags.length > 0) && !isTagInList(rawTags, COMPANY_MARKER_TAG)) {
      changes.push({ tag: COMPANY_MARKER_TAG, tagged: true });
    }
    const suppressions = rawTags.filter((item) => isSameTag(item, suppression));
    if (tagged) {
      for (const item of suppressions) changes.push({ tag: item, tagged: false });
      if (!storedTags.includes(protectedTag)) changes.push({ tag: protectedTag, tagged: true });
    } else if (storedTags.length > 0 && suppressions.length === 0) {
      // 撤标记录让规则不再自动补回；再次手动添加或在消息里写 #标签 时清除。
      changes.push({ tag: suppression, tagged: true });
    }
    // 手动添加会把自动打上的标签升为手动，同时清掉两种自动标记。
    const removals = [
      ...storedTags.filter((item) => !tagged || item !== protectedTag),
      ...rawTags.filter((item) => isSameTag(item, legacyMarker) || isSameTag(item, visibleMarker)),
    ];
    return [...changes, ...removals.map((item) => ({ tag: item, tagged: false }))];
  }

  const suppression = findStoredSuppressionTag(thread, tag);
  const changes: ThreadTagChange[] = [];
  if (tagged) {
    if (suppression !== null) changes.push({ tag: suppression, tagged: false });
    if (inferredTag !== tag) changes.push({ tag, tagged: true });
  } else {
    const storedTag = findStoredMatchingTag(thread, tag);
    const marker = findStoredAutoTagMarker(thread, tag);
    if (storedTag !== null) changes.push({ tag: storedTag, tagged: false });
    if (marker !== null) changes.push({ tag: marker, tagged: false });
    if ((inferredTag !== null || marker !== null) && suppression === null) {
      changes.push({ tag: makeAutoUntagInternalTag(tag), tagged: true });
    }
  }
  return changes;
}

/** 上游版和更早的电脑端没有规则接口（404 或网页兜底页），它们也从没写过后台标记。 */
export function isMissingRulesRoute(response: Response): boolean {
  if (response.status === 404) return true;
  return response.ok && (response.headers.get("content-type")?.includes("text/html") ?? false);
}

/**
 * 公开包不内置受保护标签名，改标签前向会话所在的电脑要规则。
 * 返回 null 表示规则未知且这次摘标可能丢掉后台保护。
 */
export async function resolveTagEditRules(
  thread: MobileTagThreadSource,
  tagged: boolean,
  shownRules: ReadonlyArray<ServerAutoTagTitleRule>,
  fetchTargetRules: () => Promise<ReadonlyArray<ServerAutoTagTitleRule> | null>,
): Promise<ReadonlyArray<ServerAutoTagTitleRule> | null> {
  if (ownerPresets.protectedTag !== null) return shownRules;
  const rules = await fetchTargetRules();
  if (rules !== null) return rules;
  // 加标签不清除任何保护，已带后台标记的会话摘什么也不丢。
  return tagged || isTagInList(readRawTags(thread), COMPANY_MARKER_TAG) ? [] : null;
}

export function normalizeUserTagInput(
  raw: string,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = [],
): NormalizeUserTagResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: false, error: msg("Tag can\u2019t be empty") };
  if (CONTROL_CHAR_PATTERN.test(trimmed)) {
    return {
      ok: false,
      error: msg("Tags must be on one line and can\u2019t contain control characters"),
    };
  }
  if (trimmed.length > MAX_THREAD_TAG_LENGTH) {
    return { ok: false, error: msg("Tags can\u2019t be longer than 64 characters") };
  }
  if (isInternalTag(trimmed)) {
    return { ok: false, error: msg("The prefix cn: is reserved") };
  }
  return { ok: true, value: normalizeTagName(trimmed, protectedTagOf(serverRules)) };
}

export function inferMobileAutoTags(
  thread: MobileTagThreadSource,
  projectTitle: string | null | undefined,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule>,
): ReadonlyArray<string> {
  const title = (thread.title ?? "").trim();
  const project = (projectTitle ?? "").trim();
  const repos = readPullRequestRepos(thread);
  const inferred: string[] = [];
  const seen = new Set<string>();

  const add = (tag: string) => {
    const key = tag.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    inferred.push(tag);
  };

  for (const rule of compileServerRules(serverRules)) {
    const titleMatched = title.length > 0 && rule.titleRegexes.some((re) => re.test(title));
    const projectMatched =
      project.length > 0 && rule.projectNameRegexes.some((re) => re.test(project));
    if (titleMatched || projectMatched) add(rule.tag);
  }

  const { autoTagRules, rootProjectPattern } = ownerPresets;
  for (const rule of autoTagRules) {
    let matched = false;
    if (rule.scope === "title") {
      matched = title.length > 0 && rule.pattern.test(title);
    } else if (rule.scope === "project") {
      matched = project.length > 0 && rule.pattern.test(project);
    } else if (rule.scope === "titleAndProject") {
      const cleanProject = rootProjectPattern?.test(project) ? "" : project;
      matched =
        (title.length > 0 && rule.pattern.test(title)) ||
        (cleanProject.length > 0 && rule.pattern.test(cleanProject));
    } else {
      const cleanProject = rootProjectPattern?.test(project) ? "" : project;
      matched =
        (title.length > 0 && rule.pattern.test(title)) ||
        (cleanProject.length > 0 && rule.pattern.test(cleanProject)) ||
        repos.some((repo) => rule.pattern.test(repo));
    }
    if (matched) add(rule.tag);
  }

  return inferred;
}

export function getEffectiveMobileThreadTags(
  thread: MobileTagThreadSource,
  projectTitle: string | null | undefined,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = [],
): ReadonlyArray<ResolvedMobileThreadTag> {
  const protectedTag = protectedTagOf(serverRules);
  const manualTags = getUserThreadTags(thread, protectedTag);
  const suppressed = getSuppressedAutoTagKeys(thread);
  const autoMarkers = getAutoMarkerKeys(thread, protectedTag);
  const autoTags = inferMobileAutoTags(thread, projectTitle, serverRules);

  const manualByKey = new Map<string, string>();
  for (const tag of manualTags) manualByKey.set(tag.toLowerCase(), tag);

  const emitted = new Set<string>();
  const resolved: ResolvedMobileThreadTag[] = [];

  for (const autoTag of autoTags) {
    const key = autoTag.toLowerCase();
    const manualSpelling = manualByKey.get(key);
    if (manualSpelling !== undefined) {
      resolved.push({
        tag: manualSpelling,
        source: autoMarkers.has(key) && !suppressed.has(key) ? "auto" : "manual",
      });
      emitted.add(key);
    } else if (!suppressed.has(key)) {
      resolved.push({ tag: autoTag, source: "auto" });
      emitted.add(key);
    }
  }

  for (const manualTag of manualTags) {
    const key = manualTag.toLowerCase();
    if (emitted.has(key)) continue;
    emitted.add(key);
    resolved.push({
      tag: manualTag,
      source: autoMarkers.has(key) && !suppressed.has(key) ? "auto" : "manual",
    });
  }

  return resolved;
}

export function getEffectiveMobileThreadTagNames(
  thread: MobileTagThreadSource,
  projectTitle: string | null | undefined,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = [],
): ReadonlyArray<string> {
  return getEffectiveMobileThreadTags(thread, projectTitle, serverRules).map((item) => item.tag);
}

export function getSuppressedAutoTagLabels(
  thread: MobileTagThreadSource,
  projectTitle: string | null | undefined,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = [],
): ReadonlyArray<string> {
  const suppressed = getSuppressedAutoTagKeys(thread);
  if (suppressed.size === 0) return [];
  const autoTags = inferMobileAutoTags(thread, projectTitle, serverRules);
  const emitted = new Set<string>();
  const result: string[] = [];

  for (const autoTag of autoTags) {
    const key = autoTag.toLowerCase();
    if (!suppressed.has(key) || emitted.has(key)) continue;
    emitted.add(key);
    result.push(autoTag);
  }

  const protectedTag = protectedTagOf(serverRules);
  for (const key of suppressed) {
    if (isProtected(key, protectedTag) || isInternalTag(key) || emitted.has(key)) continue;
    emitted.add(key);
    const fromServer = serverRules
      .find((rule) => rule.tag.trim().toLowerCase() === key)
      ?.tag.trim();
    const preset =
      fromServer && !isInternalTag(fromServer)
        ? fromServer
        : ownerPresets.suggestedTags.find((candidate) => candidate.toLowerCase() === key);
    result.push(preset ?? key);
  }

  return result;
}

export function collectMobileTagSuggestions<T extends MobileTagThreadLike>(
  threads: ReadonlyArray<T>,
  currentTags: ReadonlyArray<string>,
  projectTitleOf: (thread: T) => string | null | undefined,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = [],
): ReadonlyArray<string> {
  const seen = new Set<string>();
  const suggestions: string[] = [];

  const protectedTag = protectedTagOf(serverRules);

  const pushTag = (raw: string) => {
    const trimmed = normalizeTagName(raw.trim(), protectedTag);
    if (trimmed.length === 0 || isInternalTag(trimmed)) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    suggestions.push(trimmed);
  };

  for (const rule of serverRules) pushTag(rule.tag);
  for (const thread of threads) {
    if (thread.archivedAt != null || thread.deletedAt != null) continue;
    if (thread.lineage !== undefined && !isListedThreadLineage(thread.lineage)) continue;
    for (const tag of getEffectiveMobileThreadTagNames(
      thread,
      projectTitleOf(thread),
      serverRules,
    )) {
      pushTag(tag);
    }
  }
  for (const tag of currentTags) pushTag(tag);
  for (const tag of ownerPresets.suggestedTags) pushTag(tag);
  return suggestions;
}

export function collectMobileTagCounts<T extends MobileTagThreadLike>(
  threads: ReadonlyArray<T>,
  projectTitleOf: (thread: T) => string | null | undefined,
  now: string,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = [],
): ReadonlyArray<MobileTagCount> {
  const byKey = new Map<string, { tag: string; activeCount: number; totalCount: number }>();
  const majorTags = resolveMajorTags(serverRules);

  for (const thread of threads) {
    if (thread.archivedAt != null || thread.deletedAt != null) continue;
    if (thread.lineage !== undefined && !isListedThreadLineage(thread.lineage)) continue;
    const isActive =
      thread.settledOverride !== "settled" &&
      !effectiveSnoozed(thread as ThreadSnoozeShell, { now });

    for (const tag of getEffectiveMobileThreadTagNames(
      thread,
      projectTitleOf(thread),
      serverRules,
    )) {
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

  return [...byKey.values()].sort((left, right) => {
    const leftRank = majorTagRank(left.tag, majorTags);
    const rightRank = majorTagRank(right.tag, majorTags);
    if (leftRank !== rightRank) {
      return (
        (leftRank < 0 ? majorTags.length : leftRank) -
        (rightRank < 0 ? majorTags.length : rightRank)
      );
    }
    return (
      right.activeCount - left.activeCount ||
      right.totalCount - left.totalCount ||
      left.tag.localeCompare(right.tag, "zh-CN")
    );
  });
}

export function withPinnedMobileTags(
  tagCounts: ReadonlyArray<MobileTagCount>,
  pinnedTags: ReadonlyArray<string>,
): ReadonlyArray<MobileTagCount> {
  const missing: string[] = [];
  for (const tag of pinnedTags) {
    if (isInternalTag(tag)) continue;
    if (isTagInList(missing, tag) || tagCounts.some((item) => isSameTag(item.tag, tag))) continue;
    missing.push(tag);
  }
  if (missing.length === 0) return tagCounts;
  return [...missing.map((tag) => ({ tag, activeCount: 0, totalCount: 0 })), ...tagCounts];
}

export function filterMobileThreadsByTags<T extends MobileTagThreadSource>(
  threads: ReadonlyArray<T>,
  projectTitleOf: (thread: T) => string | null | undefined,
  selectedTag: string | null,
  excludedTags: ReadonlyArray<string>,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = [],
): ReadonlyArray<T> {
  if (selectedTag === null && excludedTags.length === 0) return threads;
  return threads.filter((thread) => {
    const names = getEffectiveMobileThreadTagNames(thread, projectTitleOf(thread), serverRules);
    if (selectedTag !== null && !names.some((candidate) => isSameTag(candidate, selectedTag))) {
      return false;
    }
    if (
      excludedTags.length > 0 &&
      names.some((candidate) => isTagInList(excludedTags, candidate))
    ) {
      return false;
    }
    return true;
  });
}
