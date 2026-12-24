import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";

type TaskHealth = Pick<ScheduledTask, "lastRunStatus" | "blockedByPolicy">;

/** Gate misses and skipped slots only reach the server log, so only a failed run or a policy block counts. */
export function isTaskAbnormal(task: TaskHealth): boolean {
  return (
    task.lastRunStatus === "failed" ||
    (task.blockedByPolicy !== undefined && task.blockedByPolicy !== "")
  );
}

export function hasAbnormalEnabledTask(
  tasks: ReadonlyArray<ScheduledTask & TaskHealth> | null | undefined,
): boolean {
  return (tasks ?? []).some((task) => task.enabled && isTaskAbnormal(task));
}

function nextRunMs(task: Pick<ScheduledTask, "nextRunAt">): number {
  return task.nextRunAt === null ? Number.POSITIVE_INFINITY : Date.parse(task.nextRunAt);
}

/** Enabled tasks put abnormal ones first, then the soonest run; tasks with no next run go last. */
export function arrangeScheduledTasks(tasks: ReadonlyArray<ScheduledTask>) {
  const enabled = tasks
    .filter((task) => task.enabled)
    .toSorted((a, b) => {
      const abnormal = Number(isTaskAbnormal(b)) - Number(isTaskAbnormal(a));
      if (abnormal !== 0) return abnormal;
      const left = nextRunMs(a);
      const right = nextRunMs(b);
      return left === right ? 0 : left < right ? -1 : 1;
    });
  return { enabled, disabled: tasks.filter((task) => !task.enabled) };
}

/** A bound thread this device cannot read would be a dead link, so the task opens in settings instead. */
export function taskRowTarget(task: {
  readonly threadId: ScheduledTask["threadId"];
  readonly threadReadable: boolean;
}): "thread" | "settings" {
  return task.threadId !== null && task.threadReadable ? "thread" : "settings";
}
