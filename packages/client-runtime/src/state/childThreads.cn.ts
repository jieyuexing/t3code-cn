import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  isProviderNativeSubagentThread,
  ORCHESTRATION_V2_BACKGROUND_WORK_RUNNING_CODE,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import { msg, type M } from "gt-i18n";

import {
  presentThreadShell,
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "./models.ts";
import { researchChildren, researchLinks } from "./researchThreads.cn.ts";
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
  const local = threads.filter((thread) => thread.environmentId === ref.environmentId);
  return researchChildren(visible, researchLinks(local), owner);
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
