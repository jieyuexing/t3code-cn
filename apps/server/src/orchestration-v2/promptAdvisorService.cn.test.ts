import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
} from "@t3tools/contracts/orchestrationV2";
import { TextGenerationError } from "@t3tools/contracts/git";
import { type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { describe, expect } from "vite-plus/test";

import {
  appendPromptAdvisorRunEntry,
  PROMPT_ADVISOR_PREFIX,
  type PromptAdvisorOutputReading,
  type PromptAdvisorRunEntry,
  type PromptAdvisorRuntime,
  type PromptAdvisorSampleInput,
  type PromptAdvisorSampler,
  UNPARSEABLE_OUTPUT_MESSAGE,
} from "../textGeneration/promptAdvisor.cn.ts";
import {
  DEFAULT_PROMPT_ADVISOR_CONFIG,
  setPromptAdvisorConfig,
  targetSignature,
} from "../textGeneration/promptAdvisorConfig.cn.ts";
import type { ResolvedRuntime } from "../textGeneration/promptAdvisorRegistry.cn.ts";
import {
  listAdvisorSnapshots,
  resetAdvisorSnapshotsForTest,
} from "../textGeneration/sessionSpriteRegistry.cn.ts";
import {
  type PromptAdvisorServiceDeps,
  hasExplicitReplyChoices,
  makePromptAdvisorService,
} from "./promptAdvisorService.cn.ts";

const SENTINEL_THREAD = "thread-sentinel";
const ENCODED = `${PROMPT_ADVISOR_PREFIX}{"items":[{"kind":"challenge","label":"盲点","fill":"回归测试覆盖了吗？"}]}`;

const run = (id: string, threadId: string, extra: Partial<OrchestrationV2Run> = {}) =>
  ({
    id,
    threadId,
    status: "completed",
    userMessageId: `${id}-user`,
    ...extra,
  }) as unknown as OrchestrationV2Run;

const row = (position: number, item: Record<string, unknown>) =>
  ({
    position,
    visibility: "local",
    sourceThreadId: "t",
    sourceItemId: `i${position}`,
    item,
  }) as unknown as OrchestrationV2ProjectedTurnItem;

const userItem = (runId: string, text: string, extra: Record<string, unknown> = {}) =>
  row(0, {
    type: "user_message",
    messageId: `${runId}-user`,
    text,
    createdBy: "user",
    creationSource: "app",
    ...extra,
  });
const assistantItem = (text: string, extra: Record<string, unknown> = {}) =>
  row(1, { type: "assistant_message", text, ...extra });

const defaultRows = [userItem("run-1", "改一下"), assistantItem("改完了")];

interface Setup {
  readonly rows?: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly thread?: Record<string, unknown> | null;
  readonly shell?: Record<string, unknown> | null;
  readonly advisor?: boolean;
  readonly enabled?: boolean;
  readonly promptSuggestions?: boolean;
  readonly sample?: PromptAdvisorSampler["sample"];
}

const makeHarness = Effect.fn("makePromptAdvisorHarness")(function* (setup: Setup = {}) {
  const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
  const published = yield* Queue.unbounded<{ threadId: ThreadId; runId: string; text: string }>();
  const calls: Array<PromptAdvisorSampleInput> = [];
  let latestRunId = "run-1";
  const sampler: PromptAdvisorSampler = {
    available: Effect.succeed(true),
    sample:
      setup.sample ??
      ((input) =>
        Effect.sync(() => {
          calls.push(input);
          return ENCODED;
        })),
  };
  const deps: PromptAdvisorServiceDeps = {
    enabled: Effect.succeed(setup.enabled ?? true),
    promptSuggestions: Effect.succeed(setup.promptSuggestions ?? true),
    resolveAdvisor: () =>
      Effect.succeed(setup.advisor === false ? Option.none() : Option.some(sampler)),
    eventSink: {
      latestSequence: () => Effect.succeed(0),
      stream: () => Stream.fromQueue(events),
    },
    projectionStore: {
      findThread: () =>
        Effect.succeed(
          (setup.thread === undefined
            ? { deletedAt: null, lineage: { relationshipToParent: null } }
            : setup.thread) as never,
        ),
      getThreadShell: (threadId) =>
        Effect.sync(
          () =>
            (setup.shell === undefined
              ? {
                  latestRunId: threadId === SENTINEL_THREAD ? "sentinel" : latestRunId,
                  activeRunId: null,
                }
              : setup.shell) as never,
        ),
      getMessagesById: (_threadId, ids) =>
        Effect.succeed(
          new Map(
            (setup.rows ?? defaultRows).flatMap(({ item }) =>
              item.type === "user_message" && ids.includes(item.messageId)
                ? [[item.messageId, item]]
                : [],
            ),
          ) as never,
        ),
      getTimelinePage: (_threadId, options) =>
        Effect.succeed({
          items:
            options.beforePosition === undefined
              ? (setup.rows ?? defaultRows).slice(0, options.limit)
              : (setup.rows ?? defaultRows).slice(-options.limit),
          totalItems: 2,
          hasMore: false,
          hasEarlier: false,
        }),
    },
    publish: (threadId, suggestion) =>
      Queue.offer(published, { threadId, ...suggestion }).pipe(Effect.asVoid),
  };
  const service = yield* makePromptAdvisorService(deps);
  const emit = (runUpdate: OrchestrationV2Run) =>
    Queue.offer(events, {
      event: { type: "run.updated", threadId: runUpdate.threadId, payload: runUpdate },
    } as unknown as OrchestrationV2StoredEvent);
  return {
    service,
    emit,
    published,
    calls,
    moveLatestRun: (id: string) => {
      latestRunId = id;
    },
  };
});

/** A second thread's completed run publishes after the first one's handler has settled. */
const settle = (harness: Effect.Success<ReturnType<typeof makeHarness>>) =>
  harness
    .emit(run("sentinel", SENTINEL_THREAD, { userMessageId: "run-1-user" as never }))
    .pipe(Effect.andThen(Queue.take(harness.published)));

describe("hasExplicitReplyChoices", () => {
  it("两个以上带标号的选项，或「待你定」段，算显式选项", () => {
    expect(hasExplicitReplyChoices("**甲（推荐）**：快\n**乙**：稳")).toBe(true);
    expect(hasExplicitReplyChoices("**甲** 快\n**乙** 稳")).toBe(true);
    expect(hasExplicitReplyChoices("- A. 保守\n- B. 激进")).toBe(true);
    expect(hasExplicitReplyChoices("做完了。\n\n## 待你定\n1. 合并吗？")).toBe(true);
    expect(hasExplicitReplyChoices("待你定：选哪个？")).toBe(true);
    expect(hasExplicitReplyChoices("剩下的要你来定，我先不动：\n- 合并")).toBe(true);
  });

  it("单个标号、普通说明或正文顺口提到「待你定」不算", () => {
    expect(hasExplicitReplyChoices("**甲**：只有一项")).toBe(false);
    expect(hasExplicitReplyChoices("Another approach works.\nA short note.")).toBe(false);
    expect(hasExplicitReplyChoices("改完了，测试通过。")).toBe(false);
    expect(hasExplicitReplyChoices("正文顺口提到待你定这三个字，其实已完成。")).toBe(false);
  });

  it("Markdown 表格首列出现两个以上不同标号算显式选项", () => {
    const realStyle = [
      "## 三个方案（你选一个）",
      "| 方案 | 做法 |",
      "|---|---|",
      "| **A（推荐）** | 搬迁并留指针 |",
      "| B | 原地拆分 |",
    ].join("\n");
    expect(hasExplicitReplyChoices(realStyle)).toBe(true);
    expect(
      hasExplicitReplyChoices(
        "| 选项 | 说明 |\n|---|---|\n| **方案甲（稳）** | 保留 |\n| 选项 乙 (快) | 删除 |",
      ),
    ).toBe(true);
    expect(hasExplicitReplyChoices("| **A**（推荐） | 方案一 |\n| B | 方案二 |")).toBe(true);
  });

  it("普通数据表、文件名表、数字表或只有一个标号的表格不算", () => {
    expect(
      hasExplicitReplyChoices("| 文件 | 说明 |\n|---|---|\n| A.ts | 入口 |\n| B.ts | 实现 |"),
    ).toBe(false);
    expect(
      hasExplicitReplyChoices(
        "| 序号 | 内容 |\n|---|---|\n| 1 | 第一项 |\n| 2 | 第二项 |\n| 3 | 第三项 |",
      ),
    ).toBe(false);
    expect(hasExplicitReplyChoices("| 指标 | A | B |\n|---|---|---|\n| 速度 | 快 | 慢 |")).toBe(
      false,
    );
    expect(
      hasExplicitReplyChoices("| 方案 | 做法 |\n|---|---|\n| **A（推荐）** | 只有一行 |"),
    ).toBe(false);
    expect(hasExplicitReplyChoices("| A | 方案一 |\n| **A（补充）** | 同一标号 |")).toBe(false);
    expect(hasExplicitReplyChoices("| A |\n| B |")).toBe(false);
  });
});

describe("上下文顾问服务", () => {
  it.effect("完成的 run 采样一次并写出编码串，普通回复 hasExplicitChoices 为 false", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.emit(run("run-1", "thread-1"));
      expect(yield* Queue.take(harness.published)).toEqual({
        threadId: "thread-1",
        runId: "run-1",
        text: ENCODED,
      });
      expect(harness.calls).toEqual([
        {
          messages: [
            { role: "user", text: "改一下" },
            { role: "assistant", text: "改完了" },
          ],
          hasExplicitChoices: false,
        },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("末条回复带显式选项时 hasExplicitChoices 为 true，commentary 不进对话", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        rows: [
          userItem("run-1", "选哪个"),
          row(1, { type: "assistant_message", text: "我先看看", phase: "commentary" }),
          row(2, { type: "assistant_message", text: "**甲**：快\n**乙**：稳" }),
        ],
      });
      yield* harness.emit(run("run-1", "thread-1"));
      yield* Queue.take(harness.published);
      expect(harness.calls[0]?.hasExplicitChoices).toBe(true);
      expect(harness.calls[0]?.messages.map((message) => message.text)).toEqual([
        "选哪个",
        "**甲**：快\n**乙**：稳",
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("同一个 run 的重复 run.updated 只采样一次", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.emit(run("run-1", "thread-1"));
      yield* harness.emit(run("run-1", "thread-1"));
      yield* Queue.take(harness.published);
      yield* settle(harness);
      expect(harness.calls).toHaveLength(2);
    }).pipe(Effect.scoped),
  );

  it.effect("开关关闭、没有顾问、被删除线程、子会话与委派线程都不采样", () =>
    Effect.gen(function* () {
      for (const setup of [
        { enabled: false },
        { advisor: false },
        {
          thread: {
            deletedAt: "2026-01-01T00:00:00.000Z",
            lineage: { relationshipToParent: null },
          },
        },
        { thread: { deletedAt: null, lineage: { relationshipToParent: "subagent" } } },
        { thread: { deletedAt: null, lineage: { relationshipToParent: null }, delegatedFrom: {} } },
        { thread: null },
      ] satisfies ReadonlyArray<Setup>) {
        const harness = yield* makeHarness(setup);
        yield* harness.emit(run("run-1", "thread-1"));
        yield* harness.emit(run("run-2", "thread-2"));
        // The settle run lands on the same gates, so a leak would show as a publish before it.
        yield* Effect.yieldNow;
        expect(yield* Queue.size(harness.published)).toBe(0);
        expect(harness.calls).toHaveLength(0);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("分叉线程照常采样，避免原生预测关闭后既无顾问又无灰字", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        thread: { deletedAt: null, lineage: { relationshipToParent: "fork" } },
      });
      yield* harness.emit(run("run-1", "thread-1"));
      expect(yield* Queue.take(harness.published)).toEqual({
        threadId: "thread-1",
        runId: "run-1",
        text: ENCODED,
      });
    }).pipe(Effect.scoped),
  );

  it.effect("续跑、委派任务、定时任务、唤醒、别的线程代发、/compact 触发的 run 不采样", () =>
    Effect.gen(function* () {
      const skipped = [
        { runExtra: { restartContinuationOfRunId: "run-0" }, rows: undefined },
        { runExtra: { manualContinuationOfRunId: "run-0" }, rows: undefined },
        { runExtra: { delegatedTaskId: "task" }, rows: undefined },
        {
          runExtra: {},
          rows: [
            userItem("run-1", "每日巡检", { scheduledTaskId: "sched-1" }),
            assistantItem("巡检完毕"),
          ],
        },
        {
          runExtra: {},
          rows: [userItem("run-1", "/compact 保留要点"), assistantItem("已压缩")],
        },
        {
          runExtra: {},
          rows: [
            userItem("run-1", "后台任务有输出", { createdBy: "agent", creationSource: "provider" }),
            assistantItem("收到"),
          ],
        },
        {
          runExtra: {},
          rows: [
            userItem("run-0", "每日巡检", { scheduledTaskId: "sched-1" }),
            assistantItem("巡检完毕"),
            userItem("run-1", "再查一遍"),
            assistantItem("查完了"),
          ],
        },
        {
          runExtra: {},
          thread: { deletedAt: null, lineage: { relationshipToParent: null }, createdBy: "agent" },
          rows: [
            userItem("run-1", "按任务书实现", {
              createdBy: "agent",
              creationSource: "mcp",
              senderThreadId: "thread-parent",
            }),
            assistantItem("已提交"),
          ],
        },
      ];
      for (const { runExtra, rows, thread } of skipped as ReadonlyArray<{
        runExtra: object;
        rows: Setup["rows"];
        thread?: Setup["thread"];
      }>) {
        const harness = yield* makeHarness({
          ...(rows === undefined ? {} : { rows }),
          ...(thread === undefined ? {} : { thread }),
        });
        yield* harness.emit(run("run-1", "thread-1", runExtra as Partial<OrchestrationV2Run>));
        yield* Effect.yieldNow;
        expect(harness.calls).toHaveLength(0);
        expect(yield* Queue.size(harness.published)).toBe(0);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("用户自己开的线程里收到别的线程 agent 的知会，照常采样", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        thread: { deletedAt: null, lineage: { relationshipToParent: null }, createdBy: "user" },
        rows: [
          userItem("run-1", "事故知会：误提交已回滚", {
            createdBy: "agent",
            creationSource: "mcp",
            senderThreadId: "thread-other",
          }),
          assistantItem("收到，已核对"),
        ],
      });
      yield* harness.emit(run("run-1", "thread-1"));
      expect((yield* Queue.take(harness.published)).runId).toBe("run-1");
    }).pipe(Effect.scoped),
  );

  it.effect("run 里的 commentary 把触发消息挤出时间线页时，仍带上用户消息采样", () =>
    Effect.gen(function* () {
      const commentary = Array.from({ length: 60 }, (_, index) =>
        row(index + 1, {
          type: "assistant_message",
          text: `看第 ${index} 个文件`,
          phase: "commentary",
        }),
      );
      const harness = yield* makeHarness({
        rows: [userItem("run-1", "改一下"), ...commentary, assistantItem("改完了")],
      });
      yield* harness.emit(run("run-1", "thread-1"));
      yield* Queue.take(harness.published);
      expect(harness.calls[0]?.messages).toEqual([
        { role: "user", text: "改一下" },
        { role: "assistant", text: "改完了" },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("采样期间最新 run 变了就丢弃结果", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const entered = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        sample: () =>
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(gate)),
            Effect.as(ENCODED),
          ),
      });
      yield* harness.emit(run("run-1", "thread-1"));
      yield* Deferred.await(entered);
      harness.moveLatestRun("run-2");
      yield* Deferred.succeed(gate, undefined);
      yield* Effect.yieldNow;
      expect(yield* Queue.size(harness.published)).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect("同一线程的新 run 开始时立刻取消进行中的采样", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const interrupted = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        sample: () =>
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
          ),
      });
      yield* harness.emit(run("run-1", "thread-1"));
      yield* Deferred.await(entered);
      yield* harness.emit(run("run-2", "thread-1", { status: "running" }));
      yield* Deferred.await(interrupted);
      expect(yield* Queue.size(harness.published)).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect("采样器返回 null 时不写入", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ sample: () => Effect.succeed(null) });
      yield* harness.emit(run("run-1", "thread-1"));
      yield* Effect.yieldNow;
      expect(yield* Queue.size(harness.published)).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect("原生预测跟 Prompt suggestions 走，只在顾问开着且可用时让位", () =>
    Effect.gen(function* () {
      const native = (setup: Setup) =>
        makeHarness(setup).pipe(Effect.flatMap((harness) => harness.service.nativeSuggestions));
      expect(yield* native({ promptSuggestions: true, enabled: false, advisor: true })).toBe(true);
      expect(yield* native({ promptSuggestions: true, enabled: true, advisor: false })).toBe(true);
      expect(yield* native({ promptSuggestions: true, enabled: true, advisor: true })).toBe(false);
      expect(yield* native({ promptSuggestions: false, enabled: true, advisor: false })).toBe(
        false,
      );
      expect(yield* native({ promptSuggestions: false, enabled: false, advisor: false })).toBe(
        false,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("顾问开关关着时不采样，Prompt suggestions 开着也一样", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ enabled: false, promptSuggestions: true });
      yield* harness.emit(run("run-1", "thread-1"));
      yield* Effect.yieldNow;
      expect(harness.calls).toHaveLength(0);
      const on = yield* makeHarness({ enabled: true, promptSuggestions: false });
      yield* on.emit(run("run-1", "thread-1"));
      yield* Queue.take(on.published);
      expect(on.calls).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("发布建议后登记小精灵快照并截断末条回复，新 run 开始时清理快照", () =>
    Effect.gen(function* () {
      resetAdvisorSnapshotsForTest();
      const longReply = `${"前".repeat(400)}${"尾".repeat(1_500)}`;
      const harness = yield* makeHarness({
        rows: [userItem("run-1", "改一下"), assistantItem(longReply)],
      });
      yield* harness.emit(run("run-1", "thread-snap"));
      yield* Queue.take(harness.published);
      const saved = listAdvisorSnapshots().find((entry) => entry.threadId === "thread-snap");
      expect(saved).toMatchObject({
        threadId: "thread-snap",
        runId: "run-1",
        encoded: ENCODED,
        hasExplicitChoices: false,
        lastReplyExcerpt: "尾".repeat(1_500),
      });
      yield* harness.emit(run("run-2", "thread-snap", { status: "running" }));
      yield* settle(harness);
      expect(listAdvisorSnapshots().some((entry) => entry.threadId === "thread-snap")).toBe(false);
      resetAdvisorSnapshotsForTest();
    }).pipe(Effect.scoped),
  );
});

const makeResolvedRun = (options: {
  readonly instanceId?: string;
  readonly model?: string | null;
  readonly thinking?: string | null;
  readonly liveModel?: string;
  readonly liveThinking?: string;
  readonly selfReview?: boolean;
  readonly paused?: boolean;
  readonly noteUnparseable?: () => void;
  readonly sampleDetailed: PromptAdvisorRuntime["sampleDetailed"];
}): ResolvedRuntime => {
  const target = {
    instanceId: options.instanceId ?? "antigravity",
    model: options.model === undefined ? "gemini-4-neon" : options.model,
    thinking: options.thinking === undefined ? null : options.thinking,
  };
  const signature = targetSignature(target);
  return {
    instanceId: target.instanceId,
    target,
    selfReview: options.selfReview ?? false,
    paused: options.paused ?? false,
    runtime: {
      available: Effect.succeed(true),
      sample: () => Effect.succeed(null),
      sampleDetailed: options.sampleDetailed,
      ...(options.noteUnparseable === undefined
        ? {}
        : { noteUnparseable: options.noteUnparseable }),
      runPrompt: () => Effect.succeed(""),
      runAdvisorPrompt: () => Effect.succeed(""),
      runIsolated: () =>
        Effect.succeed({
          output: "",
          live: {
            activeModel: options.liveModel ?? "gemini-4-neon",
            activeThinking: options.liveThinking ?? "low",
            availableModels: ["gemini-4-neon"],
            availableThinking: ["low"],
          },
        }),
      inspect: Effect.succeed({
        available: true,
        slots: [
          {
            signature,
            warm: true,
            uses: 1,
            live: {
              activeModel: options.liveModel ?? "gemini-4-neon",
              activeThinking: options.liveThinking ?? "low",
              availableModels: ["gemini-4-neon"],
              availableThinking: ["low"],
            },
          },
        ],
        activity: {
          advisor: { lastSampleAt: null, lastDurationMs: null, lastError: null },
          refiner: { lastSampleAt: null, lastDurationMs: null, lastError: null },
        },
      }),
      retain: () => Effect.void,
      release: () => Effect.void,
    },
  };
};

const readRunLog = (filePath: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(filePath))) return [] as Array<PromptAdvisorRunEntry>;
    const content = yield* fs.readFileString(filePath);
    return content
      .trim()
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as PromptAdvisorRunEntry);
  });

const makeRunLogHarness = Effect.fn("makeRunLogHarness")(function* (options: {
  readonly runsLogPath: string;
  readonly resolved: ResolvedRuntime;
  readonly rows?: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
}) {
  const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
  const published = yield* Queue.unbounded<{ threadId: ThreadId; runId: string; text: string }>();
  let latestRunId = "run-1";
  const service = yield* makePromptAdvisorService({
    enabled: Effect.succeed(true),
    promptSuggestions: Effect.succeed(false),
    resolveAdvisor: () => Effect.succeedSome(options.resolved.runtime),
    resolveAdvisorRun: () => Effect.succeedSome(options.resolved),
    runsLogPath: options.runsLogPath,
    eventSink: {
      latestSequence: () => Effect.succeed(0),
      stream: () => Stream.fromQueue(events),
    },
    projectionStore: {
      findThread: () =>
        Effect.succeed({ deletedAt: null, lineage: { relationshipToParent: null } } as never),
      getThreadShell: (threadId) =>
        Effect.sync(
          () =>
            ({
              latestRunId: threadId === SENTINEL_THREAD ? "sentinel" : latestRunId,
              activeRunId: null,
            }) as never,
        ),
      getMessagesById: (_threadId, ids) =>
        Effect.succeed(
          new Map(
            (options.rows ?? defaultRows).flatMap(({ item }) =>
              item.type === "user_message" && ids.includes(item.messageId)
                ? [[item.messageId, item]]
                : [],
            ),
          ) as never,
        ),
      getTimelinePage: (_threadId, pageOptions) =>
        Effect.succeed({
          items:
            pageOptions.beforePosition === undefined
              ? (options.rows ?? defaultRows).slice(0, pageOptions.limit)
              : (options.rows ?? defaultRows).slice(-pageOptions.limit),
          totalItems: 2,
          hasMore: false,
          hasEarlier: false,
        }),
    },
    publish: (threadId, suggestion) =>
      Queue.offer(published, { threadId, ...suggestion }).pipe(Effect.asVoid),
  });
  const emit = (runUpdate: OrchestrationV2Run) =>
    Queue.offer(events, {
      event: { type: "run.updated", threadId: runUpdate.threadId, payload: runUpdate },
    } as unknown as OrchestrationV2StoredEvent);
  return {
    service,
    emit,
    published,
    moveLatestRun: (id: string) => {
      latestRunId = id;
    },
  };
});

describe("顾问运行留痕", () => {
  it.effect("成功、空结果、解析失败、暂停、出错与过期都写入 JSONL 并记录实际模型与思考档", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "advisor-runs-" });
      const runsLogPath = path.join(dir, "cn-prompt-advisor-runs.jsonl");
      const written = yield* Queue.unbounded<string>();
      const observedFs = FileSystem.FileSystem.of({
        ...fs,
        writeFileString: (filePath, data, options) =>
          fs
            .writeFileString(filePath, data, options)
            .pipe(Effect.tap(() => Queue.offer(written, data))),
      });
      const waitForWrite = () => Queue.take(written);
      setPromptAdvisorConfig({
        ...DEFAULT_PROMPT_ADVISOR_CONFIG,
        advisor: {
          ...DEFAULT_PROMPT_ADVISOR_CONFIG.advisor,
          lenses: { grilling: true, debugging: false, blastRadius: true },
        },
      });
      const tableRows = [
        userItem("run-1", "选哪个"),
        assistantItem("| 方案 | 做法 |\n|---|---|\n| **A（推荐）** | 搬迁 |\n| B | 保留 |"),
      ];
      const okHarness = yield* makeRunLogHarness({
        runsLogPath,
        rows: tableRows,
        resolved: makeResolvedRun({
          thinking: null,
          liveModel: "gemini-4-neon",
          liveThinking: "low",
          sampleDetailed: () =>
            Effect.succeed({ _tag: "Parsed", encoded: ENCODED, received: 2, dropped: 1 }),
        }),
      }).pipe(Effect.provideService(FileSystem.FileSystem, observedFs));
      yield* okHarness.emit(
        run("run-1", "thread-ok", {
          modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" } as never,
        }),
      );
      yield* Queue.take(okHarness.published);
      yield* waitForWrite();

      let unparseableNoted = 0;
      const outcomes: ReadonlyArray<{
        readonly id: string;
        readonly resolved: ResolvedRuntime;
        readonly expected: Partial<PromptAdvisorRunEntry>;
      }> = [
        {
          id: "empty",
          resolved: makeResolvedRun({
            sampleDetailed: () =>
              Effect.succeed({
                _tag: "Parsed",
                encoded: null,
                received: 1,
                dropped: 1,
              } satisfies PromptAdvisorOutputReading),
          }),
          expected: { status: "empty", items: [], dropped: 1, error: null },
        },
        {
          id: "unparseable",
          resolved: makeResolvedRun({
            noteUnparseable: () => {
              unparseableNoted += 1;
            },
            sampleDetailed: () =>
              Effect.succeed({
                _tag: "Unparseable",
                excerpt: "not json",
              } satisfies PromptAdvisorOutputReading),
          }),
          expected: {
            status: "unparseable",
            items: [],
            dropped: 0,
            error: UNPARSEABLE_OUTPUT_MESSAGE,
          },
        },
        {
          id: "paused",
          resolved: makeResolvedRun({
            paused: true,
            model: "gemini-4-neon",
            thinking: "low",
            liveModel: "stale-live-model",
            liveThinking: "high",
            sampleDetailed: () =>
              Effect.fail(
                new TextGenerationError({
                  operation: "samplePromptAdvisor",
                  detail: "Prompt advisor paused: every trusted advisor model is out of quota.",
                }),
              ),
          }),
          expected: {
            status: "paused",
            advisor: { instanceId: "antigravity", model: "gemini-4-neon", thinking: "low" },
            items: [],
            error: "Prompt advisor paused: every trusted advisor model is out of quota.",
          },
        },
        {
          id: "error",
          resolved: makeResolvedRun({
            instanceId: "claudeAgent",
            model: "claude-opus-5-5",
            liveModel: "claude-opus-5-5",
            liveThinking: "low",
            selfReview: true,
            sampleDetailed: () =>
              Effect.fail(
                new TextGenerationError({
                  operation: "samplePromptAdvisor",
                  detail: "Antigravity advisor timed out.",
                }),
              ),
          }),
          expected: {
            status: "error",
            selfReview: true,
            items: [],
            error: "Antigravity advisor timed out.",
          },
        },
      ];

      for (const outcome of outcomes) {
        const settled = yield* Deferred.make<void>();
        const wrapped = {
          ...outcome.resolved,
          runtime: {
            ...outcome.resolved.runtime,
            sampleDetailed: (input: PromptAdvisorSampleInput) =>
              outcome.resolved.runtime
                .sampleDetailed(input)
                .pipe(Effect.ensuring(Deferred.succeed(settled, undefined))),
          },
        };
        const harness = yield* makeRunLogHarness({ runsLogPath, resolved: wrapped }).pipe(
          Effect.provideService(FileSystem.FileSystem, observedFs),
        );
        yield* harness.emit(run("run-1", `thread-${outcome.id}`));
        yield* Deferred.await(settled);
        yield* waitForWrite();
      }

      // Stale result is logged without publishing.
      const gate = yield* Deferred.make<void>();
      const entered = yield* Deferred.make<void>();
      const staleHarness = yield* makeRunLogHarness({
        runsLogPath,
        resolved: makeResolvedRun({
          sampleDetailed: () =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(gate)),
              Effect.as({ _tag: "Parsed", encoded: ENCODED, received: 1, dropped: 0 } as const),
            ),
        }),
      }).pipe(Effect.provideService(FileSystem.FileSystem, observedFs));
      yield* staleHarness.emit(run("run-1", "thread-stale"));
      yield* Deferred.await(entered);
      staleHarness.moveLatestRun("run-2");
      yield* Deferred.succeed(gate, undefined);
      yield* waitForWrite();
      expect(yield* Queue.size(staleHarness.published)).toBe(0);
      expect(unparseableNoted).toBe(1);

      const entries = yield* readRunLog(runsLogPath);
      expect(entries.find((entry) => entry.threadId === "thread-ok")).toMatchObject({
        threadId: "thread-ok",
        runId: "run-1",
        reviewed: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
        advisor: { instanceId: "antigravity", model: "gemini-4-neon", thinking: "low" },
        selfReview: false,
        hasExplicitChoices: true,
        lenses: { grilling: true, debugging: false, blastRadius: true },
        status: "ok",
        items: [{ kind: "challenge", label: "盲点", fill: "回归测试覆盖了吗？" }],
        dropped: 1,
        error: null,
      });
      for (const outcome of outcomes) {
        expect(entries.find((entry) => entry.threadId === `thread-${outcome.id}`)).toMatchObject(
          outcome.expected,
        );
      }
      expect(entries.find((entry) => entry.threadId === "thread-stale")).toMatchObject({
        status: "stale",
        items: [{ kind: "challenge", label: "盲点", fill: "回归测试覆盖了吗？" }],
      });
      setPromptAdvisorConfig(DEFAULT_PROMPT_ADVISOR_CONFIG);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("文件超过上限时轮转为 .1", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "advisor-rotate-" });
      const filePath = path.join(dir, "cn-prompt-advisor-runs.jsonl");
      const entry = (runId: string): PromptAdvisorRunEntry => ({
        ts: "2026-12-20T00:00:00.000Z",
        threadId: "t",
        runId,
        reviewed: null,
        advisor: { instanceId: "antigravity", model: "gemini-4-neon", thinking: "low" },
        selfReview: false,
        hasExplicitChoices: false,
        lenses: { grilling: true, debugging: true, blastRadius: true },
        status: "empty",
        items: [],
        dropped: 0,
        durationMs: 10,
        error: null,
      });
      yield* appendPromptAdvisorRunEntry(filePath, entry("run-old"), 50);
      yield* appendPromptAdvisorRunEntry(filePath, entry("run-new"), 50);
      const rotated = yield* readRunLog(`${filePath}.1`);
      const current = yield* readRunLog(filePath);
      expect(rotated.map((item) => item.runId)).toEqual(["run-old"]);
      expect(current.map((item) => item.runId)).toEqual(["run-new"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("留痕写入失败不影响顾问发布主流程", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "advisor-write-fail-" });
      const blocker = path.join(dir, "not-a-dir");
      yield* fs.writeFileString(blocker, "file");
      const harness = yield* makeRunLogHarness({
        runsLogPath: path.join(blocker, "cn-prompt-advisor-runs.jsonl"),
        resolved: makeResolvedRun({
          sampleDetailed: () =>
            Effect.succeed({ _tag: "Parsed", encoded: ENCODED, received: 1, dropped: 0 }),
        }),
      });
      yield* harness.emit(run("run-1", "thread-fail-write"));
      expect(yield* Queue.take(harness.published)).toEqual({
        threadId: "thread-fail-write",
        runId: "run-1",
        text: ENCODED,
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
