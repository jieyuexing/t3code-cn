import { MessageId, NodeId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { deriveSubagentDeliveries } from "./subagentDeliveries.cn.ts";
import { deriveThreadSubagentsOverview } from "./threadSubagents.ts";

const parentId = ThreadId.make("delivery-parent");
const childId = ThreadId.make("delivery-child");
const time = (second: number) => DateTime.makeUnsafe(second * 1_000);
const completedTask: OrchestrationV2Subagent = {
  id: NodeId.make("delivery-task"),
  threadId: parentId,
  runId: RunId.make("parent-run"),
  parentNodeId: NodeId.make("parent-node"),
  origin: "app_owned",
  createdBy: "agent",
  driver: ProviderDriverKind.make("codex"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerThreadId: null,
  childThreadId: childId,
  nativeTaskRef: null,
  prompt: "Implement the change.",
  title: "Worker",
  model: null,
  status: "completed",
  result: "Added dispatch checks in `src/dispatch.ts`.",
  startedAt: time(1),
  completedAt: time(5),
  updatedAt: time(5),
};
const completedShell: OrchestrationV2ThreadShell = {
  ...v2ThreadShell,
  id: childId,
  title: "Dispatch checks",
  lineage: { rootThreadId: parentId, parentThreadId: parentId, relationshipToParent: "subagent" },
  status: "completed",
  latestRunId: RunId.make("child-run"),
  latestRunRequestedAt: time(1),
  latestRunStartedAt: time(2),
  latestRunCompletedAt: time(4),
  activityRunStatus: null,
};

function overview(
  task: Partial<OrchestrationV2Subagent> = {},
  shell: Partial<OrchestrationV2ThreadShell> | null = {},
) {
  return deriveThreadSubagentsOverview({
    currentThreadId: parentId,
    projection: { runs: [], subagents: [{ ...completedTask, ...task }] },
    shells: shell === null ? [] : [{ ...completedShell, ...shell }],
  }).rows;
}

it("hides an old result if a completed continuation stopped without replacing it", () => {
  const rows = overview(
    {},
    { latestRunId: RunId.make("child-run-2"), latestRunCompletedAt: time(10) },
  );
  expect(rows[0]?.subagent?.result).toBe(completedTask.result);
  expect(deriveSubagentDeliveries(rows)).toEqual([]);
});

it.each(["idle", "pending", "running", "waiting", "failed", "cancelled", "interrupted"] as const)(
  "does not surface %s tasks even when a result field exists",
  (status) => {
    expect(deriveSubagentDeliveries(overview({ status }))).toEqual([]);
  },
);

it("requires a settled child and a real result instead of old progress or shell previews", () => {
  const noResult = {
    result: null,
    progress: "Report: /workspace/checks.html",
  };
  for (const rows of [
    overview(noResult),
    overview({ result: "Child task completed without an assistant result." }),
    overview({ result: " \n " }),
    overview({}, null),
    overview({}, { status: "running" }),
    overview({}, { status: "failed", latestRunCompletedAt: time(10) }),
    overview({}, { activeRunId: RunId.make("child-run-2") }),
    overview({}, { archivedAt: time(6) }),
    overview({}, { deletedAt: time(6) }),
    overview({ completedAt: null, updatedAt: time(15) }, { latestRunCompletedAt: time(10) }),
    overview({}, { latestUserAuthoredMessageAt: time(6) }),
    overview(
      {},
      {
        latestVisibleMessage: {
          id: MessageId.make("new-message"),
          role: "assistant",
          text: "Checking the new change",
          updatedAt: time(6),
        },
      },
    ),
    overview({}, { latestRunStopRequested: true }),
  ]) {
    expect(deriveSubagentDeliveries(rows)).toEqual([]);
  }
});

it("shows the latest report with source title and only explicit references", () => {
  const oldRows = overview();
  const rows = overview(
    {
      id: NodeId.make("follow-up-task"),
      result:
        "更新了派发工具。 [检查报告](https://example.test/runs/56) " +
        "提交 `e608182`，文件 [实现](</workspace/A Folder/dispatch.ts:42>)、`src/test.ts`。" +
        " [普通页面](https://example.test/)、[冒充文件](javascript:payload.txt)。",
      startedAt: time(7),
      completedAt: time(10),
      updatedAt: time(10),
    },
    {
      latestRunId: RunId.make("child-run-2"),
      latestRunRequestedAt: time(7),
      latestRunStartedAt: time(8),
      latestRunCompletedAt: time(9),
    },
  );
  const [delivery] = deriveSubagentDeliveries(rows);
  expect(delivery).toMatchObject({
    childThreadId: childId,
    title: "Dispatch checks",
    summary: expect.stringContaining("更新了派发工具。"),
    references: [
      "https://example.test/runs/56",
      "/workspace/A Folder/dispatch.ts:42",
      "e608182",
      "src/test.ts",
    ],
  });
  expect(delivery?.version).not.toBe(deriveSubagentDeliveries(oldRows)[0]?.version);
  expect(delivery?.version).toBe('["follow-up-task","child-run-2",10000]');
});

it("keeps a result with no reliable version visible and skips a cut-off reference", () => {
  const [delivery] = deriveSubagentDeliveries(
    overview(
      {
        origin: "provider_native",
        completedAt: null,
        result:
          "已更新 src/dispatch.ts 和 `README.md:5`，排除 [伪链接](javascript:/fake.txt) 和 report.pd…",
        resultOmitted: true,
      },
      {
        status: "idle",
        latestRunId: null,
        latestRunRequestedAt: null,
        latestRunStartedAt: null,
        latestRunCompletedAt: null,
      },
    ),
  );
  expect(delivery).toMatchObject({ references: ["src/dispatch.ts", "README.md:5"], version: "" });
});

it("accepts a completed wake but not a later unrelated wake", () => {
  expect(deriveSubagentDeliveries(overview({}, { latestRunBackgroundWake: true }))).toHaveLength(1);
  expect(
    deriveSubagentDeliveries(
      overview({}, { latestRunBackgroundWake: true, latestRunCompletedAt: time(9) }),
    ),
  ).toEqual([]);
});

it("identifies a native runless child by task and result, independently of delivery bookkeeping", () => {
  const shell = {
    status: "idle",
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
  } as const;
  const native = (changes: Partial<OrchestrationV2Subagent>) =>
    deriveSubagentDeliveries(overview({ origin: "provider_native", ...changes }, shell))[0];
  expect(deriveSubagentDeliveries(overview({}, shell))).toEqual([]);
  const current = native({});
  expect(current?.version).toBeTruthy();
  expect(native({ updatedAt: time(9) })?.version).toEqual(current?.version);
  expect(native({ result: "Corrected answer" })?.version).not.toEqual(current?.version);
  const temporary = native({ completedAt: null });
  expect(temporary?.temporaryKey).toBeTruthy();
  expect(native({ completedAt: null, updatedAt: time(9) })?.temporaryKey).toBe(
    temporary?.temporaryKey,
  );
  expect(native({ completedAt: null, result: "Corrected answer" })?.temporaryKey).not.toBe(
    temporary?.temporaryKey,
  );
});
