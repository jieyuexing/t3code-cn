/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import {
  effectiveSnoozed,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  isListedThreadLineage,
  type OrchestrationV2AppThreadLineage,
} from "@t3tools/contracts/orchestrationV2";

import {
  addSidebarTagStatus,
  type SidebarTagStatus,
  type SidebarTagThreadStatus,
} from "./sidebarTagStatus.logic";

const ETECH_TAG = "ETECH";

export const DEFAULT_SUGGESTED_TAGS = [
  ETECH_TAG,
  "T3",
  "总仓",
  "定时",
  "开源",
  "游戏",
  "写作",
  "紧急",
] as const;

export const AUTO_TAG_MARKER_PREFIX = "cn:auto:";
export const AUTO_UNTAG_PREFIX = "cn:untag:";

const COMPANY_MARKER_TAG = "cn:company";
const ETECH_TAG_KEY = ETECH_TAG.toLowerCase();
const LEGACY_AUTO_ETECH_TAG = `${AUTO_TAG_MARKER_PREFIX}${ETECH_TAG_KEY}`;
const AUTO_VISIBLE_ETECH_TAG = `cn:auto-visible:${ETECH_TAG_KEY}`;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const MAX_THREAD_TAG_LENGTH = 64;

const UNIVERSE_PROJECT_PATTERN = /(?<![a-z0-9])(?:jieyuexing-universe|universe)(?![a-z0-9])/i;

const AUTO_TAG_RULES: ReadonlyArray<{
  readonly tag: string;
  readonly pattern: RegExp;
  readonly scope: "title" | "project" | "titleAndProject" | "titleProjectAndPr";
}> = [
  {
    tag: "T3",
    scope: "titleProjectAndPr",
    pattern: /(?<![a-z0-9])(?:t3|t3code|pluginradar)(?![a-z0-9])|t3\s+code/i,
  },
  {
    tag: "总仓",
    scope: "title",
    pattern: /(?<![a-z0-9])(?:universe|workspaces)(?![a-z0-9])|总仓|台式机|多机/i,
  },
  {
    tag: "定时",
    scope: "title",
    // Scheduled-task titles carry their schedule in parentheses; a bare 每日/定时 is often just a topic.
    pattern:
      /定时任务|定时会话|每日同步|巡检|周检|日检|[（(](?:每[天日周月]|工作日)|一次性[）)]|(?<![a-z0-9])cron(?![a-z0-9])/i,
  },
  {
    tag: "开源",
    scope: "titleAndProject",
    pattern:
      /(?<![a-z0-9])(?:haken|modelpace|inline-brief|page-imagery|fork-guard|pluginradar)(?![a-z0-9])|开源/i,
  },
  {
    tag: "游戏",
    scope: "titleAndProject",
    pattern: /(?<![a-z0-9])(?:game-planet|party-play)(?![a-z0-9])|游戏|汴梁|像素/i,
  },
  {
    tag: "写作",
    scope: "titleAndProject",
    pattern: /(?<![a-z0-9])writing(?![a-z0-9])|写作|读书|博客|X\s*运营/i,
  },
];

export interface ThreadTagPullRequestLike {
  readonly repository?: string | null | undefined;
}

export interface ThreadTagSource {
  readonly title?: string | null | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly pullRequests?: ReadonlyArray<ThreadTagPullRequestLike> | undefined;
  readonly source?:
    | {
        readonly tags?: ReadonlyArray<string> | undefined;
        readonly pullRequests?: ReadonlyArray<ThreadTagPullRequestLike> | undefined;
      }
    | undefined;
}

export interface SidebarTagThreadLike extends ThreadTagSource, Omit<ThreadSnoozeShell, "source"> {
  readonly source?:
    | (NonNullable<ThreadSnoozeShell["source"]> & {
        readonly tags?: ReadonlyArray<string> | undefined;
        readonly pullRequests?: ReadonlyArray<ThreadTagPullRequestLike> | undefined;
      })
    | ThreadTagSource["source"]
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

export interface ResolvedThreadTag {
  readonly tag: string;
  readonly source: "auto" | "manual";
}

export interface SidebarTagCount {
  readonly tag: string;
  readonly activeCount: number;
  readonly totalCount: number;
  readonly status?: SidebarTagStatus;
}

export type NormalizeUserTagResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: string };

export function isInternalThreadTag(tag: string): boolean {
  return tag.trim().toLowerCase().startsWith("cn:");
}

export function isSameThreadTag(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

/** 大类沿用服务端顺序，手动 ETECH 保留原来的位置和配色。 */
export function resolveMajorTags(
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = activeServerAutoTagRules,
): ReadonlyArray<string> {
  const tags: string[] = [];
  for (const rule of serverRules) {
    const tag = rule.tag.trim();
    if (tag.length === 0 || isInternalThreadTag(tag)) continue;
    if (!tags.some((candidate) => isSameThreadTag(candidate, tag))) tags.push(tag);
  }
  return tags;
}

/** Position of `tag` among the major tags, or -1 for an ordinary tag. */
export function majorTagRank(tag: string, majorTags: ReadonlyArray<string>): number {
  return majorTags.findIndex((candidate) => isSameThreadTag(candidate, tag));
}

/** Only the first major tag isolates work; later ones are styled and sorted but never isolate. */
export function resolveIsolatedWorkTag(
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = activeServerAutoTagRules,
): string | null {
  return resolveMajorTags(serverRules)[0] ?? null;
}

export function isIsolatedWorkTag(
  tag: string,
  isolatedWorkTag: string | null = resolveIsolatedWorkTag(),
): boolean {
  return isolatedWorkTag !== null && isSameThreadTag(tag, isolatedWorkTag);
}

export function makeAutoMarkerInternalTag(tag: string): string {
  return `${AUTO_TAG_MARKER_PREFIX}${tag.trim().toLowerCase()}`;
}

export function makeAutoUntagInternalTag(tag: string): string {
  return `${AUTO_UNTAG_PREFIX}${tag.trim().toLowerCase()}`;
}

function readRawThreadTags(thread: ThreadTagSource): ReadonlyArray<string> {
  return thread.tags ?? thread.source?.tags ?? [];
}

function readRawPullRequests(thread: ThreadTagSource): ReadonlyArray<ThreadTagPullRequestLike> {
  return thread.pullRequests ?? thread.source?.pullRequests ?? [];
}

function readPullRequestRepositories(thread: ThreadTagSource): ReadonlyArray<string> {
  const repos: string[] = [];
  for (const pr of readRawPullRequests(thread)) {
    if (typeof pr.repository === "string" && pr.repository.trim().length > 0) {
      repos.push(pr.repository);
    }
  }
  return repos;
}

export function getSuppressedAutoTagKeys(thread: ThreadTagSource): ReadonlySet<string> {
  const suppressed = new Set<string>();
  for (const raw of readRawThreadTags(thread)) {
    const trimmed = raw.trim();
    const lower = trimmed.toLowerCase();
    if (!lower.startsWith(AUTO_UNTAG_PREFIX)) continue;
    const key = lower.slice(AUTO_UNTAG_PREFIX.length).trim();
    if (key.length > 0) suppressed.add(key);
  }
  return suppressed;
}

function getAutoMarkerKeys(thread: ThreadTagSource): ReadonlySet<string> {
  const markers = new Set<string>();
  for (const raw of readRawThreadTags(thread)) {
    const trimmed = raw.trim();
    const lower = trimmed.toLowerCase();
    if (lower === AUTO_VISIBLE_ETECH_TAG) markers.add(ETECH_TAG_KEY);
    if (!lower.startsWith(AUTO_TAG_MARKER_PREFIX)) continue;
    const key = lower.slice(AUTO_TAG_MARKER_PREFIX.length).trim();
    if (key.length > 0) markers.add(key);
  }
  return markers;
}

/** Finds the exact stored `cn:auto:*` string for removing a server auto-tag marker. */
export function findStoredAutoTagMarker(thread: ThreadTagSource, tag: string): string | null {
  const trimmedTarget = tag.trim();
  if (trimmedTarget.length === 0) return null;
  const targetInternal = makeAutoMarkerInternalTag(trimmedTarget);
  for (const candidate of readRawThreadTags(thread)) {
    const trimmedCandidate = candidate.trim();
    if (trimmedCandidate.toLowerCase() === targetInternal) {
      return candidate;
    }
  }
  return null;
}

/** Finds the exact stored `cn:untag:*` string for removing suppression on an auto tag. */
export function findStoredSuppressionTag(thread: ThreadTagSource, tag: string): string | null {
  const trimmedTarget = tag.trim();
  if (trimmedTarget.length === 0) return null;
  const targetInternal = makeAutoUntagInternalTag(trimmedTarget);
  for (const candidate of readRawThreadTags(thread)) {
    const trimmedCandidate = candidate.trim();
    if (trimmedCandidate.toLowerCase() === targetInternal) {
      return candidate;
    }
  }
  return null;
}

export interface ServerAutoTagTitleRule {
  readonly tag: string;
  readonly titlePatterns?: ReadonlyArray<string> | undefined;
  readonly projectNamePatterns?: ReadonlyArray<string> | undefined;
}

interface CompiledServerAutoTagRule {
  readonly tag: string;
  readonly titleRegexes: ReadonlyArray<RegExp>;
  readonly projectNameRegexes: ReadonlyArray<RegExp>;
}

const compiledRuleCache = new WeakMap<
  ReadonlyArray<ServerAutoTagTitleRule>,
  ReadonlyArray<CompiledServerAutoTagRule>
>();

let activeServerAutoTagRules: ReadonlyArray<ServerAutoTagTitleRule> = [];

function compilePattern(source: string): RegExp | null {
  if (source.length === 0) return null;
  try {
    return new RegExp(source, "i");
  } catch {
    return null;
  }
}

function compileServerAutoTagRules(
  rules: ReadonlyArray<ServerAutoTagTitleRule>,
): ReadonlyArray<CompiledServerAutoTagRule> {
  const cached = compiledRuleCache.get(rules);
  if (cached !== undefined) return cached;
  const compiled: CompiledServerAutoTagRule[] = [];
  for (const rule of rules) {
    const tag = rule.tag.trim();
    if (tag.length === 0 || isInternalThreadTag(tag) || isSameThreadTag(tag, ETECH_TAG)) continue;
    const titleRegexes = (rule.titlePatterns ?? [])
      .map(compilePattern)
      .filter((re): re is RegExp => re !== null);
    const projectNameRegexes = (rule.projectNamePatterns ?? [])
      .map(compilePattern)
      .filter((re): re is RegExp => re !== null);
    if (titleRegexes.length === 0 && projectNameRegexes.length === 0) continue;
    compiled.push({ tag, titleRegexes, projectNameRegexes });
  }
  compiledRuleCache.set(rules, compiled);
  return compiled;
}

export function setServerAutoTagTitleRules(rules: ReadonlyArray<ServerAutoTagTitleRule>): void {
  activeServerAutoTagRules = rules;
}

export function getServerAutoTagTitleRules(): ReadonlyArray<ServerAutoTagTitleRule> {
  return activeServerAutoTagRules;
}

/** Infers ordered, deduplicated auto tags from server title/project rules plus local rules and PR repos. */
export function inferAutoThreadTags(
  thread: ThreadTagSource,
  projectTitle?: string | null,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = activeServerAutoTagRules,
): ReadonlyArray<string> {
  const title = typeof thread.title === "string" ? thread.title.trim() : "";
  const rawProjectTitle = typeof projectTitle === "string" ? projectTitle.trim() : "";
  // Most threads live under the jieyuexing-universe root project; ignore it for project-level hints.
  const nonUniverseProjectTitle =
    rawProjectTitle.length > 0 && !UNIVERSE_PROJECT_PATTERN.test(rawProjectTitle)
      ? rawProjectTitle
      : "";
  const prRepos = readPullRequestRepositories(thread);

  const titleOnly = title.length > 0 ? [title] : [];
  const projectOnly = nonUniverseProjectTitle.length > 0 ? [nonUniverseProjectTitle] : [];
  const titleAndProject = [...titleOnly, ...projectOnly];
  const titleProjectAndPr = [...titleAndProject, ...prRepos];

  const tags: string[] = [];
  for (const serverRule of compileServerAutoTagRules(serverRules)) {
    if (tags.includes(serverRule.tag)) continue;
    const matchedTitle =
      title.length > 0 && serverRule.titleRegexes.some((pattern) => pattern.test(title));
    const matchedProject =
      nonUniverseProjectTitle.length > 0 &&
      serverRule.projectNameRegexes.some((pattern) => pattern.test(nonUniverseProjectTitle));
    if (matchedTitle || matchedProject) {
      tags.push(serverRule.tag);
    }
  }
  for (const rule of AUTO_TAG_RULES) {
    if (tags.includes(rule.tag)) continue;
    const candidates =
      rule.scope === "title"
        ? titleOnly
        : rule.scope === "project"
          ? projectOnly
          : rule.scope === "titleAndProject"
            ? titleAndProject
            : titleProjectAndPr;
    if (candidates.some((value) => rule.pattern.test(value))) {
      tags.push(rule.tag);
    }
  }
  return tags;
}

/** Reads visible user tags from a thread, trimming blanks, excluding `cn:*`, and deduplicating case-insensitively. */
export function getUserThreadTags(thread: ThreadTagSource): ReadonlyArray<string> {
  const rawTags = readRawThreadTags(thread);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of rawTags) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || isInternalThreadTag(trimmed)) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    if (
      key === ETECH_TAG_KEY &&
      rawTags.some((tag) => isSameThreadTag(tag, LEGACY_AUTO_ETECH_TAG))
    ) {
      continue;
    }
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

// 侧栏每次重绘都会对全部会话反复取标签。按会话对象记住上次结果，命中前逐项核对用到的
// 原始值，对象或数组被原地改写时不会返回旧标签。
const effectiveTagsCache = new WeakMap<
  ThreadTagSource,
  {
    readonly title: ThreadTagSource["title"];
    readonly rawTags: ReadonlyArray<string>;
    readonly repositories: ReadonlyArray<ThreadTagPullRequestLike["repository"]>;
    readonly projectTitle: string | null | undefined;
    readonly serverRules: ReadonlyArray<ServerAutoTagTitleRule>;
    readonly ruleTags: ReadonlyArray<string>;
    readonly tags: ReadonlyArray<ResolvedThreadTag>;
  }
>();

const readRawTag = (tag: string) => tag;
const readRepository = (pr: ThreadTagPullRequestLike) => pr.repository;
// 规则正则按数组只编译一次，之后仍会现读的只有标签名及其顺序。
const readRuleTag = (rule: ServerAutoTagTitleRule) => rule.tag;

function matchesSnapshot<T>(
  items: ReadonlyArray<T>,
  read: (item: T) => unknown,
  snapshot: ReadonlyArray<unknown>,
): boolean {
  return items.length === snapshot.length && items.every((item, i) => read(item) === snapshot[i]);
}

/** Merges auto-inferred tags with manual overrides and `cn:untag:*` suppressions. */
export function getEffectiveThreadTags(
  thread: ThreadTagSource,
  projectTitle?: string | null,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = activeServerAutoTagRules,
): ReadonlyArray<ResolvedThreadTag> {
  const title = thread.title;
  const rawTags = readRawThreadTags(thread);
  const pullRequests = readRawPullRequests(thread);
  const cached = effectiveTagsCache.get(thread);
  if (
    cached !== undefined &&
    cached.title === title &&
    cached.projectTitle === projectTitle &&
    cached.serverRules === serverRules &&
    matchesSnapshot(rawTags, readRawTag, cached.rawTags) &&
    matchesSnapshot(pullRequests, readRepository, cached.repositories) &&
    matchesSnapshot(serverRules, readRuleTag, cached.ruleTags)
  ) {
    return cached.tags;
  }
  const tags = computeEffectiveThreadTags(thread, projectTitle, serverRules);
  effectiveTagsCache.set(thread, {
    title,
    rawTags: rawTags.slice(),
    repositories: pullRequests.map(readRepository),
    projectTitle,
    serverRules,
    ruleTags: serverRules.map(readRuleTag),
    tags,
  });
  return tags;
}

function computeEffectiveThreadTags(
  thread: ThreadTagSource,
  projectTitle: string | null | undefined,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule>,
): ReadonlyArray<ResolvedThreadTag> {
  const manualTags = getUserThreadTags(thread);
  const suppressed = getSuppressedAutoTagKeys(thread);
  const autoMarkers = getAutoMarkerKeys(thread);
  const autoTags = inferAutoThreadTags(thread, projectTitle, serverRules);

  const manualByKey = new Map<string, string>();
  for (const tag of manualTags) {
    manualByKey.set(tag.toLowerCase(), tag);
  }

  const emittedKeys = new Set<string>();
  const resolved: ResolvedThreadTag[] = [];

  for (const autoTag of autoTags) {
    const key = autoTag.toLowerCase();
    const manualSpelling = manualByKey.get(key);
    if (manualSpelling !== undefined) {
      resolved.push({
        tag: manualSpelling,
        source: autoMarkers.has(key) && !suppressed.has(key) ? "auto" : "manual",
      });
      emittedKeys.add(key);
    } else if (!suppressed.has(key)) {
      resolved.push({ tag: autoTag, source: "auto" });
      emittedKeys.add(key);
    }
  }

  for (const manualTag of manualTags) {
    const key = manualTag.toLowerCase();
    if (emittedKeys.has(key)) continue;
    emittedKeys.add(key);
    resolved.push({
      tag: manualTag,
      source: autoMarkers.has(key) && !suppressed.has(key) ? "auto" : "manual",
    });
  }

  const majorTags = resolveMajorTags(serverRules);
  const rankOf = (tag: string) => {
    const rank = majorTagRank(tag, majorTags);
    return rank < 0 ? majorTags.length : rank;
  };
  return resolved.toSorted((left, right) => rankOf(left.tag) - rankOf(right.tag));
}

/** Lists display labels for all suppressed auto tags, including server-applied `cn:untag:*` keys. */
export function getSuppressedAutoTagLabels(
  thread: ThreadTagSource,
  projectTitle?: string | null,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = activeServerAutoTagRules,
): ReadonlyArray<string> {
  const suppressed = getSuppressedAutoTagKeys(thread);
  if (suppressed.size === 0) return [];
  const autoTags = inferAutoThreadTags(thread, projectTitle, serverRules);
  const emittedKeys = new Set<string>();
  const result: string[] = [];

  for (const autoTag of autoTags) {
    const key = autoTag.toLowerCase();
    if (!suppressed.has(key) || emittedKeys.has(key)) continue;
    emittedKeys.add(key);
    result.push(autoTag);
  }

  for (const key of suppressed) {
    if (key === ETECH_TAG_KEY || isInternalThreadTag(key) || emittedKeys.has(key)) continue;
    emittedKeys.add(key);
    const fromServer = serverRules
      .find((rule) => rule.tag.trim().toLowerCase() === key)
      ?.tag.trim();
    const preset =
      fromServer && !isInternalThreadTag(fromServer)
        ? fromServer
        : DEFAULT_SUGGESTED_TAGS.find((candidate) => candidate.toLowerCase() === key);
    result.push(preset ?? key);
  }

  return result;
}

export function getEffectiveThreadTagNames(
  thread: ThreadTagSource,
  projectTitle?: string | null,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = activeServerAutoTagRules,
): ReadonlyArray<string> {
  return getEffectiveThreadTags(thread, projectTitle, serverRules).map((item) => item.tag);
}

export function threadHasEffectiveTag(
  thread: ThreadTagSource,
  tag: string,
  projectTitle?: string | null,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = activeServerAutoTagRules,
): boolean {
  const needle = tag.trim().toLowerCase();
  if (needle.length === 0) return false;
  return getEffectiveThreadTagNames(thread, projectTitle, serverRules).some(
    (candidate) => candidate.toLowerCase() === needle,
  );
}

function sameTag(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

export function isTagInList(tags: ReadonlyArray<string>, tag: string): boolean {
  return tags.some((candidate) => sameTag(candidate, tag));
}

/** Adds `tag`, or removes it when the list already holds it in any casing. */
export function toggleTagInList(tags: ReadonlyArray<string>, tag: string): ReadonlyArray<string> {
  return isTagInList(tags, tag)
    ? tags.filter((candidate) => !sameTag(candidate, tag))
    : [...tags, tag.trim()];
}

export function threadHasAnyEffectiveTag(
  thread: ThreadTagSource,
  tags: ReadonlyArray<string>,
  projectTitle?: string | null,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = activeServerAutoTagRules,
): boolean {
  if (tags.length === 0) return false;
  return getEffectiveThreadTagNames(thread, projectTitle, serverRules).some((candidate) =>
    isTagInList(tags, candidate),
  );
}

/** Keeps selected or excluded tags on the strip at zero when no visible thread counts them, so they stay reversible. */
export function withPinnedSidebarTags(
  tagCounts: ReadonlyArray<SidebarTagCount>,
  pinnedTags: ReadonlyArray<string>,
): ReadonlyArray<SidebarTagCount> {
  const missing: string[] = [];
  for (const tag of pinnedTags) {
    if (isInternalThreadTag(tag)) continue;
    if (isTagInList(missing, tag) || tagCounts.some((item) => sameTag(item.tag, tag))) continue;
    missing.push(tag);
  }
  if (missing.length === 0) return tagCounts;
  return [...missing.map((tag) => ({ tag, activeCount: 0, totalCount: 0 })), ...tagCounts];
}

function normalizeTagName(tag: string): string {
  return isSameThreadTag(tag.replace(/^#/, ""), ETECH_TAG) ? ETECH_TAG : tag;
}

export interface ThreadTagChange {
  readonly tag: string;
  readonly tagged: boolean;
}

export function planThreadTagEdit(
  thread: ThreadTagSource,
  tag: string,
  tagged: boolean,
  inferredTag: string | null,
): ReadonlyArray<ThreadTagChange> {
  if (isSameThreadTag(tag, ETECH_TAG)) {
    const rawTags = [...new Set(readRawThreadTags(thread))];
    const storedTags = rawTags.filter((item) => isSameThreadTag(item, ETECH_TAG));
    const suppression = makeAutoUntagInternalTag(ETECH_TAG);
    const changes: ThreadTagChange[] = [];

    // 清除旧标记或可见标签前，先确保后台公司资料保护仍然有效。
    if ((tagged || storedTags.length > 0) && !isTagInList(rawTags, COMPANY_MARKER_TAG)) {
      changes.push({ tag: COMPANY_MARKER_TAG, tagged: true });
    }
    const suppressions = rawTags.filter((item) => isSameThreadTag(item, suppression));
    if (tagged) {
      for (const item of suppressions) changes.push({ tag: item, tagged: false });
      if (!storedTags.includes(ETECH_TAG)) changes.push({ tag: ETECH_TAG, tagged: true });
    } else if (storedTags.length > 0 && suppressions.length === 0) {
      // 撤标记录让规则不再自动补回；再次手动添加或在消息里写 #etech 时清除。
      changes.push({ tag: suppression, tagged: true });
    }
    // 手动添加会把自动打上的标签升为手动，同时清掉两种自动标记。
    const removals = [
      ...storedTags.filter((item) => !tagged || item !== ETECH_TAG),
      ...rawTags.filter(
        (item) =>
          isSameThreadTag(item, LEGACY_AUTO_ETECH_TAG) ||
          isSameThreadTag(item, AUTO_VISIBLE_ETECH_TAG),
      ),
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
  if (isInternalThreadTag(trimmed)) {
    return { ok: false, error: "不能使用系统保留前缀 cn:" };
  }
  return { ok: true, value: normalizeTagName(trimmed) };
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

/** Aggregates effective tag counts across unarchived, non-deleted, top-level threads; isolated work tag only when asked. */
export function collectSidebarTagCounts<T extends SidebarTagThreadLike>(
  threads: ReadonlyArray<T>,
  projectTitleOf: (thread: T) => string | null | undefined = () => null,
  now: string = new Date().toISOString(),
  includeIsolatedWork = false,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = activeServerAutoTagRules,
  statusOf?: (thread: T) => SidebarTagThreadStatus | null,
): ReadonlyArray<SidebarTagCount> {
  const byKey = new Map<
    string,
    { tag: string; activeCount: number; totalCount: number; status?: SidebarTagStatus }
  >();
  const isolatedWorkTag = resolveIsolatedWorkTag(serverRules);
  const majorTags = resolveMajorTags(serverRules);

  for (const thread of threads) {
    if (!isVisibleListedThread(thread)) continue;
    const isActive =
      thread.settledOverride !== "settled" &&
      !effectiveSnoozed(thread as ThreadSnoozeShell, { now });

    const tags = getEffectiveThreadTagNames(thread, projectTitleOf(thread), serverRules);
    if (tags.length === 0) continue;
    const status = statusOf?.(thread);

    for (const tag of tags) {
      if (!includeIsolatedWork && isIsolatedWorkTag(tag, isolatedWorkTag)) continue;
      const key = tag.toLowerCase();
      const item = byKey.get(key) ?? { tag, activeCount: 0, totalCount: 0 };
      item.totalCount += 1;
      if (isActive) item.activeCount += 1;
      if (status) item.status = addSidebarTagStatus(item.status, status);
      byKey.set(key, item);
    }
  }

  return [...byKey.values()].toSorted((left, right) => {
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

/** Collects deduplicated suggestions from visible threads, current tags, and default presets. */
export function collectTagSuggestions<T extends SidebarTagSuggestionThreadLike>(
  threads: ReadonlyArray<T>,
  currentTags: ReadonlyArray<string> = [],
  projectTitleOf?: (thread: T) => string | null | undefined,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = activeServerAutoTagRules,
): ReadonlyArray<string> {
  const seen = new Set<string>();
  const suggestions: string[] = [];

  const pushTag = (raw: string) => {
    const trimmed = normalizeTagName(raw.trim());
    if (trimmed.length === 0 || isInternalThreadTag(trimmed)) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    suggestions.push(trimmed);
  };

  for (const thread of threads) {
    if (!isVisibleListedThread(thread)) continue;
    for (const tag of getEffectiveThreadTagNames(thread, projectTitleOf?.(thread), serverRules)) {
      pushTag(tag);
    }
  }
  for (const tag of currentTags) {
    pushTag(tag);
  }
  for (const rule of serverRules) {
    pushTag(rule.tag);
  }
  for (const tag of DEFAULT_SUGGESTED_TAGS) {
    pushTag(tag);
  }

  return suggestions;
}
