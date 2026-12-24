import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { describe, expect, it } from "vite-plus/test";

import {
  arrangeScheduledTasks,
  hasAbnormalEnabledTask,
  isTaskAbnormal,
  taskRowTarget,
} from "./scheduledTasksPanel.logic";

const task = (id: string, patch: Partial<ScheduledTask> = {}) =>
  ({
    id,
    enabled: true,
    nextRunAt: null,
    lastRunStatus: "never",
    threadId: null,
    ...patch,
  }) as unknown as ScheduledTask;

describe("isTaskAbnormal", () => {
  it("flags failed runs and policy blocks only", () => {
    expect(isTaskAbnormal({ lastRunStatus: "failed" })).toBe(true);
    expect(isTaskAbnormal({ lastRunStatus: "never", blockedByPolicy: "webhooks are off" })).toBe(
      true,
    );
    expect(isTaskAbnormal(task("a", { lastRunStatus: "succeeded", lastRunQueued: true }))).toBe(
      false,
    );
    expect(isTaskAbnormal(task("b", { lastRunStatus: "succeeded", lastRunInProgress: true }))).toBe(
      false,
    );
    expect(isTaskAbnormal({ lastRunStatus: "never" })).toBe(false);
  });

  it("ignores abnormal disabled tasks for the header dot", () => {
    const failed = task("a", { lastRunStatus: "failed" });
    expect(hasAbnormalEnabledTask([failed])).toBe(true);
    expect(hasAbnormalEnabledTask([{ ...failed, enabled: false }])).toBe(false);
    expect(hasAbnormalEnabledTask(null)).toBe(false);
  });
});

describe("arrangeScheduledTasks", () => {
  it("puts abnormal first, then soonest, then tasks without a next run", () => {
    const { enabled, disabled } = arrangeScheduledTasks([
      task("later", { nextRunAt: "2026-12-23T10:00:00.000Z" }),
      task("never", { nextRunAt: null }),
      task("soon", { nextRunAt: "2026-12-22T10:00:00.000Z" }),
      task("failed", { lastRunStatus: "failed", nextRunAt: "2026-12-30T10:00:00.000Z" }),
      task("off", { enabled: false }),
    ]);
    expect(enabled.map((item) => item.id)).toEqual(["failed", "soon", "later", "never"]);
    expect(disabled.map((item) => item.id)).toEqual(["off"]);
  });
});

describe("taskRowTarget", () => {
  it("opens the thread only when one is bound and readable", () => {
    const threadId = "thread-1" as ScheduledTask["threadId"];
    expect(taskRowTarget({ threadId, threadReadable: true })).toBe("thread");
    expect(taskRowTarget({ threadId, threadReadable: false })).toBe("settings");
    expect(taskRowTarget({ threadId: null, threadReadable: false })).toBe("settings");
  });
});
