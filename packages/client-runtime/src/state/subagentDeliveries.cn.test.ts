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

it("recomputes shell guards and titles on repeat calls while reusing unchanged task results", () => {
  const baseRows = overview({ id: NodeId.make("reuse-task"), result: "报告 `src/a.ts` 已更新。" });
  const sharedTask = baseRows[0]!.subagent!;
  const initial = deriveSubagentDeliveries(baseRows);
  expect(initial).toHaveLength(1);
  expect(initial[0]?.title).toBe("Dispatch checks");

  const withRow = (shellChanges: Partial<OrchestrationV2ThreadShell>) => [
    {
      ...baseRows[0]!,
      childShell: { ...completedShell, ...shellChanges },
      subagent: sharedTask,
    },
  ];
  expect(deriveSubagentDeliveries(withRow({ title: "Renamed checks" }))[0]?.title).toBe(
    "Renamed checks",
  );
  expect(
    deriveSubagentDeliveries(
      withRow({ latestRunId: RunId.make("child-run-2"), latestRunCompletedAt: time(9) }),
    ),
  ).toEqual([]);
  expect(deriveSubagentDeliveries(withRow({ latestRunStopRequested: true }))).toEqual([]);
  expect(deriveSubagentDeliveries(withRow({ archivedAt: time(6) }))).toEqual([]);
  expect(deriveSubagentDeliveries(withRow({ latestUserAuthoredMessageAt: time(6) }))).toEqual([]);
  const repeated = deriveSubagentDeliveries(baseRows.map((row) => ({ ...row })));
  expect(repeated).toEqual(initial);
  expect(repeated[0]?.references).toBe(initial[0]?.references);
});

it("invalidates cached output when the same task object or ID receives a new result", () => {
  const shell = {
    status: "idle",
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
  } as const;
  const firstRows = overview(
    { id: NodeId.make("same-id"), origin: "provider_native", result: "初稿 `src/old.ts`。" },
    shell,
  );
  const first = deriveSubagentDeliveries(firstRows)[0];
  const replaced = deriveSubagentDeliveries(
    overview(
      { id: NodeId.make("same-id"), origin: "provider_native", result: "修订稿 `src/new.ts`。" },
      shell,
    ),
  )[0];
  expect(replaced?.version).not.toBe(first?.version);
  expect(replaced?.references).toEqual(["src/new.ts"]);

  const mutated = { ...firstRows[0]!.subagent! };
  const mutatedRow = [{ ...firstRows[0]!, subagent: mutated }];
  const beforeMutation = deriveSubagentDeliveries(mutatedRow)[0];
  mutated.result = "原地更新 `src/mutated.ts`。";
  const afterMutation = deriveSubagentDeliveries(mutatedRow)[0];
  expect(afterMutation?.version).not.toBe(beforeMutation?.version);
  expect(afterMutation?.references).toEqual(["src/mutated.ts"]);
});

it("preserves link priority, 4-reference cap, deduplication, length limit, and omitted cutoff", () => {
  const oversized = `https://example.test/actions/runs/${"a".repeat(520)}`;
  const [delivery] = deriveSubagentDeliveries(
    overview({
      result:
        `[超长报告](${oversized}) [报告1](https://example.test/actions/runs/1) ` +
        "[重复1](https://example.test/actions/runs/1) commit `abcdef1` " +
        "commit `1234567` `src/fourth.ts` `src/fifth.ts`。",
    }),
  );
  expect(delivery?.references).toEqual([
    "https://example.test/actions/runs/1",
    "abcdef1",
    "1234567",
    "src/fourth.ts",
  ]);

  const [fourLinks] = deriveSubagentDeliveries(
    overview({
      result:
        "[报告1](https://example.test/actions/runs/1) [报告2](https://example.test/pulls/2) " +
        "[报告3](https://example.test/commits/3) [报告4](https://example.test/actions/runs/4) " +
        "[报告5](https://example.test/pulls/5) commit `deadbeef` `src/ignored.ts`",
    }),
  );
  expect(fourLinks?.references).toEqual([
    "https://example.test/actions/runs/1",
    "https://example.test/pulls/2",
    "https://example.test/commits/3",
    "https://example.test/actions/runs/4",
  ]);

  const [omitted] = deriveSubagentDeliveries(
    overview(
      {
        origin: "provider_native",
        completedAt: null,
        result: "见 src/keep.ts 和 broken.p…",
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
  expect(omitted?.references).toEqual(["src/keep.ts"]);
});
