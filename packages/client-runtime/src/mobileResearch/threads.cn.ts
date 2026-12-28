// fork: 研究子会话在移动端的规则。apps/mobile 和 apps/mobile-nitro 共用，所以不碰 React 和各端的状态。
import type { ComposerContextRecord } from "@t3tools/contracts/composerContext";
import { isRuntimeModeAbove, type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  formatComposerContextReference,
  threadContextRecordForDraft,
} from "@t3tools/shared/composerContextReferences";

import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import { threadKey } from "../state/entities.ts";
import { threadRuntimeIsActive, type EnvironmentThreadShell } from "../state/models.ts";
import {
  createResearchNester,
  hasResearchContent,
  leaksCompanyData,
  researchChildren,
  researchLinkProblem,
  researchLinks,
  researchTagsOf,
} from "../state/researchThreads.cn.ts";
import {
  threadGroupCollapsed,
  threadGroupPullRequestCount,
  threadGroupRows,
} from "../state/threadGroups.ts";
import {
  buildThreadListRowItems,
  filterVisibleThreadListThreads,
  type ProjectFolderDot,
  resolveProjectFolderDot,
  resolveThreadListWokeAt,
  type ThreadListGroupHeadingPlacement,
  type ThreadListPendingTask,
  type ThreadListRowItem,
  threadListRowsAreEqual,
  type ThreadListThreadRow,
} from "../state/threadList.ts";
import type { ResearchCopy } from "./copy.cn.ts";

export type Thread = EnvironmentThreadShell;
export type ThreadRef = Parameters<typeof scopedThreadKey>[0];

export const refOf = (thread: Pick<Thread, "environmentId" | "id">): ThreadRef =>
  scopeThreadRef(thread.environmentId, thread.id);
export const keyOf = (thread: Pick<Thread, "environmentId" | "id">) =>
  scopedThreadKey(refOf(thread));

export type ResearchAction =
  | "inherit"
  | "brief"
  | "blank"
  | "add"
  | "attach"
  | "summary"
  | "open-main"
  | "unlink";

/** 哪种关联弹窗，以及从哪条会话打开。 */
export interface ResearchRequest {
  readonly kind: "add" | "attach" | "summary";
  readonly threadRef: ThreadRef;
}

const MENU_ID = "research:";
export const RESEARCH_MENU_IMAGE = "bubble.left.and.bubble.right";

export interface ResearchMenuItem {
  readonly id: string;
  readonly action: ResearchAction;
  readonly title: string;
  readonly image: string;
  readonly disabled: boolean;
}

const ACTIONS: ReadonlySet<string> = new Set<ResearchAction>([
  "inherit",
  "brief",
  "blank",
  "add",
  "attach",
  "summary",
  "open-main",
  "unlink",
]);

export function researchActionOf(menuId: string): ResearchAction | null {
  const action = menuId.startsWith(MENU_ID) ? menuId.slice(MENU_ID.length) : "";
  return ACTIONS.has(action) ? (action as ResearchAction) : null;
}

/** 主会话（名下有列得出来的研究线）、研究线、主会话已被隐藏的研究线，或自己就被隐藏的会话。 */
export type ResearchRole = "main" | "child" | "child-of-hidden" | "hidden";

/** 关联按全部会话判断；`listed` 之外的不提示，也不算主会话名下有研究线。 */
export function researchRoles(
  threads: readonly Thread[],
  listed: readonly Thread[],
): ReadonlyMap<string, ResearchRole> {
  const roles = new Map<string, ResearchRole>();
  const links = researchLinks(threads);
  if (links.size === 0 && threads.length === listed.length) return roles;
  const shown = new Set(listed.map(keyOf));
  for (const [childKey, main] of links) {
    const mainKey = keyOf(main);
    roles.set(childKey, shown.has(mainKey) ? "child" : "child-of-hidden");
    if (shown.has(childKey)) roles.set(mainKey, "main");
  }
  for (const thread of threads) {
    const key = keyOf(thread);
    if (!shown.has(key)) roles.set(key, "hidden");
  }
  return roles;
}

/** 主会话的菜单能新建、关联和汇总；研究线的菜单只有回到主会话和换、解关联。 */
export function researchMenu(
  thread: Thread,
  role: ResearchRole | undefined,
  copy: ResearchCopy,
): ResearchMenuItem[] {
  if (role === "hidden" || filterVisibleThreadListThreads([thread]).length === 0) return [];
  const item = (action: ResearchAction, title: string, image: string, disabled = false) => ({
    id: `${MENU_ID}${action}`,
    action,
    title,
    image,
    disabled,
  });
  const attach = item("attach", copy.attach, "link");
  if (role === "child" || role === "child-of-hidden") {
    return [
      ...(role === "child" ? [item("open-main", copy.openMain, "arrow.uturn.backward")] : []),
      attach,
      item("unlink", copy.unlink, "minus"),
    ];
  }
  const unfinished = thread.latestRun === null;
  return [
    item("inherit", copy.createInherit, "arrow.triangle.branch", unfinished),
    item("brief", copy.createBrief, "text.bubble", unfinished),
    item("blank", copy.createBlank, "square.and.pencil"),
    item("add", copy.addExisting, "plus"),
    role === "main" ? item("summary", copy.summarize, "text.alignleft") : attach,
  ];
}

/** 能不能在它下面新建子会话：和菜单里有没有「新建」是同一个判断。 */
export const canHostResearch = (
  thread: Thread,
  role: ResearchRole | undefined,
  copy: ResearchCopy,
) => researchMenu(thread, role, copy).some((item) => item.action === "blank");

/** `hidden` 是服务端按标签隐藏的会话，用 `threadKey` 编的号，和 `keyOf` 的不一样。 */
export const withoutResearchHidden = (threads: readonly Thread[], hidden: ReadonlySet<string>) =>
  hidden.size === 0 ? threads : threads.filter((thread) => !hidden.has(threadKey(refOf(thread))));

const NONE: ReadonlySet<string> = new Set();
const NO_LINKS: ReadonlyMap<string, Thread> = new Map();

/** 整个分区里折进主会话的研究线。排序时要跳过它们，不然“上移”会先越过一条看不见的行。 */
export function nestedResearch(
  threads: readonly Thread[],
  now: string,
  linkable: readonly Thread[] = threads,
) {
  return createResearchNester<Thread>()({
    links: researchLinks(linkable),
    threads,
    delegatedUnderParent: NONE,
    scopedProjectKeys: null,
    now,
  });
}

/** 列表每次重算共用一个，没变的研究线才沿用原来的数组。 */
export function createResearchListNester() {
  const nest = createResearchNester<Thread>();
  return (input: {
    readonly threads: readonly Thread[];
    /** 能当研究线或主会话的；列表还显示着服务端隐藏的会话时，比 `threads` 少。 */
    readonly linkable?: readonly Thread[];
    readonly projectRefs:
      | readonly { readonly environmentId: string; readonly projectId: string }[]
      | null
      | undefined;
    /** 搜索结果是平铺的，研究线要能单独搜到。 */
    readonly searching: boolean;
    readonly openThreadKey: string | null;
    readonly now: string;
  }) => {
    const { childrenByMain, underParent } = nest({
      links: input.searching ? NO_LINKS : researchLinks(input.linkable ?? input.threads),
      threads: input.threads,
      delegatedUnderParent: NONE,
      scopedProjectKeys: input.projectRefs
        ? new Set(input.projectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`))
        : null,
      now: input.now,
    });
    let openRowKey = input.openThreadKey;
    for (const [mainKey, children] of childrenByMain) {
      if (children.some((child) => keyOf(child) === input.openThreadKey)) openRowKey = mainKey;
    }
    // 打开的研究线算作主会话那一行，收起的分区才会留着它。
    return { childrenByMain, delegatedUnderParent: underParent, openRowKey };
  };
}

/**
 * 折进主会话的研究线不再单独成行，分组标题就数不到它们，整组操作会漏掉。这里按研究线自己的分组、
 * 机器和是否搞定，各补进一个标题：主会话可能在别的组，或还没搞定。同组有几个标题时跟主会话走。
 */
export function withResearchGroupMembers(
  placements: readonly ThreadListGroupHeadingPlacement[] | undefined,
  childrenByMain: ReadonlyMap<string, readonly Thread[]>,
  threads: readonly Thread[],
): readonly ThreadListGroupHeadingPlacement[] {
  if (!placements || childrenByMain.size === 0) return placements ?? [];
  const added = new Map<ThreadListGroupHeadingPlacement, Map<string, string[]>>();
  for (const [mainKey, children] of childrenByMain) {
    for (const child of children) {
      const settled = child.settledOverride === "settled";
      const fits = placements.filter(
        ({ heading }) =>
          heading.group.id === child.group?.id &&
          heading.environmentIds.includes(child.environmentId) &&
          (heading.section === "settled") === settled &&
          heading.section !== "snoozed",
      );
      const placement = fits.find(({ heading }) => heading.threadKeys.includes(mainKey)) ?? fits[0];
      if (!placement) continue;
      const byMain = added.get(placement) ?? new Map<string, string[]>();
      added.set(placement, byMain.set(mainKey, [...(byMain.get(mainKey) ?? []), keyOf(child)]));
    }
  }
  if (added.size === 0) return placements;
  const byKey = new Map(threads.map((thread) => [keyOf(thread), thread]));
  return placements.map((placement) => {
    const { heading } = placement;
    const byMain = added.get(placement);
    if (!byMain) return placement;
    // 主会话也在这个标题下时紧跟着它，置顶整组才保持原来的顺序。
    const listed = new Set(heading.threadKeys);
    const threadKeys = [
      ...heading.threadKeys.flatMap((key) => [key, ...(byMain.get(key) ?? [])]),
      ...[...byMain].flatMap(([mainKey, keys]) => (listed.has(mainKey) ? [] : keys)),
    ];
    const members = threadKeys.flatMap((key) => byKey.get(key) ?? []);
    return {
      ...placement,
      heading: {
        ...heading,
        threadKeys,
        count: threadKeys.length,
        dot: heading.collapsed ? resolveProjectFolderDot(members) : null,
        pullRequestCount: threadGroupPullRequestCount(members),
      },
    };
  });
}

export interface ResearchHeadingRow {
  readonly type: "list-research";
  readonly key: string;
  readonly main: Thread;
  readonly count: number;
  readonly collapsed: boolean;
  /** 收起时研究线里最要紧的状态。 */
  readonly dot: ProjectFolderDot | null;
}

/** `nested` 的行画在主会话下面，多缩进一级。 */
export type ResearchThreadRow = ThreadListThreadRow & { readonly nested?: true };

export type WithResearchRows<Row> =
  | Exclude<Row, ThreadListThreadRow>
  | ResearchThreadRow
  | ResearchHeadingRow;

/** 和会话分组存在同一份“点过折叠”的偏好里。 */
export const researchCollapseId = (mainKey: string) => `${MENU_ID}${mainKey}`;

type RowInput = Parameters<typeof buildThreadListRowItems>[0];
type RowText = Pick<RowInput, "queuedThreadKeys"> &
  Required<Pick<RowInput, "resolve">> & { readonly now: string };

function researchThreadRows(
  main: Thread,
  children: readonly Thread[],
  shown: readonly Thread[],
  openThreadKey: string | null,
  text: RowText,
): ResearchThreadRow[] {
  // 借用分组行的紧凑样式：只写出和主会话不同的模型、项目和拉取请求。
  const group = { id: researchCollapseId(keyOf(main)), name: "research" };
  const [outline] = threadGroupRows(
    [main, ...children].map((thread) => ({ ...thread, group })),
    new Map(),
  ).values();
  const active = children.some((child) => keyOf(child) === openThreadKey);
  const rows = buildThreadListRowItems({
    items: shown.map((thread, index) => {
      const settled = thread.settledOverride === "settled";
      return {
        thread,
        outline: { heading: null, differences: outline!.differences, color: undefined },
        ...(index === shown.length - 1 ? { groupEnd: true } : {}),
        ...(active ? { groupActive: true } : {}),
        variant: settled ? "slim" : "card",
        snoozed: false,
        pinned: !settled && thread.pinnedAt != null,
        wokeAt: settled ? null : resolveThreadListWokeAt(thread, { now: text.now }),
        isLast: false,
      };
    }),
    pendingTasks: [],
    ...(text.queuedThreadKeys && { queuedThreadKeys: text.queuedThreadKeys }),
    resolve: text.resolve,
  });
  return rows.flatMap((row) =>
    row.type === "list-thread"
      ? [{ ...row, nested: true as const, showTrailingDivider: false }]
      : [],
  );
}

/** 在每条主会话的行后面接上它的研究线：一行标题，展开时再加每条线自己的行。 */
export function withResearchRows<P extends ThreadListPendingTask>(
  rows: readonly ThreadListRowItem<P>[],
  input: RowText & {
    readonly childrenByMain: ReadonlyMap<string, readonly Thread[]>;
    readonly toggledGroupKeys: ReadonlySet<string> | undefined;
    readonly openThreadKey: string | null;
  },
): WithResearchRows<ThreadListRowItem<P>>[] {
  if (input.childrenByMain.size === 0) return [...rows];
  return rows.flatMap((row): WithResearchRows<ThreadListRowItem<P>>[] => {
    if (row.type !== "list-thread") return [row];
    const main = row.item.thread;
    const mainKey = keyOf(main);
    const children = input.childrenByMain.get(mainKey);
    if (children === undefined) return [row];
    const collapsed = threadGroupCollapsed(
      "active",
      researchCollapseId(mainKey),
      input.toggledGroupKeys,
    );
    // 收起后仍留着正在看的那条，和会话分组一致。
    const shown = collapsed
      ? children.filter((child) => keyOf(child) === input.openThreadKey)
      : children;
    const listed = researchThreadRows(main, children, shown, input.openThreadKey, input);
    const last = listed.at(-1);
    if (last) {
      // 分隔线原本在主会话下面，挪到最后一条研究线下面。
      const inGroup = row.item.outline !== undefined && row.item.groupEnd !== true;
      listed[listed.length - 1] = {
        ...last,
        showTrailingDivider: row.showTrailingDivider && !inGroup,
      };
    }
    return [
      { ...row, showTrailingDivider: false },
      {
        type: "list-research",
        key: `list-research:${mainKey}`,
        main,
        count: children.length,
        collapsed,
        dot: collapsed ? resolveProjectFolderDot(children) : null,
      },
      ...listed,
    ];
  });
}

export const researchHeadingsAreEqual = (left: ResearchHeadingRow, right: ResearchHeadingRow) =>
  left.key === right.key &&
  left.main.title === right.main.title &&
  left.count === right.count &&
  left.collapsed === right.collapsed &&
  left.dot === right.dot;

export function researchRowsAreEqual<P extends ThreadListPendingTask>(
  left: WithResearchRows<ThreadListRowItem<P>>,
  right: WithResearchRows<ThreadListRowItem<P>>,
): boolean {
  if (left.type === "list-research" || right.type === "list-research") {
    return left.type === right.type && researchHeadingsAreEqual(left as never, right as never);
  }
  if (left.type === "list-thread" && right.type === "list-thread" && left.nested !== right.nested) {
    return false;
  }
  return threadListRowsAreEqual<P>(left, right);
}

const MAX_CANDIDATES = 100;

/** `listed` 是当前还列得出来的会话；关联关系按全部会话算，藏起来的主会话也占着它的研究线。 */
function researchCandidates(input: {
  readonly kind: "add" | "attach";
  readonly thread: Thread;
  readonly threads: readonly Thread[];
  readonly listed: readonly Thread[];
  readonly query: string;
}): Thread[] {
  const { kind, thread } = input;
  const links = researchLinks(input.threads);
  const words = input.query.trim().toLowerCase().split(/\s+/);
  return input.listed
    .filter(
      (candidate) =>
        (kind === "add"
          ? researchLinkProblem(links, candidate, thread)
          : researchLinkProblem(links, thread, candidate)) === null &&
        words.every((word) => candidate.title.toLowerCase().includes(word)),
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, MAX_CANDIDATES);
}

export interface ResearchSheetRow {
  readonly key: string;
  readonly thread: Thread;
  readonly note: string | null;
  readonly checked: boolean;
  readonly disabled: boolean;
}

/** 打开汇总时先勾上此刻列得出来、已有内容的研究线。之后才冒出来的不会混进去。 */
export function initialResearchPicks(
  request: ResearchRequest,
  threads: readonly Thread[],
  listed: readonly Thread[],
): ReadonlySet<string> {
  const main = listed.find((thread) => keyOf(thread) === scopedThreadKey(request.threadRef));
  if (request.kind !== "summary" || main === undefined) return new Set();
  return new Set(
    researchChildren(listed, researchLinks(threads), main)
      .filter((child) => hasResearchContent(child) && !leaksCompanyData(child, main))
      .map(keyOf),
  );
}

/** 弹窗里要画的内容；会话已经列不出来时为 null。 */
export function researchSheet(input: {
  readonly request: ResearchRequest;
  readonly threads: readonly Thread[];
  readonly listed: readonly Thread[];
  readonly query: string;
  readonly picked: ReadonlySet<string>;
  readonly copy: ResearchCopy;
}): {
  readonly title: string;
  readonly description: string;
  readonly submit: string | null;
  readonly rows: readonly ResearchSheetRow[];
} | null {
  const { request, threads, listed, picked, copy } = input;
  const { kind } = request;
  const thread = listed.find(
    (candidate) => keyOf(candidate) === scopedThreadKey(request.threadRef),
  );
  if (thread === undefined) return null;
  if (kind === "summary") {
    return {
      title: copy.summaryTitle,
      description: copy.summaryDescription,
      submit: copy.summarySubmit,
      rows: researchChildren(listed, researchLinks(threads), thread).map((child) => {
        const key = keyOf(child);
        const empty = !hasResearchContent(child);
        const disabled = empty || leaksCompanyData(child, thread);
        const note = empty
          ? copy.summaryEmpty
          : disabled
            ? copy.summaryProtected
            : threadRuntimeIsActive(child.runtime)
              ? copy.summaryRunning
              : null;
        return { key, thread: child, note, checked: !disabled && picked.has(key), disabled };
      }),
    };
  }
  const rows = researchCandidates({ kind, thread, threads, listed, query: input.query }).map(
    (candidate) => {
      const key = keyOf(candidate);
      return { key, thread: candidate, note: null, checked: picked.has(key), disabled: false };
    },
  );
  return kind === "add"
    ? {
        title: copy.pickChildrenTitle,
        description: copy.pickChildrenDescription(thread.title),
        submit: copy.link,
        rows,
      }
    : { title: copy.pickMainTitle, description: copy.pickMainDescription, submit: null, rows };
}

export interface ResearchSource {
  readonly ref: ThreadRef;
  readonly title: string;
}

type ThreadRecord = ReturnType<typeof threadContextRecordForDraft>;

/** 每条会话一个引用编号：草稿里已有的沿用，被别的机器上同 ID 的会话占着时另起一个。 */
export function researchRecords(
  existing: readonly ComposerContextRecord[],
  sources: readonly ResearchSource[],
  newId: () => string,
): ThreadRecord[] {
  const records: ThreadRecord[] = [];
  for (const { ref, title } of sources) {
    records.push(threadContextRecordForDraft(ref, title, [...existing, ...records], newId));
  }
  return records;
}

export const researchReferences = (records: readonly ThreadRecord[]) =>
  records.map(formatComposerContextReference);

/** 接在草稿后面要加的那段；草稿原文一个字不动，已经加过同一段时返回 null。 */
export function researchDraftAddition(draft: string, block: string): string | null {
  if (draft.includes(block.trimEnd())) return null;
  const gap = draft === "" || draft.endsWith("\n\n") ? "" : draft.endsWith("\n") ? "\n" : "\n\n";
  return `${gap}${block}`;
}

/**
 * 手机不提供计划模式，普通会话发送时一律按执行模式。研究线和用来汇总的主会话例外：
 * 本来就在计划模式的，要留在计划模式。
 */
export const keepsResearchPlanMode = (thread: Thread, threads: readonly Thread[]) =>
  thread.interactionMode === "plan" &&
  (researchTagsOf(thread).length > 0 ||
    Array.from(researchLinks(threads).values(), keyOf).includes(keyOf(thread)));

/** 输入框里选了还没发出去的权限只能收紧：比服务器宽的可能是旧选择，不采用。 */
export const strictestRuntimeMode = (saved: RuntimeMode, picked: RuntimeMode | undefined) =>
  picked !== undefined && isRuntimeModeAbove(saved, picked) ? picked : saved;
