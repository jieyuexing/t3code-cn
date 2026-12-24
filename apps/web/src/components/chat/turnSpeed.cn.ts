import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type {
  EnvironmentId,
  ProviderTurnId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2RunAttempt,
} from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { formatCount } from "@t3tools/shared/usageFormat";

import { environmentThreadDetails } from "../../state/threads";
import { formatRate } from "../usage/usageSpeedView";

export const TURN_SPEED_MIN_ELAPSED_MS = 500;
export const TURN_SPEED_MAX_ELAPSED_MS = 3_600_000;

export type TurnSpeedTimestamp = DateTime.Utc | string | number | null | undefined;

export type TurnSpeedTurnInput = Pick<
  OrchestrationV2ProviderTurn,
  | "id"
  | "runAttemptId"
  | "ordinal"
  | "status"
  | "tokenUsage"
  | "turnTokenUsage"
  | "model"
  | "promptDropped"
> & {
  readonly startedAt: TurnSpeedTimestamp;
  readonly completedAt: TurnSpeedTimestamp;
};

export interface TurnSpeedInfo {
  readonly turnId: ProviderTurnId;
  readonly rate: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly elapsedMs: number;
  readonly model: string | null;
  readonly completedAtMs: number;
  readonly ordinal: number;
}

export interface ThreadSpeedSummary {
  readonly latest: TurnSpeedInfo;
  readonly turnCount: number;
  readonly totalOutputTokens: number;
  readonly totalElapsedMs: number;
  readonly averageRate: number;
}

export interface TurnSpeedTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerTurnId: ProviderTurnId | null;
  readonly runId: RunId | null;
}

export interface TurnSpeedCopy {
  readonly text: string;
  readonly title: string;
  readonly detail: string;
  readonly modelLine: string | null;
  readonly note: string;
}

export interface ThreadSpeedCopy {
  readonly sectionTitle: string;
  readonly label: string;
  readonly value: string;
  readonly ariaValue: string;
  readonly description: readonly string[];
  readonly latestTitle: string;
  readonly latestDetail: string;
  readonly latestModelLine: string | null;
  readonly averageLine: string | null;
  readonly note: string;
}

export function toEpochMs(value: TurnSpeedTimestamp): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (DateTime.isDateTime(value)) {
    const ms = DateTime.toEpochMillis(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/**
 * Computes real output speed for a settled turn. Only terminal `completed` turns with valid
 * timestamps and elapsed duration within [500ms, 1h] count, excluding local-command bookkeeping.
 */
export function computeTurnSpeed(turn: TurnSpeedTurnInput): TurnSpeedInfo | null {
  if (turn.promptDropped === true) return null;
  if (turn.turnTokenUsage?.localCommand === true) return null;
  if (turn.status !== "completed") return null;

  const outputTokens = turn.turnTokenUsage?.outputTokens ?? turn.tokenUsage?.outputTokens;
  if (outputTokens === undefined || !Number.isFinite(outputTokens) || outputTokens <= 0) {
    return null;
  }

  const startedAtMs = toEpochMs(turn.startedAt);
  const completedAtMs = toEpochMs(turn.completedAt);
  if (startedAtMs === null || completedAtMs === null) return null;

  const elapsedMs = completedAtMs - startedAtMs;
  if (elapsedMs < TURN_SPEED_MIN_ELAPSED_MS || elapsedMs > TURN_SPEED_MAX_ELAPSED_MS) {
    return null;
  }

  const reasoningTokens =
    turn.turnTokenUsage?.reasoningTokens ?? turn.tokenUsage?.reasoningOutputTokens ?? 0;
  const model = turn.model ?? turn.turnTokenUsage?.models?.[0] ?? null;

  return {
    turnId: turn.id,
    rate: outputTokens / (elapsedMs / 1_000),
    outputTokens,
    reasoningTokens: Number.isFinite(reasoningTokens) && reasoningTokens > 0 ? reasoningTokens : 0,
    elapsedMs,
    model,
    completedAtMs,
    ordinal: turn.ordinal,
  };
}

function compareTurnOrder(left: TurnSpeedInfo, right: TurnSpeedInfo): number {
  return left.completedAtMs - right.completedAtMs || left.ordinal - right.ordinal;
}

export function resolveProjectedItemTurnSpeed(
  projection: {
    readonly attempts: ReadonlyArray<
      Pick<OrchestrationV2RunAttempt, "id" | "runId" | "providerTurnId">
    >;
    readonly providerTurns: ReadonlyArray<TurnSpeedTurnInput>;
  },
  target: {
    readonly providerTurnId: ProviderTurnId | null;
    readonly runId: RunId | null;
  },
): TurnSpeedInfo | null {
  if (target.providerTurnId !== null) {
    const matched = projection.providerTurns.find((turn) => turn.id === target.providerTurnId);
    return matched ? computeTurnSpeed(matched) : null;
  }
  if (target.runId === null) return null;

  const attemptIds = new Set<string>();
  const attemptTurnIds = new Set<string>();
  for (const attempt of projection.attempts) {
    if (attempt.runId !== target.runId) continue;
    attemptIds.add(attempt.id);
    if (attempt.providerTurnId !== null) attemptTurnIds.add(attempt.providerTurnId);
  }
  if (attemptIds.size === 0 && attemptTurnIds.size === 0) return null;

  let latest: TurnSpeedInfo | null = null;
  for (const turn of projection.providerTurns) {
    const belongsToRun =
      (turn.runAttemptId !== null && attemptIds.has(turn.runAttemptId)) ||
      attemptTurnIds.has(turn.id);
    if (!belongsToRun) continue;
    const speed = computeTurnSpeed(turn);
    if (speed === null) continue;
    if (latest === null || compareTurnOrder(latest, speed) < 0) latest = speed;
  }
  return latest;
}

export function summarizeThreadSpeed(
  providerTurns: ReadonlyArray<TurnSpeedTurnInput>,
): ThreadSpeedSummary | null {
  const valid: TurnSpeedInfo[] = [];
  for (const turn of providerTurns) {
    const speed = computeTurnSpeed(turn);
    if (speed !== null) valid.push(speed);
  }
  if (valid.length === 0) return null;

  valid.sort(compareTurnOrder);
  const latest = valid.at(-1)!;
  let totalOutputTokens = 0;
  let totalElapsedMs = 0;
  for (const entry of valid) {
    totalOutputTokens += entry.outputTokens;
    totalElapsedMs += entry.elapsedMs;
  }
  return {
    latest,
    turnCount: valid.length,
    totalOutputTokens,
    totalElapsedMs,
    averageRate: totalOutputTokens / (totalElapsedMs / 1_000),
  };
}

function turnSpeedInfoEqual(left: TurnSpeedInfo | null, right: TurnSpeedInfo | null): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.turnId === right.turnId &&
    left.rate === right.rate &&
    left.outputTokens === right.outputTokens &&
    left.reasoningTokens === right.reasoningTokens &&
    left.elapsedMs === right.elapsedMs &&
    left.model === right.model &&
    left.completedAtMs === right.completedAtMs &&
    left.ordinal === right.ordinal
  );
}

function threadSpeedSummaryEqual(
  left: ThreadSpeedSummary | null,
  right: ThreadSpeedSummary | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.turnCount === right.turnCount &&
    left.totalOutputTokens === right.totalOutputTokens &&
    left.totalElapsedMs === right.totalElapsedMs &&
    left.averageRate === right.averageRate &&
    turnSpeedInfoEqual(left.latest, right.latest)
  );
}

const EMPTY_PROVIDER_TURNS: ReadonlyArray<TurnSpeedTurnInput> = Object.freeze([]);
const EMPTY_TURN_SPEED_ATOM = Atom.make<TurnSpeedInfo | null>(null).pipe(
  Atom.withLabel("web-turn-speed-item:empty"),
);
const EMPTY_THREAD_SPEED_SUMMARY_ATOM = Atom.make<ThreadSpeedSummary | null>(null).pipe(
  Atom.withLabel("web-thread-speed-summary:empty"),
);

const assistantTurnSpeedAtomFamily = Atom.family((key: string) => {
  const [environmentId, threadId, providerTurnId, runId] = JSON.parse(key) as [
    EnvironmentId,
    ThreadId,
    ProviderTurnId | null,
    RunId | null,
  ];
  const ref = scopeThreadRef(environmentId, threadId);
  let previous: TurnSpeedInfo | null = null;
  return Atom.make((get): TurnSpeedInfo | null => {
    const scoped = get(environmentThreadDetails.quietThreadAtom(ref));
    const next =
      scoped === null
        ? null
        : resolveProjectedItemTurnSpeed(scoped.projection, { providerTurnId, runId });
    if (turnSpeedInfoEqual(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`web-turn-speed-item:${key}`));
});

export function assistantTurnSpeedAtom(
  target: TurnSpeedTarget | null,
): Atom.Atom<TurnSpeedInfo | null> {
  if (target === null || (target.providerTurnId === null && target.runId === null)) {
    return EMPTY_TURN_SPEED_ATOM;
  }
  return assistantTurnSpeedAtomFamily(
    JSON.stringify([target.environmentId, target.threadId, target.providerTurnId, target.runId]),
  );
}

const threadSpeedSummaryAtomFamily = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  let previousTurns: ReadonlyArray<TurnSpeedTurnInput> = EMPTY_PROVIDER_TURNS;
  let previousSummary: ThreadSpeedSummary | null = null;
  return Atom.make((get): ThreadSpeedSummary | null => {
    const turns =
      get(environmentThreadDetails.quietThreadAtom(ref))?.projection.providerTurns ??
      EMPTY_PROVIDER_TURNS;
    if (turns === previousTurns) return previousSummary;
    previousTurns = turns;
    const next = summarizeThreadSpeed(turns);
    if (threadSpeedSummaryEqual(previousSummary, next)) return previousSummary;
    previousSummary = next;
    return next;
  }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`web-thread-speed-summary:${key}`));
});

export function threadSpeedSummaryAtom(
  ref: ScopedThreadRef | null,
): Atom.Atom<ThreadSpeedSummary | null> {
  return ref === null
    ? EMPTY_THREAD_SPEED_SUMMARY_ATOM
    : threadSpeedSummaryAtomFamily(threadKey(ref));
}

function isZhLocale(locale: string | undefined): boolean {
  return locale?.toLowerCase().startsWith("zh") ?? false;
}

function formatTurnBreakdown(
  speed: TurnSpeedInfo,
  locale: string | undefined,
  isZh: boolean,
): string {
  const output = formatCount(speed.outputTokens, locale);
  const duration = formatDuration(speed.elapsedMs);
  const reasoning = speed.reasoningTokens > 0 ? formatCount(speed.reasoningTokens, locale) : null;
  if (isZh) {
    return reasoning
      ? `输出 ${output} tokens（含思考 ${reasoning}） · 耗时 ${duration}`
      : `输出 ${output} tokens · 耗时 ${duration}`;
  }
  return reasoning
    ? `${output} output tokens (incl. ${reasoning} thinking) · ${duration}`
    : `${output} output tokens · ${duration}`;
}

export function formatTurnSpeedCopy(
  speed: TurnSpeedInfo,
  locale: string | undefined,
): TurnSpeedCopy {
  const isZh = isZhLocale(locale);
  const rate = formatRate(speed.rate);
  const detail = formatTurnBreakdown(speed, locale, isZh);

  /* oxlint-disable t3code/no-untranslated-copy -- follow usage-speed precedent keeping fork copy out of GT translation catalogs */
  if (isZh) {
    return {
      text: `· ${rate} tok/s`,
      title: `本轮输出速率：${rate} tok/s`,
      detail,
      modelLine: speed.model ? `模型：${speed.model}` : null,
      note: "按整轮耗时计算（含思考与工具等待）",
    };
  }
  return {
    text: `· ${rate} tok/s`,
    title: `Turn speed: ${rate} tok/s`,
    detail,
    modelLine: speed.model ? `Model: ${speed.model}` : null,
    note: "Measured across the full turn (including thinking and tool waits)",
  };
  /* oxlint-enable t3code/no-untranslated-copy */
}

export function formatThreadSpeedCopy(
  summary: ThreadSpeedSummary,
  locale: string | undefined,
): ThreadSpeedCopy {
  const isZh = isZhLocale(locale);
  const latestRate = formatRate(summary.latest.rate);
  const latestDetail = formatTurnBreakdown(summary.latest, locale, isZh);
  const avgRate = formatRate(summary.averageRate);
  const totalTokens = formatCount(summary.totalOutputTokens, locale);
  const totalDuration = formatDuration(summary.totalElapsedMs);

  /* oxlint-disable t3code/no-untranslated-copy -- follow usage-speed precedent keeping fork copy out of GT translation catalogs */
  if (isZh) {
    const latestTitle = `最近一轮：${latestRate} tok/s`;
    const latestModelLine = summary.latest.model ? `模型：${summary.latest.model}` : null;
    const averageLine =
      summary.turnCount > 1
        ? `会话均速：${avgRate} tok/s（共 ${summary.turnCount} 轮，${totalTokens} tokens / ${totalDuration}）`
        : null;
    const note = "按整轮耗时计算（含思考与工具等待）";
    return {
      sectionTitle: "输出速率",
      label: "输出速率",
      value: `${latestRate} tok/s`,
      ariaValue: `${latestRate} tokens 每秒`,
      description: [latestTitle, latestDetail, latestModelLine, averageLine, note].filter(
        (line): line is string => line !== null,
      ),
      latestTitle,
      latestDetail,
      latestModelLine,
      averageLine,
      note,
    };
  }

  const latestTitle = `Latest turn: ${latestRate} tok/s`;
  const latestModelLine = summary.latest.model ? `Model: ${summary.latest.model}` : null;
  const averageLine =
    summary.turnCount > 1
      ? `Thread average: ${avgRate} tok/s (${summary.turnCount} turns, ${totalTokens} tokens / ${totalDuration})`
      : null;
  const note = "Measured across each full turn (including thinking and tool waits)";
  return {
    sectionTitle: "Output speed",
    label: "Output speed",
    value: `${latestRate} tok/s`,
    ariaValue: `${latestRate} tokens per second`,
    description: [latestTitle, latestDetail, latestModelLine, averageLine, note].filter(
      (line): line is string => line !== null,
    ),
    latestTitle,
    latestDetail,
    latestModelLine,
    averageLine,
    note,
  };
  /* oxlint-enable t3code/no-untranslated-copy */
}
