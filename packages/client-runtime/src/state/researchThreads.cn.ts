// fork: 人工研究子会话。关联只是子会话上的一枚内部标签，不进 lineage，也不改任何历史。
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isRuntimeModeAbove } from "@t3tools/contracts/providerPolicy";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Stream from "effect/Stream";

import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import type { CreateResearchThreadInput } from "../operations/researchThread.cn.ts";
import { threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import { filterVisibleThreadListThreads } from "./threadList.ts";

export type { CreateResearchThreadInput };

const RESEARCH_TAG_PREFIX = "cn:research:";

export const COMPANY_MARKER_TAG = "cn:company";
// 与服务端 autoTagReactor 判断“带过公司标签”的口径一致。
const COMPANY_TAGS = new Set([
  COMPANY_MARKER_TAG,
  "etech",
  "cn:auto:etech",
  "cn:auto-visible:etech",
]);

/** 会话带公司资料，摘录或沿用它的新会话要带上后台保护标记。 */
export const carriesCompanyData = (tags: readonly string[]) =>
  tags.some((tag) => COMPANY_TAGS.has(tag.trim().toLowerCase()));

type Tagged = { readonly source: Pick<EnvironmentThreadShell["source"], "tags"> };
type Linkable = Pick<EnvironmentThreadShell, "archivedAt" | "environmentId" | "id" | "lineage"> &
  Tagged;
type Nestable = Linkable &
  Pick<EnvironmentThreadShell, "createdAt" | "handoff" | "projectId" | "settledOverride"> &
  Parameters<typeof effectiveSnoozed>[0];

/**
 * `source` 的内容写进 `target` 后就没有保护了。发送时没有按标签拦截，标签只管后续派发和工具，
 * 所以要在写进草稿之前挡住。
 */
export const leaksCompanyData = (source: Tagged, target: Tagged) =>
  carriesCompanyData(source.source.tags ?? []) && !carriesCompanyData(target.source.tags ?? []);

/** 子会话 key → 主会话。 */
export type ResearchLinks<T> = ReadonlyMap<string, T>;

export type ResearchLinkProblem =
  | "self"
  | "environment"
  | "unavailable"
  | "has-children"
  | "main-is-child"
  | "linked";

const keyOf = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

const canLink = (thread: Linkable) =>
  thread.archivedAt === null && isListedThreadLineage(thread.lineage);

const tagByMainId = new Map<ThreadId, string>();

/** 标签上限 64 字，Agent 起的会话 ID 可以更长，所以存定长摘要。 */
export function researchTagFor(mainId: ThreadId): string {
  let tag = tagByMainId.get(mainId);
  if (tag === undefined) {
    tag = `${RESEARCH_TAG_PREFIX}${canonicalJsonDigest(mainId)}`;
    tagByMainId.set(mainId, tag);
  }
  return tag;
}

export const researchTagsOf = (thread: Tagged): readonly string[] =>
  (thread.source.tags ?? []).filter((tag) => tag.startsWith(RESEARCH_TAG_PREFIX));

/** 算数的那枚关联标签；最后加的算数。 */
export const researchTagOf = (thread: Tagged): string | null =>
  researchTagsOf(thread).at(-1) ?? null;

/**
 * 记下一批会话此刻的关联。返回的函数说明某条是不是还和当时一样；
 * 轮到它写入之前别的设备改过的，不能照旧覆盖。
 */
export function watchResearchLinks<T extends Linkable>(
  threads: readonly T[],
  refs: readonly ScopedThreadRef[],
): (thread: T) => boolean {
  const keys = new Set(refs.map(scopedThreadKey));
  const before = new Map(
    threads
      .filter((thread) => keys.has(keyOf(thread)))
      .map((thread) => [keyOf(thread), researchTagOf(thread)]),
  );
  return (thread) => before.get(keyOf(thread)) === researchTagOf(thread);
}

/**
 * 新建要发好几条命令，会话会先于权限和标签到达客户端。都到齐了才能打开或写草稿，
 * 不然马上发出去的第一条会按更宽的权限、或当成普通会话来发。
 */
export const isResearchThreadReady = (
  thread: Tagged & Pick<EnvironmentThreadShell, "interactionMode" | "runtimeMode">,
  main: CreateResearchThreadInput["main"],
): boolean =>
  researchTagOf(thread) === researchTagFor(main.id) &&
  !isRuntimeModeAbove(thread.runtimeMode, main.runtimeMode) &&
  (main.interactionMode !== "plan" || thread.interactionMode === "plan") &&
  (!carriesCompanyData(main.tags) || carriesCompanyData(thread.source.tags ?? []));

/** 等新会话到齐；超时返回 false，这时不能替用户打开它。 */
export const waitForResearchThread = (
  registry: AtomRegistry.AtomRegistry,
  shellAtom: Atom.Atom<EnvironmentThreadShell | null>,
  ready: (thread: EnvironmentThreadShell) => boolean,
): Promise<boolean> =>
  Effect.runPromise(
    AtomRegistry.toStream(registry, shellAtom).pipe(
      Stream.filter((thread) => thread !== null && ready(thread)),
      Stream.runHead,
      Effect.timeoutOption("5 seconds"),
      Effect.map((arrived) => Option.isSome(Option.flatten(arrived))),
    ),
  );

// 会话列表没变就是同一个数组，渲染、拖动和弹窗共用一份索引，不必每次扫全表。
const linksByThreads = new WeakMap<object, ResearchLinks<unknown>>();
const mainKeysByLinks = new WeakMap<object, ReadonlySet<string>>();

function mainKeysOf(links: ResearchLinks<Linkable>): ReadonlySet<string> {
  let keys = mainKeysByLinks.get(links);
  if (keys === undefined) {
    keys = new Set(Array.from(links.values(), keyOf));
    mainKeysByLinks.set(links, keys);
  }
  return keys;
}

export function researchLinks<T extends Linkable>(threads: readonly T[]): ResearchLinks<T> {
  const known = linksByThreads.get(threads);
  if (known !== undefined) return known as ResearchLinks<T>;
  const links = resolveLinks(threads);
  linksByThreads.set(threads, links);
  return links;
}

/**
 * 只有一层：主会话和它的研究线。两台设备同时互挂时，按子会话 key 的顺序先到先得，
 * 每个客户端丢掉的是同一条。主会话归档或不在本环境时，子会话当普通会话。
 */
function resolveLinks<T extends Linkable>(threads: readonly T[]): ResearchLinks<T> {
  const tagged: { readonly key: string; readonly thread: T; readonly tag: string }[] = [];
  for (const thread of threads) {
    // 换主会话时先加新的，再删旧的。
    const tag = researchTagOf(thread);
    if (tag !== null && canLink(thread)) tagged.push({ key: keyOf(thread), thread, tag });
  }
  const links = new Map<string, T>();
  if (tagged.length === 0) return links;
  const mainByTag = new Map<string, T>();
  for (const thread of threads) {
    if (canLink(thread)) {
      mainByTag.set(`${thread.environmentId}:${researchTagFor(thread.id)}`, thread);
    }
  }
  const mains = new Set<string>();
  tagged.sort((left, right) => (left.key < right.key ? -1 : 1));
  for (const { key, thread, tag } of tagged) {
    const main = mainByTag.get(`${thread.environmentId}:${tag}`);
    if (main === undefined) continue;
    const mainKey = keyOf(main);
    if (mainKey === key || links.has(mainKey) || mains.has(key)) continue;
    links.set(key, main);
    mains.add(mainKey);
  }
  return links;
}

export function researchChildren<T extends Linkable>(
  threads: readonly T[],
  links: ResearchLinks<T>,
  main: Pick<EnvironmentThreadShell, "environmentId" | "id">,
): T[] {
  const mainKey = keyOf(main);
  return threads.filter((thread) => {
    const linked = links.get(keyOf(thread));
    return linked !== undefined && keyOf(linked) === mainKey;
  });
}

export const hasResearchContent = (
  thread: Pick<EnvironmentThreadShell, "latestRun" | "visibleItemCount">,
) => thread.latestRun !== null || thread.visibleItemCount > 0;

/** 提交汇总时能用的研究线：此刻仍看得见、仍挂在主会话下、有内容，并且是用户勾选过的。 */
export const researchSummarySources = <
  T extends Linkable & Pick<EnvironmentThreadShell, "latestRun" | "visibleItemCount">,
>(
  visible: readonly T[],
  links: ResearchLinks<T>,
  main: Pick<EnvironmentThreadShell, "environmentId" | "id">,
  pickedKeys: ReadonlySet<string>,
): T[] =>
  researchChildren(visible, links, main).filter(
    (thread) => hasResearchContent(thread) && pickedKeys.has(keyOf(thread)),
  );

/** 先加后删：中途断开也只会停在旧的或新的关联上。`tag` 为 null 是解除。 */
export function researchTagChanges(thread: Tagged, tag: string | null) {
  const current = researchTagsOf(thread);
  return [
    ...(tag === null || current.includes(tag) ? [] : [{ tag, tagged: true }]),
    ...current.filter((stale) => stale !== tag).map((stale) => ({ tag: stale, tagged: false })),
  ];
}

/** 不能把 `child` 挂到 `main` 下的原因；可以挂时为 null。 */
export function researchLinkProblem<T extends Linkable>(
  links: ResearchLinks<T>,
  child: T,
  main: T,
): ResearchLinkProblem | null {
  if (child.environmentId !== main.environmentId) return "environment";
  const childKey = keyOf(child);
  const mainKey = keyOf(main);
  if (childKey === mainKey) return "self";
  if (!canLink(child) || !canLink(main)) return "unavailable";
  if (links.has(mainKey)) return "main-is-child";
  if (mainKeysOf(links).has(childKey)) return "has-children";
  const current = links.get(childKey);
  return current !== undefined && keyOf(current) === mainKey ? "linked" : null;
}

export interface ResearchNesting<T> {
  /** 主会话 key → 画在它下面的研究线，按创建时间。 */
  readonly childrenByMain: ReadonlyMap<string, readonly T[]>;
  readonly nestedThreads: readonly T[];
  /** 不再单独成行的会话：委派子会话加上已画在主会话下的研究线。 */
  readonly underParent: ReadonlySet<string>;
}

const projectKey = (thread: Pick<EnvironmentThreadShell, "environmentId" | "projectId">) =>
  `${thread.environmentId}:${thread.projectId}`;

export const isInProjectScope = (
  thread: Pick<EnvironmentThreadShell, "environmentId" | "projectId">,
  scopedProjectKeys: ReadonlySet<string> | null,
) => scopedProjectKeys?.has(projectKey(thread)) ?? true;

interface ResearchNestingInput<T> {
  readonly links: ResearchLinks<T>;
  readonly threads: readonly T[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly now: string;
}

/**
 * 哪些研究线画在主会话下。两者都要通过当前筛选；主会话已收起而研究线还在进行，
 * 或研究线自己在稍后提醒里时，研究线单独列出，不被一起藏起来。
 */
function nestResearchThreads<T extends Nestable>(
  input: ResearchNestingInput<T>,
): ReadonlyMap<string, readonly T[]> {
  const nested = new Map<string, T[]>();
  if (input.links.size === 0) return nested;
  const visible = new Map(
    filterVisibleThreadListThreads(input.threads, {
      delegatedUnderParent: input.delegatedUnderParent,
    }).map((thread) => [keyOf(thread), thread]),
  );
  const inScope = (thread: T) => isInProjectScope(thread, input.scopedProjectKeys);
  const snoozed = (thread: T) => effectiveSnoozed(thread, { now: input.now });
  for (const [key, linked] of input.links) {
    const child = visible.get(key);
    const mainKey = keyOf(linked);
    const main = visible.get(mainKey);
    if (child === undefined || main === undefined || snoozed(child)) continue;
    if (projectKey(child) !== projectKey(main) && !(inScope(child) && inScope(main))) continue;
    const mainAway = main.settledOverride === "settled" || snoozed(main);
    if (mainAway && child.settledOverride !== "settled") continue;
    const siblings = nested.get(mainKey);
    if (siblings) siblings.push(child);
    else nested.set(mainKey, [child]);
  }
  for (const children of nested.values()) {
    children.sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
    );
  }
  return nested;
}

const sameItems = <T>(left: readonly T[], right: readonly T[]) =>
  left.length === right.length && left.every((item, index) => item === right[index]);

/**
 * 没变的研究线沿用上次的数组，主会话的行才不用跟着每次状态更新重画。输入都没变时整份沿用；
 * 有研究线或主会话设了稍后提醒时，结果随时间变，每次重算。
 */
export function createResearchNester<T extends Nestable>() {
  let previous: ReadonlyMap<string, readonly T[]> = new Map();
  let last: {
    readonly input: ResearchNestingInput<T>;
    readonly result: ResearchNesting<T>;
  } | null = null;
  const nest = (input: ResearchNestingInput<T>): ResearchNesting<T> => {
    const childrenByMain = new Map(nestResearchThreads(input));
    for (const [key, children] of childrenByMain) {
      const last = previous.get(key);
      if (last && sameItems(last, children)) childrenByMain.set(key, last);
    }
    previous = childrenByMain;
    const nestedThreads = [...childrenByMain.values()].flat();
    return {
      childrenByMain,
      nestedThreads,
      underParent:
        nestedThreads.length === 0
          ? input.delegatedUnderParent
          : new Set([
              ...input.delegatedUnderParent,
              ...nestedThreads.map(({ environmentId, id }) =>
                threadKey({ environmentId, threadId: id }),
              ),
            ]),
    };
  };
  return (input: ResearchNestingInput<T>): ResearchNesting<T> => {
    if (
      last !== null &&
      last.input.links === input.links &&
      last.input.threads === input.threads &&
      last.input.delegatedUnderParent === input.delegatedUnderParent &&
      last.input.scopedProjectKeys === input.scopedProjectKeys
    ) {
      return last.result;
    }
    const result = nest(input);
    const timed = input.threads.some(
      (thread) =>
        thread.snoozedUntil != null &&
        (input.links.has(keyOf(thread)) || mainKeysOf(input.links).has(keyOf(thread))),
    );
    last = timed ? null : { input, result };
    return result;
  };
}

const BRIEF_REQUESTS = 3;
const BRIEF_REQUEST_CHARS = 400;
const BRIEF_ANSWER_CHARS = 2_000;

const clip = (text: string, limit: number) => {
  const trimmed = text.trim();
  return trimmed.length > limit ? `${trimmed.slice(0, limit).trimEnd()}…` : trimmed;
};

/**
 * 摘录离开了原消息的引用记录，链接和引用编号只留名称。最后去掉协议头，嵌套、代码里的
 * 和被截断的链接也不会在新会话里认成同 ID 的别的会话。
 */
const detachReferences = (text: string) =>
  replaceComposerContextReferences(text, ({ label }) => label)
    .replace(/; ref=[^[\]\s]+\]/g, "]")
    .replaceAll("t3-context://", "");

export interface ResearchBrief {
  readonly requests: readonly string[];
  readonly answer: string | null;
}

/** 主会话最近几条要求和最后一次回复的原文摘录。不经过模型，引用只留名称，超长的截断。 */
export function researchBrief(
  messages: readonly {
    readonly role: "user" | "assistant" | "system";
    readonly text: string;
    readonly streaming: boolean;
    readonly createdBy: string;
  }[],
): ResearchBrief {
  const written = messages.filter((message) => !message.streaming && message.text.trim() !== "");
  const requests = written.filter(
    (message) => message.role === "user" && message.createdBy === "user",
  );
  const answer = written.findLast((message) => message.role === "assistant");
  return {
    requests: requests
      .slice(-BRIEF_REQUESTS)
      .map((message) => clip(detachReferences(message.text), BRIEF_REQUEST_CHARS)),
    answer: answer === undefined ? null : clip(detachReferences(answer.text), BRIEF_ANSWER_CHARS),
  };
}
