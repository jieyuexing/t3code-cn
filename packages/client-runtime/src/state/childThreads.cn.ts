import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  isProviderNativeSubagentThread,
  ORCHESTRATION_V2_BACKGROUND_WORK_RUNNING_CODE,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { msg, type M } from "gt-i18n";

import { deadlineStore } from "../clock.ts";
import { scopedThreadKey } from "../environment/scoped.ts";
import { arrayElementsEqual, parseThreadKey, threadKey } from "./entities.ts";
import {
  presentThreadShell,
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "./models.ts";
import { leaksCompanyData, researchChildren, researchLinks } from "./researchThreads.cn.ts";
import { isAnsweringChildQuestion } from "./threadShell.ts";
import { hasUnseenPermissionDenial, hasUnseenRunFailure } from "./threadSettled.ts";
import { waitsOnlyOnUserAction } from "./threadStatus.ts";
import type { OverviewSubagentStopTarget, ThreadSubagentOverviewRow } from "./threadSubagents.ts";
import { shellPendingBackgroundTasks } from "./threadExecution.ts";

export function visibleMountedChildren(
  ref: ScopedThreadRef,
  threads: readonly EnvironmentThreadShell[],
  visible: readonly EnvironmentThreadShell[],
) {
  const owner = visible.find(
    (thread) => thread.environmentId === ref.environmentId && thread.id === ref.threadId,
  );
  if (owner === undefined) return [];
  return researchChildren(visible, researchLinks(threads), owner);
}

export function createVisibleMountedChildrenAtom(
  threadShells: ShellListAtom,
  visibleShells: ShellListAtom,
) {
  const family = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) =>
      visibleMountedChildren(ref, get(threadShells), get(visibleShells)),
    ).pipe(Atom.withEquality(arrayElementsEqual<EnvironmentThreadShell>));
  });
  const empty = Atom.make<readonly EnvironmentThreadShell[]>([]);
  return (ref: ScopedThreadRef | null): ShellListAtom =>
    ref === null ? empty : family(threadKey(ref));
}

function childAttention(thread: EnvironmentThreadShell, resolve: M): string | null {
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") {
    return resolve(msg("Waiting for approval"));
  }
  if (thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input") {
    return resolve(msg("Waiting for your input"));
  }
  if (thread.hasActionableProposedPlan) return resolve(msg("Plan ready for review"));
  return null;
}

const waitingOnBackground = (thread: EnvironmentThreadShell) =>
  thread.blockedOnThreadWait ||
  thread.runtime?.lastErrorCode === ORCHESTRATION_V2_BACKGROUND_WORK_RUNNING_CODE;

const backgroundWaitLabel = (resolve: M) => resolve(msg("Waiting on background work"));

export function mountedChildActivity(
  thread: EnvironmentThreadShell,
  visible: readonly EnvironmentThreadShell[],
  resolve: M,
): string {
  if (thread.connectionPhase !== undefined && thread.connectionPhase !== "connected") {
    return resolve(msg("Live activity is unavailable."));
  }
  const visibleLocal = visible.filter(
    (candidate) => candidate.environmentId === thread.environmentId,
  );
  const delegated = visibleLocal.filter(
    (candidate) =>
      candidate.source.lineage.relationshipToParent === "subagent" &&
      candidate.source.lineage.sideChat !== true &&
      candidate.source.lineage.parentThreadId === thread.id &&
      candidate.archivedAt === null &&
      candidate.deletedAt === null,
  );
  const attention = childAttention(thread, resolve);
  const tasks = shellPendingBackgroundTasks(thread);
  const otherTaskIds = new Set<string>();
  if (tasks !== null) {
    const visibleIds = new Set(visibleLocal.map(({ id }) => id));
    for (const task of tasks) {
      // A child may also occur in the provider roster. Count it only by its visible shell.
      if (task.kind === "subagent" || task.parentTaskId !== undefined) continue;
      if (task.sourceThreadId !== undefined && !visibleIds.has(task.sourceThreadId)) continue;
      otherTaskIds.add(task.taskId);
    }
  }
  const count = otherTaskIds.size;
  let agents = 0;
  let waiting = 0;
  let waitingOnWork = 0;
  for (const child of delegated) {
    if (childAttention(child, resolve) !== null) {
      waiting++;
    } else if (waitingOnBackground(child)) {
      waitingOnWork++;
    } else if (!threadRuntimeIsActive(child.runtime) && child.pendingBackgroundTasks.length === 0) {
      continue;
    }
    agents++;
  }
  const status = thread.runtime?.status ?? thread.latestRun?.status;
  return [
    attention ??
      (waitingOnBackground(thread)
        ? backgroundWaitLabel(resolve)
        : status === "queued"
          ? resolve(msg("Queued"))
          : threadRuntimeIsActive(thread.runtime)
            ? resolve(msg("Running"))
            : status === "failed"
              ? resolve(msg("Last turn failed"))
              : status === "interrupted" || status === "cancelled"
                ? resolve(msg("Last turn was interrupted"))
                : null),
    agents > 0 ? resolve(msg`Visible active agents: ${{ count: agents }}`) : null,
    waiting > 0 ? resolve(msg`Agents waiting for attention: ${{ count: waiting }}`) : null,
    waitingOnWork > 0
      ? resolve(msg`Agents waiting on background work: ${{ count: waitingOnWork }}`)
      : null,
    count > 0 ? resolve(msg`Visible background tasks: ${{ count }}`) : null,
    tasks === null
      ? resolve(msg("Background task details are unavailable during this turn."))
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function completionNotice(row: ThreadSubagentOverviewRow, resolve: M): string | null {
  const task = row.rawSubagent ?? row.subagent;
  if (
    !row.active ||
    task?.origin !== "app_owned" ||
    task.completionDelivery?.state === "disposed"
  ) {
    return null;
  }
  if (task.completionWake === "always") {
    return resolve(msg("The parent receives a notice when results arrive."));
  }
  const source = row.childShell?.forkedFrom;
  // 未设回执策略且任务并非子会话的创建节点时，服务端按旁支静默续作处理。
  if (task.completionWake === undefined && source?.type === "node" && source.nodeId !== task.id) {
    return resolve(msg("Quiet follow-up. Open this child to check the result."));
  }
  if (task.completionWake === "settled_only" || source?.type === "node") {
    return resolve(
      msg("The parent waits for results in its current turn or receives a notice after it ends."),
    );
  }
  return resolve(msg("Completion notices are unknown. Check this row for updates."));
}

export function childStopScope(
  target: OverviewSubagentStopTarget,
  origin: OrchestrationV2Subagent["origin"] | undefined,
  threadStop: boolean,
  resolve: M,
): string {
  if (target.kind === "workflow") return resolve(msg("Stops the entire workflow."));
  if (target.kind === "subagent" && origin === "provider_native") {
    return resolve(msg("Stops the selected provider agent."));
  }
  return threadStop
    ? resolve(msg("Stops this child and its delegated work, and holds queued turns."))
    : resolve(msg("Interrupts the current work in this child."));
}

export function delegatedChildActivity(
  ref: ScopedThreadRef,
  row: ThreadSubagentOverviewRow,
  runs: readonly Pick<OrchestrationV2Run, "id" | "status">[],
  resolve: M,
): string {
  const agent = row.rawSubagent ?? row.subagent;
  const shell = row.childShell;
  const providerNative =
    agent?.origin === "provider_native" ||
    (shell !== null && isProviderNativeSubagentThread(shell));
  const child = shell === null ? null : presentThreadShell(ref.environmentId, shell);
  const observedBy = agent?.completionDelivery?.observedByRunId;
  const interrupted =
    observedBy != null &&
    runs.some(
      (run) =>
        run.id === observedBy &&
        (run.status === "interrupted" || run.status === "cancelled" || run.status === "failed"),
    );
  return [
    providerNative ? resolve(msg("Provider-managed · Read only")) : null,
    child === null
      ? null
      : (childAttention(child, resolve) ??
        (waitingOnBackground(child) ? backgroundWaitLabel(resolve) : null)),
    completionNotice(row, resolve),
    interrupted ? resolve(msg("Receipt interrupted. Open the child to review its result.")) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function childThreadCopy(resolve: M) {
  return {
    title: resolve(msg("Child threads")),
    mounted: resolve(msg("Directly attached")),
    mountedHelp: resolve(
      msg(
        "You direct these threads. Open the child to continue or stop it. The main thread checks updates on its next eligible turn.",
      ),
    ),
    noMounted: resolve(msg("No visible attached threads.")),
    delegated: resolve(msg("Delegated agents")),
    delegatedHelp: resolve(
      msg("The parent agent directs this work. Send follow-up instructions to the parent."),
    ),
    noDelegated: resolve(msg("No visible agent details.")),
    unavailable: resolve(msg("Child thread details are unavailable.")),
    denied: resolve(msg("This connection cannot read child threads.")),
    loading: resolve(msg("Loading child threads…")),
  };
}

const reasonOrder = {
  approval: 0,
  input: 1,
  action: 2,
  plan: 3,
  failed: 4,
  limited: 4,
  running: 5,
  preparing: 6,
  queued: 7,
  background: 8,
} as const;

type WorkReason = keyof typeof reasonOrder;
type RequestReason = "approval" | "input" | "action";
type WorkKind = "mounted" | "delegated" | "escalated";

interface DirectChildWorkItem {
  readonly key: string;
  readonly kind: WorkKind;
  readonly reason: WorkReason;
  readonly title: string;
}

interface WorkEntry extends DirectChildWorkItem {
  readonly sortAt: number;
  readonly captainGrace: boolean;
}

export interface DirectChildWorkSummary {
  readonly attention: readonly DirectChildWorkItem[];
  readonly failed: readonly DirectChildWorkItem[];
  readonly working: readonly DirectChildWorkItem[];
  readonly backgroundWait: readonly DirectChildWorkItem[];
  readonly workingCount: number;
  readonly captainNeeds: readonly EnvironmentThreadShell[];
}

const refOf = (thread: EnvironmentThreadShell): ScopedThreadRef => ({
  environmentId: thread.environmentId,
  threadId: thread.id,
});
const keyOf = (thread: EnvironmentThreadShell) => scopedThreadKey(refOf(thread));

const isConnected = (thread: Pick<EnvironmentThreadShell, "connectionPhase">) =>
  thread.connectionPhase === undefined || thread.connectionPhase === "connected";

const isLive = (thread: EnvironmentThreadShell) =>
  isConnected(thread) &&
  thread.archivedAt === null &&
  thread.deletedAt == null &&
  thread.source.deletedAt == null &&
  thread.source.handoff?.state !== "departing" &&
  thread.source.handoff?.state !== "departed";

function requestReason(thread: EnvironmentThreadShell): RequestReason | null {
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") return "approval";
  if (thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input") {
    return waitsOnlyOnUserAction(thread) ? "action" : "input";
  }
  return null;
}

function workReason(thread: EnvironmentThreadShell): WorkReason | null {
  const request = requestReason(thread);
  if (request !== null) return request;
  if (thread.hasActionableProposedPlan) return "plan";

  const status = thread.runtime?.status ?? thread.latestRun?.status;
  if (status === "failed") {
    if (thread.latestRun?.status === "failed" && !hasUnseenRunFailure(thread)) return null;
    return thread.runtime?.lastErrorClass === "usage_limit" ? "limited" : "failed";
  }
  if (
    (status === undefined || status === "completed" || status === "idle") &&
    hasUnseenPermissionDenial(thread)
  ) {
    return "action";
  }
  if (threadRuntimeIsActive(thread.runtime) || thread.remoteWorking) {
    if (waitingOnBackground(thread)) return "background";
    return status === "preparing" || status === "queued" ? status : "running";
  }
  if (status === "cancelled" || status === "interrupted" || status === "rolled_back") return null;
  const latestStatus = thread.latestRun?.status;
  if (
    latestStatus === "cancelled" ||
    latestStatus === "interrupted" ||
    latestStatus === "rolled_back"
  ) {
    return null;
  }
  return backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks) ? "background" : null;
}

function progressTitle(child: EnvironmentThreadShell, owner: EnvironmentThreadShell): string {
  if (leaksCompanyData(child, owner)) return "";
  const title = child.title.replace(/\s+/gu, " ").trim();
  const chars = Array.from(title);
  return chars.length <= 24 ? title : `${chars.slice(0, 23).join("").trimEnd()}…`;
}

function workEntry(
  child: EnvironmentThreadShell,
  owner: EnvironmentThreadShell,
  key: string,
  kind: WorkKind,
  reason: WorkReason,
): WorkEntry {
  const run = child.latestRun;
  const order = reasonOrder[reason];
  // updatedAt follows the output stream. Use the time of the request or run instead.
  const time =
    order <= reasonOrder.plan
      ? (child.pendingUserInputAt ?? run?.requestedAt)
      : order === reasonOrder.failed
        ? (run?.completedAt ?? run?.startedAt)
        : (run?.startedAt ?? run?.requestedAt);
  const request = child.source.pendingRuntimeRequest;
  return {
    key,
    kind,
    reason,
    title: progressTitle(child, owner),
    sortAt: Date.parse(time ?? child.createdAt) || 0,
    captainGrace:
      kind === "delegated" &&
      reason === "input" &&
      request?.kind === "user_input" &&
      request.userOnly !== true,
  };
}

const compareWork = (left: WorkEntry, right: WorkEntry) =>
  reasonOrder[left.reason] - reasonOrder[right.reason] ||
  right.sortAt - left.sortAt ||
  (left.key < right.key ? -1 : left.key > right.key ? 1 : 0);

function delegatedParentKey(child: EnvironmentThreadShell): string | undefined {
  if (child.lineage.sideChat === true) return undefined;
  if (child.delegatedFrom != null) return scopedThreadKey(child.delegatedFrom);
  const { relationshipToParent, parentThreadId } = child.lineage;
  if (relationshipToParent !== "subagent" || parentThreadId === null) return undefined;
  return scopedThreadKey({ environmentId: child.environmentId, threadId: parentThreadId });
}

/** 普通委派问题先由父代理处理，审批和只能由用户完成的请求照常显示。 */
export function childQuestionAnswerDeadline(
  parent: EnvironmentThreadShell["source"],
  request: EnvironmentThreadShell["source"]["pendingRuntimeRequest"],
): number | null {
  if (
    request?.kind !== "user_input" ||
    request.userOnly === true ||
    !isAnsweringChildQuestion(parent, request.createdAt)
  )
    return null;
  return DateTime.toEpochMillis(request.createdAt) + 30_000;
}

export function indexDirectChildWork(
  allThreads: readonly EnvironmentThreadShell[],
  visibleThreads: readonly EnvironmentThreadShell[],
  nowMs: number,
) {
  const visibleByKey = new Map<string, EnvironmentThreadShell>();
  for (const thread of visibleThreads) {
    if (isLive(thread)) visibleByKey.set(keyOf(thread), thread);
  }

  // 用完整列表解析一级挂载，隐藏的中间节点仍参与挂载规则。
  const mounts = researchLinks(allThreads);
  const byParentKey = new Map<string, WorkEntry[]>();
  let nextQuestionDeadline: number | null = null;
  for (const [key, child] of visibleByKey) {
    const mounted = mounts.get(key);
    const mountedKey = mounted === undefined ? undefined : keyOf(mounted);
    const delegatedKey = delegatedParentKey(child);
    if (mountedKey === undefined && delegatedKey === undefined) continue;
    const reason = workReason(child);
    if (reason === null) continue;

    const add = (parentKey: string | undefined, kind: WorkKind) => {
      if (parentKey === undefined || parentKey === key) return;
      const owner = visibleByKey.get(parentKey);
      if (owner === undefined) return;
      let displayReason = reason;
      if (!owner.captain && kind === "delegated" && reason === "input") {
        const deadline = childQuestionAnswerDeadline(
          owner.source,
          child.source.pendingRuntimeRequest,
        );
        if (deadline !== null && nowMs < deadline) {
          displayReason = "running";
          nextQuestionDeadline = Math.min(nextQuestionDeadline ?? deadline, deadline);
        }
      }
      const entry = workEntry(child, owner, key, kind, displayReason);
      const siblings = byParentKey.get(parentKey);
      if (siblings === undefined) byParentKey.set(parentKey, [entry]);
      else siblings.push(entry);
    };

    add(mountedKey, "mounted");
    if (delegatedKey !== mountedKey) add(delegatedKey, "delegated");
  }
  return { byParentKey, visibleByKey, nextQuestionDeadline };
}

export function summarizeDirectChildWork(
  index: ReturnType<typeof indexDirectChildWork>,
  ownerKey: string,
  captainCandidates: readonly EnvironmentThreadShell[] = [],
): DirectChildWorkSummary | null {
  const owner = index.visibleByKey.get(ownerKey);
  if (owner === undefined) return null;
  const direct = index.byParentKey.get(ownerKey) ?? [];
  if (direct.length === 0 && captainCandidates.length === 0) return null;

  const needs = new Map<string, { thread: EnvironmentThreadShell; reason: RequestReason }>();
  if (owner.captain) {
    for (const candidate of captainCandidates) {
      const key = keyOf(candidate);
      if (key === ownerKey) continue;
      // 候选选择器可能保留旧对象。用当前可见摘要核对请求、连接和保护标签。
      const thread = index.visibleByKey.get(key);
      if (
        thread === undefined ||
        thread.source.pendingRuntimeRequest?.id !== candidate.source.pendingRuntimeRequest?.id
      ) {
        continue;
      }
      const reason = requestReason(thread);
      if (reason !== null) needs.set(key, { thread, reason });
    }
  }

  const entries = direct.map((item): WorkEntry => {
    return owner.captain && item.captainGrace && !needs.has(item.key)
      ? { ...item, reason: "running" }
      : item;
  });
  const directKeys = new Set(direct.map((item) => item.key));
  for (const [key, { thread, reason }] of needs) {
    if (!directKeys.has(key)) entries.push(workEntry(thread, owner, key, "escalated", reason));
  }
  if (entries.length === 0) return null;
  entries.sort(compareWork);

  const attention: DirectChildWorkItem[] = [];
  const failed: DirectChildWorkItem[] = [];
  const working: DirectChildWorkItem[] = [];
  const backgroundWait: DirectChildWorkItem[] = [];
  for (const item of entries) {
    const order = reasonOrder[item.reason];
    if (order <= reasonOrder.plan) attention.push(item);
    else if (order === reasonOrder.failed) failed.push(item);
    else if (item.reason === "background") backgroundWait.push(item);
    else working.push(item);
  }
  return {
    attention,
    failed,
    working,
    backgroundWait,
    workingCount: direct.filter(({ reason }) => reasonOrder[reason] >= reasonOrder.running).length,
    captainNeeds: Array.from(needs.values(), ({ thread }) => thread),
  };
}

function sameWorkItems(
  left: readonly DirectChildWorkItem[],
  right: readonly DirectChildWorkItem[],
) {
  return (
    left.length === right.length &&
    left.every((item, i) => {
      const next = right[i]!;
      return (
        item.key === next.key &&
        item.kind === next.kind &&
        item.title === next.title &&
        item.reason === next.reason
      );
    })
  );
}

function sameWorkSummary(
  left: DirectChildWorkSummary | null,
  right: DirectChildWorkSummary | null,
) {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.workingCount === right.workingCount &&
      sameWorkItems(left.attention, right.attention) &&
      sameWorkItems(left.failed, right.failed) &&
      sameWorkItems(left.working, right.working) &&
      sameWorkItems(left.backgroundWait, right.backgroundWait) &&
      // 原生 Captain 行状态只读候选会话的标识和审批标记。
      left.captainNeeds.length === right.captainNeeds.length &&
      left.captainNeeds.every((need, i) => {
        const next = right.captainNeeds[i]!;
        return keyOf(need) === keyOf(next) && need.hasPendingApprovals === next.hasPendingApprovals;
      }))
  );
}

type ShellListAtom = Atom.Atom<readonly EnvironmentThreadShell[]>;

export function createDirectChildWorkAtom(input: {
  readonly threadShellsAtom: ShellListAtom;
  readonly visibleThreadShellsAtom: ShellListAtom;
  readonly captainRequestThreadsAtom: (ref: ScopedThreadRef) => ShellListAtom;
}) {
  const index = Atom.make((get) => {
    const all = get(input.threadShellsAtom);
    const visible = get(input.visibleThreadShellsAtom);
    // oxlint-disable-next-line effecttsgo/global-date -- atom read functions are synchronous
    let nowMs = Date.now();
    // 所有列表行共用最近一次到期唤醒。读索引时刚好到期就立即重算。
    for (;;) {
      const state = indexDirectChildWork(all, visible, nowMs);
      if (state.nextQuestionDeadline === null) return state;
      const deadline = deadlineStore(state.nextQuestionDeadline);
      const stop = deadline.subscribe(() => get.refreshSelf());
      if (!deadline.getSnapshot()) {
        get.addFinalizer(stop);
        return state;
      }
      stop();
      nowMs = state.nextQuestionDeadline;
    }
  }).pipe(Atom.withLabel("direct-child-work-index"));

  const family = (captain: boolean) =>
    Atom.family((key: string) => {
      return Atom.make((get) => {
        const state = get(index);
        const owner = state.visibleByKey.get(key);
        if (owner === undefined) return null;
        const candidates =
          captain && owner.captain ? get(input.captainRequestThreadsAtom(refOf(owner))) : [];
        const next = summarizeDirectChildWork(state, key, candidates);
        const previous = Option.getOrNull(get.self<DirectChildWorkSummary | null>());
        return sameWorkSummary(previous, next) ? previous : next;
      }).pipe(Atom.withLabel(`direct-child-work:${key}`));
    });
  const byThread = family(false);
  const byCaptain = family(true);
  const empty = Atom.make<DirectChildWorkSummary | null>(null);
  return (ref: ScopedThreadRef | null, captain = false): Atom.Atom<DirectChildWorkSummary | null> =>
    ref === null ? empty : (captain ? byCaptain : byThread)(scopedThreadKey(ref));
}

function itemDisplayTitle(item: DirectChildWorkItem, resolve: M): string {
  if (item.title !== "") return item.title;
  if (item.kind === "mounted") return resolve(msg("Mounted thread"));
  if (item.kind === "delegated") return resolve(msg("Subagent"));
  return resolve(msg("Thread"));
}

function formatAttentionSegment(items: readonly DirectChildWorkItem[], resolve: M): string {
  const first = items[0]!;
  const title = itemDisplayTitle(first, resolve);
  const extra = items.length - 1;
  if (extra === 0) {
    switch (first.reason) {
      case "approval":
        return resolve(msg`Waiting for approval: ${{ title }}`);
      case "input":
        return resolve(msg`Waiting for input: ${{ title }}`);
      case "action":
        return resolve(msg`Needs you: ${{ title }}`);
      default:
        return resolve(msg`Plan ready: ${{ title }}`);
    }
  }
  switch (first.reason) {
    case "approval":
      return resolve(msg`Waiting for approval: ${{ title }} (+${{ count: extra }})`);
    case "input":
      return resolve(msg`Waiting for input: ${{ title }} (+${{ count: extra }})`);
    case "action":
      return resolve(msg`Needs you: ${{ title }} (+${{ count: extra }})`);
    default:
      return resolve(msg`Plan ready: ${{ title }} (+${{ count: extra }})`);
  }
}

function formatFailedSegment(items: readonly DirectChildWorkItem[], resolve: M): string {
  const first = items[0]!;
  const title = itemDisplayTitle(first, resolve);
  const extra = items.length - 1;
  if (extra === 0) {
    return first.reason === "limited"
      ? resolve(msg`Limit hit: ${{ title }}`)
      : resolve(msg`Failed: ${{ title }}`);
  }
  return first.reason === "limited"
    ? resolve(msg`Limit hit: ${{ title }} (+${{ count: extra }})`)
    : resolve(msg`Failed: ${{ title }} (+${{ count: extra }})`);
}

function formatWorkingSegment(items: readonly DirectChildWorkItem[], resolve: M): string {
  const first = items[0]!;
  const title = itemDisplayTitle(first, resolve);
  const extra = items.length - 1;
  if (extra === 0) {
    switch (first.reason) {
      case "preparing":
        return resolve(msg`Setting up: ${{ title }}`);
      case "queued":
        return resolve(msg`Queued: ${{ title }}`);
      default:
        return resolve(msg`Running: ${{ title }}`);
    }
  }
  switch (first.reason) {
    case "preparing":
      return resolve(msg`Setting up: ${{ title }} (+${{ count: extra }})`);
    case "queued":
      return resolve(msg`Queued: ${{ title }} (+${{ count: extra }})`);
    default:
      return resolve(msg`Running: ${{ title }} (+${{ count: extra }})`);
  }
}

function formatBackgroundSegment(items: readonly DirectChildWorkItem[], resolve: M): string {
  const first = items[0]!;
  const title = itemDisplayTitle(first, resolve);
  const extra = items.length - 1;
  return extra === 0
    ? resolve(msg`Waiting on background: ${{ title }}`)
    : resolve(msg`Waiting on background: ${{ title }} (+${{ count: extra }})`);
}

export function threadRowProgressLine(
  parent: Pick<EnvironmentThreadShell, "captain" | "connectionPhase" | "hasPendingUserInput">,
  summary: DirectChildWorkSummary | null,
  resolve: M,
) {
  if (!isConnected(parent)) return null;
  const asks = Boolean(parent.captain && parent.hasPendingUserInput);
  const nativeStatus = parent.captain?.status?.trim();
  if (nativeStatus) {
    const mountedAttention = summary?.attention.filter((item) => item.kind === "mounted");
    const text = mountedAttention?.length
      ? [formatAttentionSegment(mountedAttention, resolve), nativeStatus].join(" · ")
      : nativeStatus;
    return { text, working: summary?.workingCount ?? 0, nativeStatus: true };
  }

  const segments: string[] = [];
  if (asks) segments.push(resolve(msg("Needs your answer")));
  if (summary !== null) {
    if (summary.attention.length > 0)
      segments.push(formatAttentionSegment(summary.attention, resolve));
    if (summary.failed.length > 0) segments.push(formatFailedSegment(summary.failed, resolve));
    if (summary.working.length > 0) segments.push(formatWorkingSegment(summary.working, resolve));
    if (summary.backgroundWait.length > 0) {
      segments.push(formatBackgroundSegment(summary.backgroundWait, resolve));
    }
  }
  return segments.length === 0
    ? null
    : {
        text: segments.slice(0, 2).join(" · "),
        working: 0,
        nativeStatus: false,
      };
}
