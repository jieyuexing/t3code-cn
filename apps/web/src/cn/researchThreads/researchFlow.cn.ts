import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  type EnvironmentThreadShell,
  threadRuntimeIsActive,
} from "@t3tools/client-runtime/state/models";
import {
  type CreateResearchThreadInput,
  isResearchThreadReady,
  leaksCompanyData,
  type ResearchBrief,
  researchLinkProblem,
  hasResearchParent,
  researchLinks,
  researchSummarySources,
  researchTagChanges,
  researchTagFor,
  researchTagOf,
  watchResearchLinks,
} from "@t3tools/client-runtime/state/research-threads";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { CommandId, type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { isRuntimeModeAbove, type RuntimeMode } from "@t3tools/contracts/providerPolicy";

import { newThreadId, randomUUID } from "~/lib/utils";

import type { ResearchCopy } from "./copy.cn";
import { draftResearchBrief, draftResearchSummary } from "./researchDraft.cn";

export type Thread = EnvironmentThreadShell;
export type Failure = Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>;
type Command<Input, A = unknown> = (value: {
  readonly environmentId: EnvironmentId;
  readonly input: Input;
}) => Promise<AtomCommandResult<A, unknown>>;

/** 每次都读此刻的状态：等待期间别的设备可能改了、隐藏了或收紧了权限。 */
export interface ResearchHost {
  readonly copy: ResearchCopy;
  /** 全部会话，用来判断关联。 */
  readonly threads: () => readonly Thread[];
  readonly visible: () => readonly Thread[];
  readonly canOperate: (environmentId: EnvironmentId) => boolean;
  /** 用户在输入框里选了、还没随消息发出去的权限。 */
  readonly draftRuntimeMode: (ref: ScopedThreadRef) => RuntimeMode | null;
  readonly readBrief: Command<{ readonly threadId: ThreadId }, ResearchBrief>;
  readonly createResearch: Command<CreateResearchThreadInput>;
  readonly setTag: Command<{
    readonly threadId: ThreadId;
    readonly tag: string;
    readonly tagged: boolean;
  }>;
  /** 等会话到达并满足 `ready`；超时返回 false。 */
  readonly waitForThread: (
    ref: ScopedThreadRef,
    ready: (thread: Thread) => boolean,
  ) => Promise<boolean>;
  readonly fail: (title: string, failure?: Failure, hint?: string) => void;
  readonly created: (target: ScopedThreadRef | null, mainKey: string) => void;
  readonly linked: (title: string, mainKey: string | null, undo: () => Promise<void>) => void;
}

export const refOf = (thread: Thread) => scopeThreadRef(thread.environmentId, thread.id);
export const keyOf = (thread: Thread) => scopedThreadKey(refOf(thread));

const find = (threads: readonly Thread[], ref: ScopedThreadRef) =>
  threads.find(
    (thread) => thread.id === ref.threadId && thread.environmentId === ref.environmentId,
  );

/** 此刻还能当主会话的那条：看得见、没归档，也没被挂到别人下面。 */
function liveMain(host: ResearchHost, ref: ScopedThreadRef): Thread | undefined {
  const main = find(host.visible(), ref);
  return main !== undefined &&
    main.archivedAt === null &&
    isListedThreadLineage(main.lineage) &&
    !hasResearchParent(researchLinks(host.threads()), keyOf(main))
    ? main
    : undefined;
}

export async function createResearch(
  host: ResearchHost,
  mainRef: ScopedThreadRef,
  start: "inherit" | "brief" | "blank",
) {
  const { copy } = host;
  const { environmentId } = mainRef;
  const gone = () => host.fail(copy.createFailed, undefined, copy.listChanged);
  if (!host.canOperate(environmentId))
    return host.fail(copy.createFailed, undefined, copy.notPermitted);
  if (!liveMain(host, mainRef)) return gone();
  const brief =
    start === "brief"
      ? await host.readBrief({ environmentId, input: { threadId: mainRef.threadId } })
      : null;
  if (brief?._tag === "Failure") return host.fail(copy.createFailed, brief);
  // 摘录读的是此刻的内容，权限模式和保护标记也取此刻的。
  const main = liveMain(host, mainRef);
  if (!main) return gone();
  if (!host.canOperate(environmentId))
    return host.fail(copy.createFailed, undefined, copy.notPermitted);
  // 输入框里没发出去的选择只能收紧：旧草稿不能盖掉服务器刚收紧的权限。
  const chosen = host.draftRuntimeMode(mainRef);
  const stricter = chosen !== null && isRuntimeModeAbove(main.runtimeMode, chosen) ? chosen : null;
  const targetThreadId = newThreadId();
  const inherited: CreateResearchThreadInput["main"] = {
    id: main.id,
    projectId: main.projectId,
    modelSelection: main.modelSelection,
    runtimeMode: stricter ?? main.runtimeMode,
    interactionMode: main.interactionMode,
    branch: main.branch,
    worktreePath: main.worktreePath,
    toolOverrides: main.source.toolOverrides,
    group: main.group,
    tags: main.source.tags ?? [],
  };
  const created = await host.createResearch({
    environmentId,
    input: {
      commandId: CommandId.make(randomUUID()),
      targetThreadId,
      start: start === "inherit" ? "inherit" : "blank",
      ...(stricter === null ? {} : { runtimeModeOverride: stricter }),
      main: inherited,
    },
  });
  if (created._tag === "Failure") {
    const hint = start === "inherit" ? copy.nothingToInherit : undefined;
    return host.fail(copy.createFailed, created, hint);
  }
  const target = scopeThreadRef(environmentId, targetThreadId);
  const mainKey = scopedThreadKey(mainRef);
  const ready = (thread: Thread) => isResearchThreadReady(thread, inherited);
  if (!(await host.waitForThread(target, ready))) return host.created(null, mainKey);
  // 同步期间可能撤权、隐藏会话或变更关联。写草稿和自动打开前都以当前状态为准。
  if (!host.canOperate(environmentId)) {
    return host.fail(copy.openSkipped, undefined, copy.notPermitted);
  }
  const latest = liveMain(host, mainRef);
  const child = find(host.visible(), target);
  if (!latest || !child || child.archivedAt !== null || !ready(child)) {
    return host.fail(copy.openSkipped, undefined, copy.listChanged);
  }
  if (brief) {
    if (leaksCompanyData(latest, child)) {
      host.fail(copy.briefSkipped, undefined, copy.briefMainChanged);
    } else if (
      !draftResearchBrief(target, { ref: mainRef, title: latest.title }, brief.value, copy)
    ) {
      host.fail(copy.briefSkipped, undefined, copy.draftFull);
    }
  }
  host.created(target, mainKey);
}

/** 按顺序写标签。中途失败就停，已写的部分仍是一个有效关联。 */
async function writeTag(host: ResearchHost, child: Thread, tag: string | null) {
  for (const change of researchTagChanges(child, tag)) {
    const result = await host.setTag({
      environmentId: child.environmentId,
      input: { threadId: child.id, ...change },
    });
    if (result._tag === "Failure") {
      host.fail(host.copy.linkFailed, result);
      return false;
    }
  }
  return true;
}

interface LinkChange {
  readonly ref: ScopedThreadRef;
  readonly before: string | null;
  readonly after: string | null;
}

/** 只撤本次写下的关联；别的设备之后又改过的，留着新的。 */
async function undoLinks(host: ResearchHost, changes: readonly LinkChange[]) {
  const { copy } = host;
  let changed = false;
  for (const { ref, before, after } of changes) {
    const threads = host.threads();
    const child = find(after === null ? threads : host.visible(), ref);
    const main =
      before === null
        ? undefined
        : threads.find(
            (thread) =>
              thread.environmentId === ref.environmentId && researchTagFor(thread.id) === before,
          );
    if (
      !child ||
      researchTagOf(child) !== after ||
      (main && researchLinkProblem(researchLinks(threads), child, main) !== null)
    ) {
      changed = true;
      continue;
    }
    if (!(await writeTag(host, child, before))) return;
  }
  if (changed) host.fail(copy.undoFailed, undefined, copy.undoChanged);
}

/** 挂到 `mainRef` 下；`null` 是解除关联。每条写入前都重新确认两端还看得见、还能挂。 */
export async function linkResearch(
  host: ResearchHost,
  children: readonly ScopedThreadRef[],
  mainRef: ScopedThreadRef | null,
) {
  const { copy } = host;
  const done: LinkChange[] = [];
  let title = "";
  let changed = children.length === 0;
  const untouched = watchResearchLinks(host.threads(), children);
  for (const ref of children) {
    const threads = host.threads();
    const shown = mainRef ? host.visible() : threads;
    const main = mainRef && find(shown, mainRef);
    if (mainRef && !main) {
      changed = true;
      break;
    }
    const child = find(shown, ref);
    if (!child || !untouched(child)) {
      changed = true;
      continue;
    }
    const problem = main && researchLinkProblem(researchLinks(threads), child, main);
    if (problem) {
      host.fail(copy.linkFailed, undefined, `${child.title}\n${copy.problems[problem]}`);
      continue;
    }
    if (main) title = main.title;
    const change = {
      ref,
      before: researchTagOf(child),
      after: main ? researchTagFor(main.id) : null,
    };
    if (!(await writeTag(host, child, change.after))) break;
    done.push(change);
  }
  if (changed) host.fail(copy.linkFailed, undefined, copy.listChanged);
  if (done.length === 0) return;
  host.linked(
    mainRef === null
      ? copy.unlinked
      : done.length === 1
        ? copy.linkedTo(title)
        : copy.linkedCount(done.length, title),
    mainRef && scopedThreadKey(mainRef),
    () => undoLinks(host, done),
  );
}

/** 把勾选的研究线写进主会话草稿。写不了时说明原因并返回 false，草稿不变。 */
export function summarizeResearch(
  host: ResearchHost,
  mainRef: ScopedThreadRef,
  picked: ReadonlySet<string>,
): boolean {
  const { copy } = host;
  if (!host.canOperate(mainRef.environmentId)) {
    host.fail(copy.summaryFailed, undefined, copy.notPermitted);
    return false;
  }
  const main = liveMain(host, mainRef);
  const sources = main
    ? researchSummarySources(host.visible(), researchLinks(host.threads()), main, picked)
    : [];
  const refused =
    !main || sources.length === 0
      ? copy.listChanged
      : sources.some((source) => leaksCompanyData(source, main))
        ? copy.summaryProtected
        : draftResearchSummary(
              mainRef,
              sources.map((source) => ({
                ref: refOf(source),
                title: source.title,
                running: threadRuntimeIsActive(source.runtime),
              })),
              copy,
            )
          ? null
          : copy.draftFull;
  if (refused !== null) host.fail(copy.summaryFailed, undefined, refused);
  return refused === null;
}
