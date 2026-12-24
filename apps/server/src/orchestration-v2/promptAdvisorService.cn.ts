import {
  isDelegatedAppThread,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Run,
  type OrchestrationV2PromptSuggestion,
} from "@t3tools/contracts/orchestrationV2";
import { type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import {
  appendPromptAdvisorRunEntry,
  decodePromptAdvisorItems,
  PROMPT_ADVISOR_RUNS_FILE,
  type PromptAdvisorRunEntry,
  type PromptAdvisorSampler,
  UNPARSEABLE_OUTPUT_MESSAGE,
} from "../textGeneration/promptAdvisor.cn.ts";
import {
  getPromptAdvisorConfig,
  targetSignature,
} from "../textGeneration/promptAdvisorConfig.cn.ts";
import type { ResolvedRuntime } from "../textGeneration/promptAdvisorRegistry.cn.ts";
import {
  clearAdvisorSnapshot,
  recordAdvisorSnapshot,
} from "../textGeneration/sessionSpriteRegistry.cn.ts";
import { forkParked } from "../serverActivation.ts";
import type { EventSinkV2Shape } from "./EventSink.ts";
import type { ProjectionStoreV2Shape } from "./ProjectionStore.ts";

// Commentary lines count against the page, so it must outlast a chatty run.
const TIMELINE_ITEMS = 48;
const MAX_REMEMBERED_RUNS = 256;
// Mirrors packages/client-runtime/src/promptAssistant/replyOptions.cn.ts.
const CHOICE_LABEL = "(甲|乙|丙|丁|[A-D])";
const BOLD_OPTION = new RegExp(
  `^\\s*(?:[-*+•]|\\d+[.)、])?\\s*(?:\\*\\*|__)\\s*(?:选项|方案)?\\s*${CHOICE_LABEL}(?![A-Za-z0-9])`,
);
const LISTED_OPTION = new RegExp(
  `^\\s*(?:[-*+•]|\\d+[.)、])\\s*(?:选项|方案)?\\s*${CHOICE_LABEL}\\s*(?:[.．、:：]|(?=[（(]))`,
);
const TABLE_OPTION = new RegExp(
  `^\\s*\\|\\s*(?:\\*\\*|__)?\\s*(?:选项|方案)?\\s*${CHOICE_LABEL}(?:\\s*[（(][^）)|\\n]*[）)])?\\s*(?:\\*\\*|__)?(?:\\s*[（(][^）)|\\n]*[）)])?\\s*\\|(?=.*[^|\\s])`,
);
const PENDING_HEADING =
  /^\s*(#{1,6})?\s*(?:\*\*|__)?\s*待你定\s*[:：]?\s*(?:\*\*|__)?\s*[:：]?\s*$/;
const PENDING_INLINE_HEADING =
  /^\s*(#{1,6})?\s*(?:\*\*|__)?\s*待你定\s*(?:\*\*|__)?\s*[:：]\s*(?:\*\*|__)?\s*(\S.*)$/;
const PENDING_LEAD_IN =
  /^\s*(?!(?:\d+[.)、]|[-*+•>#])\s)[^\n]*(?:待|要|等|需要)你来?定[^。！？!?]*[:：]\s*$/;
const COMPACT_COMMAND = /^\/compact(?:\s|$)/;

/** Whether a reply already puts labelled options or a 待你定 section in front of the user. */
export function hasExplicitReplyChoices(reply: string): boolean {
  const labels = new Set<string>();
  for (const line of reply.split(/\r?\n/)) {
    if (
      PENDING_HEADING.test(line) ||
      PENDING_INLINE_HEADING.test(line) ||
      PENDING_LEAD_IN.test(line)
    ) {
      return true;
    }
    const match = BOLD_OPTION.exec(line) ?? LISTED_OPTION.exec(line) ?? TABLE_OPTION.exec(line);
    if (match !== null) {
      labels.add(match[1]!);
      if (labels.size >= 2) return true;
    }
  }
  return false;
}

type Message = { readonly role: "user" | "assistant"; readonly text: string };

function conversation(rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>) {
  const messages: Array<Message> = [];
  for (const { item } of rows) {
    const text =
      item.type === "user_message" || item.type === "assistant_message" ? item.text.trim() : "";
    if (text.length === 0) continue;
    if (item.type === "user_message") {
      const wake = item.createdBy === "agent" && item.creationSource === "provider";
      if (!wake && item.idleCompaction === undefined) messages.push({ role: "user", text });
    } else if (item.type === "assistant_message" && item.phase !== "commentary") {
      messages.push({ role: "assistant", text });
    }
  }
  return messages;
}

export interface PromptAdvisorServiceDeps {
  /** The fork's advisor switch, read live. */
  readonly enabled: Effect.Effect<boolean>;
  /** The upstream Prompt suggestions setting, read live: the providers' own prediction. */
  readonly promptSuggestions: Effect.Effect<boolean>;
  /** The advisor for a turn written by `reviewed`; without it, the default pick. */
  readonly resolveAdvisor: (
    reviewed?: OrchestrationV2Run["modelSelection"],
  ) => Effect.Effect<Option.Option<PromptAdvisorSampler>>;
  /** Optional routed resolution keeping instance, model and paused state for run logging. */
  readonly resolveAdvisorRun?: (
    reviewed?: OrchestrationV2Run["modelSelection"],
  ) => Effect.Effect<Option.Option<ResolvedRuntime>>;
  /** Overrides `<stateDir>/cn-prompt-advisor-runs.jsonl` when provided (tests). */
  readonly runsLogPath?: string;
  readonly eventSink: Pick<EventSinkV2Shape, "stream" | "latestSequence">;
  readonly projectionStore: Pick<
    ProjectionStoreV2Shape,
    "findThread" | "getMessagesById" | "getThreadShell" | "getTimelinePage"
  >;
  readonly publish: (
    threadId: ThreadId,
    suggestion: NonNullable<OrchestrationV2PromptSuggestion>,
  ) => Effect.Effect<void>;
}

const MAX_ERROR_CHARS = 300;
const clipError = (detail: string) =>
  detail.length <= MAX_ERROR_CHARS ? detail : detail.slice(0, MAX_ERROR_CHARS);

/**
 * One advisor sample after each completed run, whatever provider ran it. The sample is dropped when
 * a newer run starts, the thread closes or leaves the latest run behind. While an advisor exists
 * the providers' own next-prompt prediction is off, so a turn is never sampled twice.
 */
export const makePromptAdvisorService = Effect.fn("PromptAdvisorService.make")(function* (
  deps: PromptAdvisorServiceDeps,
) {
  const sampling = yield* FiberMap.make<ThreadId>();
  const handled = new Set<RunId>();
  const serverConfig = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const pathService = yield* Effect.serviceOption(Path.Path);
  const fsService = yield* Effect.serviceOption(FileSystem.FileSystem);
  const runsLogPath =
    deps.runsLogPath ??
    (Option.isSome(serverConfig) && Option.isSome(pathService)
      ? pathService.value.join(serverConfig.value.stateDir, PROMPT_ADVISOR_RUNS_FILE)
      : undefined);
  const runLogLock = yield* Semaphore.make(1);
  const recordRun = (entry: PromptAdvisorRunEntry) =>
    runsLogPath === undefined || Option.isNone(fsService) || Option.isNone(pathService)
      ? Effect.void
      : runLogLock.withPermits(1)(
          appendPromptAdvisorRunEntry(runsLogPath, entry).pipe(
            Effect.provideService(FileSystem.FileSystem, fsService.value),
            Effect.provideService(Path.Path, pathService.value),
            Effect.catchCause((cause) =>
              Effect.logDebug("prompt advisor run log skipped", {
                threadId: entry.threadId,
                cause,
              }),
            ),
          ),
        );

  const sampleCompletedRun = Effect.fn("PromptAdvisorService.sampleCompletedRun")(function* (
    run: OrchestrationV2Run,
  ) {
    if (!(yield* deps.enabled)) return;
    const resolvedRun =
      deps.resolveAdvisorRun === undefined
        ? Option.none()
        : yield* deps.resolveAdvisorRun(run.modelSelection);
    const advisor = Option.isSome(resolvedRun)
      ? Option.some(resolvedRun.value.runtime)
      : deps.resolveAdvisorRun === undefined
        ? yield* deps.resolveAdvisor(run.modelSelection)
        : Option.none();
    if (Option.isNone(advisor)) return;
    const { threadId } = run;
    const thread = yield* deps.projectionStore.findThread(threadId);
    if (thread === null || thread.deletedAt !== null || isDelegatedAppThread(thread)) return;
    // A thread a scheduled task opened has nobody typing in it; its first message says so.
    const opening = yield* deps.projectionStore.getTimelinePage(threadId, {
      view: "messages",
      limit: 1,
    });
    const first = opening.items[0]?.item;
    if (first?.type === "user_message" && first.scheduledTaskId !== undefined) return;
    const isLatest = Effect.map(
      deps.projectionStore.getThreadShell(threadId),
      (shell) =>
        shell !== null &&
        shell.latestRunId === run.id &&
        shell.activeRunId === null &&
        shell.latestRunBackgroundWake !== true,
    );
    if (!(yield* isLatest)) return;
    const page = yield* deps.projectionStore.getTimelinePage(threadId, {
      view: "messages",
      beforePosition: Number.POSITIVE_INFINITY,
      limit: TIMELINE_ITEMS,
    });
    const trigger = (yield* deps.projectionStore.getMessagesById(threadId, [
      run.userMessageId,
    ])).get(run.userMessageId);
    if (
      trigger === undefined ||
      trigger.scheduledTaskId !== undefined ||
      (trigger.createdBy === "agent" &&
        (trigger.creationSource === "provider" ||
          // An agent-launched thread driven from another thread; in the user's own thread it is a notice.
          (trigger.senderThreadId !== undefined && thread.createdBy === "agent"))) ||
      COMPACT_COMMAND.test(trigger.text.trim())
    ) {
      return;
    }
    const messages = conversation(page.items);
    // A run with many commentary lines can push its own prompt out of the page.
    if (!messages.some((message) => message.role === "user")) {
      messages.unshift({ role: "user", text: trigger.text.trim() });
    }
    const reply = messages.at(-1);
    if (reply?.role !== "assistant") return;
    const hasExplicitChoices = hasExplicitReplyChoices(reply.text);
    const lenses = { ...getPromptAdvisorConfig().advisor.lenses };
    const startedAt = yield* Clock.currentTimeMillis;
    const routed = Option.getOrUndefined(resolvedRun);
    const isPaused = routed?.paused === true;
    const sampleInput = { messages, hasExplicitChoices };
    const exit = yield* Effect.exit(
      routed === undefined
        ? Effect.map(advisor.value.sample(sampleInput), (encoded) => ({
            _tag: "Parsed" as const,
            encoded,
            received: encoded === null ? 0 : decodePromptAdvisorItems(encoded).length,
            dropped: 0,
          }))
        : routed.runtime.sampleDetailed(sampleInput),
    );
    if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) return;
    const finishedNow = yield* DateTime.now;
    const finishedAt = DateTime.toEpochMillis(finishedNow);
    const slot =
      routed === undefined || isPaused
        ? undefined
        : Option.getOrUndefined(yield* routed.runtime.inspect.pipe(Effect.option))?.slots.find(
            ({ signature }) => signature === targetSignature(routed.target),
          );
    const baseEntry = {
      ts: DateTime.formatIso(finishedNow),
      threadId,
      runId: run.id,
      reviewed:
        run.modelSelection === undefined
          ? null
          : { instanceId: run.modelSelection.instanceId, model: run.modelSelection.model },
      advisor: {
        instanceId: routed?.instanceId ?? null,
        model: slot?.live.activeModel ?? routed?.target.model ?? null,
        thinking: slot?.live.activeThinking ?? routed?.target.thinking ?? null,
      },
      selfReview: routed?.selfReview ?? null,
      hasExplicitChoices,
      lenses,
      durationMs: finishedAt - startedAt,
    };
    if (Exit.isFailure(exit)) {
      const failure = Exit.findErrorOption(exit);
      const detail = Option.match(failure, {
        onNone: () => "Prompt advisor failed.",
        onSome: (error) => error.detail,
      });
      yield* recordRun({
        ...baseEntry,
        status: isPaused ? "paused" : "error",
        items: [],
        dropped: 0,
        error: clipError(detail),
      });
      return;
    }
    const reading = exit.value;
    if (reading._tag === "Unparseable") {
      routed?.runtime.noteUnparseable?.();
      yield* recordRun({
        ...baseEntry,
        status: "unparseable",
        items: [],
        dropped: 0,
        error: UNPARSEABLE_OUTPUT_MESSAGE,
      });
      return;
    }
    const text = reading.encoded;
    const items = decodePromptAdvisorItems(text);
    if (text === null) {
      yield* recordRun({
        ...baseEntry,
        status: "empty",
        items: [],
        dropped: reading.dropped,
        error: null,
      });
      return;
    }
    if (!(yield* deps.enabled) || !(yield* isLatest)) {
      yield* recordRun({
        ...baseEntry,
        status: "stale",
        items,
        dropped: reading.dropped,
        error: null,
      });
      return;
    }
    yield* deps.publish(threadId, { runId: run.id, text });
    recordAdvisorSnapshot({
      threadId,
      runId: run.id,
      encoded: text,
      hasExplicitChoices,
      lastReplyExcerpt: reply.text.slice(-1_500),
      sampledAt: finishedAt,
    });
    yield* recordRun({
      ...baseEntry,
      status: "ok",
      items,
      dropped: reading.dropped,
      error: null,
    });
  });

  const onRunUpdated = (run: OrchestrationV2Run) => {
    if (run.status !== "completed") {
      return Effect.sync(() => clearAdvisorSnapshot(run.threadId)).pipe(
        Effect.andThen(FiberMap.remove(sampling, run.threadId)),
      );
    }
    if (
      handled.has(run.id) ||
      run.restartContinuationOfRunId !== undefined ||
      run.manualContinuationOfRunId !== undefined ||
      run.usageLimitContinuationOfRunId !== undefined ||
      run.delegatedTaskId !== undefined
    ) {
      return Effect.void;
    }
    handled.add(run.id);
    for (const remembered of handled) {
      if (handled.size <= MAX_REMEMBERED_RUNS) break;
      handled.delete(remembered);
    }
    return FiberMap.run(
      sampling,
      run.threadId,
      sampleCompletedRun(run).pipe(
        Effect.catchCause((cause) =>
          Effect.logDebug("prompt advisor sample skipped", { threadId: run.threadId, cause }),
        ),
      ),
    ).pipe(Effect.asVoid);
  };

  yield* forkParked(
    deps.eventSink.latestSequence().pipe(
      Effect.flatMap((afterSequence) =>
        Stream.runForEach(
          deps.eventSink.stream({ eventType: "run.updated", afterSequence }),
          (stored) =>
            stored.event.type === "run.updated" ? onRunUpdated(stored.event.payload) : Effect.void,
        ),
      ),
      Effect.catchCause((cause) => Effect.logWarning("prompt advisor stopped", { cause })),
    ),
  );

  return {
    /** Whether the providers' own next-prompt prediction should run: on, and no running advisor to replace it. */
    nativeSuggestions: Effect.gen(function* () {
      if (!(yield* deps.promptSuggestions)) return false;
      if (!(yield* deps.enabled)) return true;
      return Option.isNone(yield* deps.resolveAdvisor());
    }),
  };
});
