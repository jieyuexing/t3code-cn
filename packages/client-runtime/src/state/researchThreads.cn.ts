// fork: 人工研究子会话。关联只是子会话上的一枚内部标签，不进 lineage，也不改任何历史。
import {
  carriesCompanyData,
  COMPANY_MARKER_TAG,
  RESEARCH_TAG_PREFIX,
  researchTagFor as computeResearchTag,
} from "@t3tools/contracts/threadTags";

export { carriesCompanyData, COMPANY_MARKER_TAG };
import { isListedThreadLineage, isThreadGroupLead } from "@t3tools/contracts/orchestrationV2";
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
import type { EnvironmentThreadShell } from "./models.ts";

export type { CreateResearchThreadInput };

type Tagged = { readonly source: Pick<EnvironmentThreadShell["source"], "tags"> };
type Linkable = Pick<EnvironmentThreadShell, "archivedAt" | "environmentId" | "id" | "lineage"> &
  Tagged;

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
    tag = computeResearchTag(mainId);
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
/** 不算数的旧关联也占位置：`mounted` 是自己挂着别人的会话，`followed` 是名下挂着会话的。 */
const occupiedByLinks = new WeakMap<
  object,
  { readonly mounted: ReadonlySet<string>; readonly followed: ReadonlySet<string> }
>();

export function researchLinks<T extends Linkable>(threads: readonly T[]): ResearchLinks<T> {
  const known = linksByThreads.get(threads);
  if (known !== undefined) return known as ResearchLinks<T>;
  const links = resolveLinks(threads);
  linksByThreads.set(threads, links);
  return links;
}

/**
 * 只有一层，和服务端照看同一条规则：主会话自己还挂着某条未归档会话时，挂在它下面的关联不算。
 * 所以互挂两边都不认，C→B→A 只认 B→A，和到达顺序无关。主会话归档或不在本环境时同样当普通会话。
 */
function resolveLinks<T extends Linkable>(threads: readonly T[]): ResearchLinks<T> {
  const links = new Map<string, T>();
  const mounted = new Set<string>();
  const followed = new Set<string>();
  occupiedByLinks.set(links, { mounted, followed });
  const tagged: { readonly key: string; readonly thread: T; readonly tag: string }[] = [];
  for (const thread of threads) {
    // 换主会话时先加新的，再删旧的。
    const tag = researchTagOf(thread);
    if (tag !== null && canLink(thread)) tagged.push({ key: keyOf(thread), thread, tag });
  }
  if (tagged.length === 0) return links;
  const liveByTag = new Map<string, T>();
  for (const thread of threads) {
    if (thread.archivedAt === null) {
      liveByTag.set(`${thread.environmentId}:${researchTagFor(thread.id)}`, thread);
    }
  }
  const found: { readonly key: string; readonly main: T }[] = [];
  for (const { key, thread, tag } of tagged) {
    const main = liveByTag.get(`${thread.environmentId}:${tag}`);
    if (main === undefined) continue;
    mounted.add(key);
    followed.add(keyOf(main));
    found.push({ key, main });
  }
  for (const { key, main } of found) {
    if (canLink(main) && !mounted.has(keyOf(main))) links.set(key, main);
  }
  return links;
}

/** 互挂和多层挂载虽不显示为有效关联，也要先解除才能新建子会话。 */
export function hasResearchParent<T extends Linkable>(
  links: ResearchLinks<T>,
  key: string,
): boolean {
  return occupiedByLinks.get(links)?.mounted.has(key) ?? links.has(key);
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

type Mountable = Pick<EnvironmentThreadShell, "environmentId" | "id">;

/** 把子会话放到各自的主会话后面，其余行和同一主会话下的子会话保持原序。 */
export function placeMountedRows<T extends Mountable>(
  rows: readonly T[],
  parents: ReadonlyMap<string, string>,
): readonly T[] {
  const listed = new Set(rows.map(keyOf));
  const children = new Map<string, T[]>();
  for (const row of rows) {
    const parent = parents.get(keyOf(row));
    if (parent === undefined || !listed.has(parent)) continue;
    const siblings = children.get(parent) ?? [];
    siblings.push(row);
    children.set(parent, siblings);
  }
  if (children.size === 0) return rows;
  return rows.flatMap((row) => {
    const id = keyOf(row);
    const parent = parents.get(id);
    return parent !== undefined && listed.has(parent) ? [] : [row, ...(children.get(id) ?? [])];
  });
}

/** 一次只排一个已筛选、已分页的分区。只移动本组的子会话，组主保留首位。 */
export function researchMountOrder(
  rows: readonly EnvironmentThreadShell[],
  links: ResearchLinks<EnvironmentThreadShell>,
) {
  const parents = new Map<string, string>();
  if (links.size === 0) return { ordered: rows, parents };
  const groups = new Map(rows.map((row) => [keyOf(row), row.group?.id]));
  for (const row of rows) {
    if (!row.group || isThreadGroupLead(row)) continue;
    const main = links.get(keyOf(row));
    if (main && groups.get(keyOf(main)) === row.group.id) parents.set(keyOf(row), keyOf(main));
  }
  return { ordered: placeMountedRows(rows, parents), parents };
}

/** 主会话是 `start`，连上的子会话是 `through`，最后一条是 `end`。 */
export type MountLine = "start" | "through" | "end";

/**
 * 按收拢后的实际显示行画线。组头、分区头、收起的行传 null，不能跨过去画线。
 * `section` 是行画在哪个分区，置顶组带上去的未置顶组员也算置顶区。
 */
export function researchMountLines<
  R extends {
    readonly thread: Pick<EnvironmentThreadShell, "environmentId" | "group" | "id">;
    readonly mountedUnder?: Pick<EnvironmentThreadShell, "environmentId" | "id"> | undefined;
    readonly section?: string | undefined;
  },
>(rows: ReadonlyArray<R | null>): ReadonlyMap<R, MountLine> {
  const lines = new Map<R, MountLine>();
  let main: R | null = null;
  let last: R | null = null;
  for (const row of rows) {
    const groupId = row?.thread.group?.id;
    if (row === null || groupId === undefined) {
      main = last = null;
    } else if (row.mountedUnder === undefined) {
      main = last = row;
    } else if (
      main !== null &&
      last !== null &&
      row.section === main.section &&
      row.thread.environmentId === main.thread.environmentId &&
      groupId === main.thread.group?.id &&
      keyOf(row.mountedUnder) === keyOf(main.thread)
    ) {
      lines.set(last, last === main ? "start" : "through");
      lines.set(row, "end");
      last = row;
    } else {
      main = last = null;
    }
  }
  return lines;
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
  if (hasResearchParent(links, mainKey)) return "main-is-child";
  if (occupiedByLinks.get(links)?.followed.has(childKey)) return "has-children";
  const current = links.get(childKey);
  return current !== undefined && keyOf(current) === mainKey ? "linked" : null;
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
