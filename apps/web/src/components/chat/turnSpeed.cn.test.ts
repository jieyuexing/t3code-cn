import { mSource } from "gt-react";
import * as DateTime from "effect/DateTime";
import { ProviderTurnId, RunAttemptId, RunId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2RunAttempt } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import {
  computeTurnSpeed,
  formatThreadSpeedCopy,
  formatTurnSpeedCopy,
  resolveProjectedItemTurnSpeed,
  summarizeThreadSpeed,
  toEpochMs,
  TURN_SPEED_MAX_ELAPSED_MS,
  TURN_SPEED_MIN_ELAPSED_MS,
  type TurnSpeedTurnInput,
} from "./turnSpeed.cn";

const BASE_MS = Date.parse("2026-12-03T08:00:00.000Z");

function makeTurn(overrides: Partial<TurnSpeedTurnInput> = {}): TurnSpeedTurnInput {
  return {
    id: ProviderTurnId.make("turn-1"),
    runAttemptId: RunAttemptId.make("attempt-1"),
    ordinal: 1,
    status: "completed",
    startedAt: DateTime.makeUnsafe(BASE_MS),
    completedAt: DateTime.makeUnsafe(BASE_MS + 10_000),
    model: "claude-opus-5-5",
    turnTokenUsage: {
      usageScope: "main_agent",
      usageStatus: "complete",
      inputTokens: 1_000,
      outputTokens: 651,
      reasoningTokens: 120,
      hasSubagents: false,
      models: ["claude-opus-5-5"],
    },
    ...overrides,
  };
}

function makeAttempt(
  overrides: Partial<Pick<OrchestrationV2RunAttempt, "id" | "runId" | "providerTurnId">> = {},
): Pick<OrchestrationV2RunAttempt, "id" | "runId" | "providerTurnId"> {
  return {
    id: RunAttemptId.make("attempt-1"),
    runId: RunId.make("run-1"),
    providerTurnId: ProviderTurnId.make("turn-1"),
    ...overrides,
  };
}

describe("turnSpeed.cn", () => {
  it("parses DateTime.Utc, ISO strings, and finite numbers into epoch milliseconds", () => {
    const dt = DateTime.makeUnsafe("2026-12-03T08:00:00.000Z");
    expect(toEpochMs(dt)).toBe(BASE_MS);
    expect(toEpochMs("2026-12-03T08:00:00.000Z")).toBe(BASE_MS);
    expect(toEpochMs(BASE_MS)).toBe(BASE_MS);
    expect(toEpochMs(null)).toBeNull();
    expect(toEpochMs("not-a-date")).toBeNull();
    expect(toEpochMs(Number.NaN)).toBeNull();
  });

  it("computes real output speed from turnTokenUsage or fallback tokenUsage", () => {
    const primary = computeTurnSpeed(makeTurn());
    expect(primary).toEqual({
      turnId: ProviderTurnId.make("turn-1"),
      rate: 65.1,
      outputTokens: 651,
      reasoningTokens: 120,
      elapsedMs: 10_000,
      model: "claude-opus-5-5",
      completedAtMs: BASE_MS + 10_000,
      ordinal: 1,
    });

    const fallback = computeTurnSpeed(
      makeTurn({
        model: undefined,
        startedAt: "2026-12-03T08:00:00.000Z",
        completedAt: "2026-12-03T08:00:05.000Z",
        turnTokenUsage: undefined,
        tokenUsage: {
          usedTokens: 1_200,
          outputTokens: 590,
          reasoningOutputTokens: 90,
          updatedAt: "2026-12-03T08:00:05.000Z",
        },
      }),
    );
    expect(fallback).toMatchObject({
      rate: 118,
      outputTokens: 590,
      reasoningTokens: 90,
      elapsedMs: 5_000,
      model: null,
    });

    const modelFromUsage = computeTurnSpeed(
      makeTurn({
        model: undefined,
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          inputTokens: 100,
          outputTokens: 200,
          hasSubagents: false,
          models: ["gpt-6.1-sol"],
        },
      }),
    );
    expect(modelFromUsage?.model).toBe("gpt-6.1-sol");
  });

  it("excludes non-completed turns, local commands, dropped prompts, zero tokens, and out-of-range durations", () => {
    expect(computeTurnSpeed(makeTurn({ status: "running" }))).toBeNull();
    expect(computeTurnSpeed(makeTurn({ status: "pending" }))).toBeNull();
    expect(computeTurnSpeed(makeTurn({ status: "interrupted" }))).toBeNull();
    expect(computeTurnSpeed(makeTurn({ status: "failed" }))).toBeNull();
    expect(computeTurnSpeed(makeTurn({ status: "cancelled" }))).toBeNull();
    expect(computeTurnSpeed(makeTurn({ promptDropped: true }))).toBeNull();
    expect(
      computeTurnSpeed(
        makeTurn({
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            inputTokens: 0,
            outputTokens: 500,
            hasSubagents: false,
            localCommand: true,
          },
        }),
      ),
    ).toBeNull();
    expect(
      computeTurnSpeed(
        makeTurn({
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            inputTokens: 100,
            outputTokens: 0,
            hasSubagents: false,
          },
        }),
      ),
    ).toBeNull();
    // Missing tokens altogether (e.g. Grok turns without token reporting) or unavailable usage.
    expect(
      computeTurnSpeed(
        makeTurn({
          turnTokenUsage: undefined,
          tokenUsage: undefined,
        }),
      ),
    ).toBeNull();
    expect(
      computeTurnSpeed(
        makeTurn({
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "unavailable",
            hasSubagents: false,
          },
          tokenUsage: undefined,
        }),
      ),
    ).toBeNull();
    // Zero elapsed duration returns null instead of Infinity / NaN.
    expect(
      computeTurnSpeed(
        makeTurn({
          startedAt: DateTime.makeUnsafe(BASE_MS),
          completedAt: DateTime.makeUnsafe(BASE_MS),
        }),
      ),
    ).toBeNull();
    expect(
      computeTurnSpeed(
        makeTurn({
          completedAt: DateTime.makeUnsafe(BASE_MS + TURN_SPEED_MIN_ELAPSED_MS - 1),
        }),
      ),
    ).toBeNull();
    expect(
      computeTurnSpeed(
        makeTurn({
          completedAt: DateTime.makeUnsafe(BASE_MS + TURN_SPEED_MIN_ELAPSED_MS),
        }),
      ),
    ).not.toBeNull();
    expect(
      computeTurnSpeed(
        makeTurn({
          completedAt: DateTime.makeUnsafe(BASE_MS + TURN_SPEED_MAX_ELAPSED_MS),
        }),
      ),
    ).not.toBeNull();
    expect(
      computeTurnSpeed(
        makeTurn({
          completedAt: DateTime.makeUnsafe(BASE_MS + TURN_SPEED_MAX_ELAPSED_MS + 1),
        }),
      ),
    ).toBeNull();
    expect(
      computeTurnSpeed(
        makeTurn({
          startedAt: DateTime.makeUnsafe(BASE_MS + 5_000),
          completedAt: DateTime.makeUnsafe(BASE_MS),
        }),
      ),
    ).toBeNull();
  });

  it("matches projected items by exact providerTurnId first, then falls back to runId and attempts", () => {
    const turn1 = makeTurn({
      id: ProviderTurnId.make("turn-1"),
      runAttemptId: RunAttemptId.make("attempt-1"),
      ordinal: 1,
      completedAt: DateTime.makeUnsafe(BASE_MS + 5_000),
      turnTokenUsage: {
        usageScope: "main_agent",
        usageStatus: "complete",
        inputTokens: 100,
        outputTokens: 300,
        hasSubagents: false,
      },
    });
    const turn2 = makeTurn({
      id: ProviderTurnId.make("turn-2"),
      runAttemptId: RunAttemptId.make("attempt-2"),
      ordinal: 2,
      startedAt: DateTime.makeUnsafe(BASE_MS + 6_000),
      completedAt: DateTime.makeUnsafe(BASE_MS + 16_000),
      turnTokenUsage: {
        usageScope: "main_agent",
        usageStatus: "complete",
        inputTokens: 100,
        outputTokens: 800,
        hasSubagents: false,
      },
    });
    const runningTurn = makeTurn({
      id: ProviderTurnId.make("turn-running"),
      runAttemptId: RunAttemptId.make("attempt-1"),
      status: "running",
      completedAt: null,
    });

    const projection = {
      attempts: [
        makeAttempt({
          id: RunAttemptId.make("attempt-1"),
          runId: RunId.make("run-1"),
          providerTurnId: turn1.id,
        }),
        makeAttempt({
          id: RunAttemptId.make("attempt-2"),
          runId: RunId.make("run-1"),
          providerTurnId: turn2.id,
        }),
      ],
      providerTurns: [turn1, turn2, runningTurn],
    };

    expect(
      resolveProjectedItemTurnSpeed(projection, {
        providerTurnId: turn1.id,
        runId: RunId.make("run-1"),
      })?.turnId,
    ).toBe(turn1.id);

    // Explicit providerTurnId pointing to an unfinished turn does not fall back to another turn.
    expect(
      resolveProjectedItemTurnSpeed(projection, {
        providerTurnId: runningTurn.id,
        runId: RunId.make("run-1"),
      }),
    ).toBeNull();

    // Missing providerTurnId falls back to latest completed turn under the run's attempts.
    expect(
      resolveProjectedItemTurnSpeed(projection, {
        providerTurnId: null,
        runId: RunId.make("run-1"),
      })?.turnId,
    ).toBe(turn2.id);

    expect(
      resolveProjectedItemTurnSpeed(projection, {
        providerTurnId: null,
        runId: RunId.make("run-missing"),
      }),
    ).toBeNull();
  });

  it("summarizes thread speed ordered by completedAt and ordinal with weighted average", () => {
    expect(summarizeThreadSpeed([makeTurn({ status: "running", completedAt: null })])).toBeNull();

    const earlier = makeTurn({
      id: ProviderTurnId.make("turn-earlier"),
      ordinal: 2,
      startedAt: DateTime.makeUnsafe(BASE_MS),
      completedAt: DateTime.makeUnsafe(BASE_MS + 10_000),
      turnTokenUsage: {
        usageScope: "main_agent",
        usageStatus: "complete",
        inputTokens: 100,
        outputTokens: 500,
        hasSubagents: false,
      },
    });
    const later = makeTurn({
      id: ProviderTurnId.make("turn-later"),
      ordinal: 1,
      startedAt: DateTime.makeUnsafe(BASE_MS + 20_000),
      completedAt: DateTime.makeUnsafe(BASE_MS + 25_000),
      turnTokenUsage: {
        usageScope: "main_agent",
        usageStatus: "complete",
        inputTokens: 100,
        outputTokens: 590,
        reasoningTokens: 90,
        hasSubagents: false,
      },
    });
    const ignored = makeTurn({
      id: ProviderTurnId.make("turn-local"),
      ordinal: 3,
      turnTokenUsage: {
        usageScope: "main_agent",
        usageStatus: "complete",
        inputTokens: 0,
        outputTokens: 999,
        hasSubagents: false,
        localCommand: true,
      },
    });

    const missingTokensLongTurn = makeTurn({
      id: ProviderTurnId.make("turn-no-tokens"),
      ordinal: 4,
      startedAt: DateTime.makeUnsafe(BASE_MS + 30_000),
      completedAt: DateTime.makeUnsafe(BASE_MS + 90_000),
      turnTokenUsage: undefined,
      tokenUsage: undefined,
    });
    const interruptedLongTurn = makeTurn({
      id: ProviderTurnId.make("turn-interrupted"),
      ordinal: 5,
      status: "interrupted",
      startedAt: DateTime.makeUnsafe(BASE_MS + 100_000),
      completedAt: DateTime.makeUnsafe(BASE_MS + 130_000),
    });
    const zeroDurationTurn = makeTurn({
      id: ProviderTurnId.make("turn-zero-ms"),
      ordinal: 6,
      startedAt: DateTime.makeUnsafe(BASE_MS + 140_000),
      completedAt: DateTime.makeUnsafe(BASE_MS + 140_000),
    });

    const summary = summarizeThreadSpeed([
      later,
      ignored,
      earlier,
      missingTokensLongTurn,
      interruptedLongTurn,
      zeroDurationTurn,
    ]);
    expect(summary).not.toBeNull();
    expect(summary?.latest.turnId).toBe(later.id);
    expect(summary?.latest.rate).toBe(118);
    expect(summary?.turnCount).toBe(2);
    expect(summary?.totalOutputTokens).toBe(1_090);
    expect(summary?.totalElapsedMs).toBe(15_000);
    expect(summary?.averageRate).toBeCloseTo(1_090 / 15, 6);
  });

  it("formats single-turn and thread-summary copy with both regional formats", () => {
    const turn = computeTurnSpeed(makeTurn())!;
    const zhTurn = formatTurnSpeedCopy(turn, "zh-CN", mSource);
    expect(zhTurn.text).toBe("· 65.1 tok/s");
    expect(zhTurn.detail).toContain("651 output tokens");
    expect(zhTurn.detail).toContain("120 thinking");
    expect(zhTurn.detail).toContain("10s");
    expect(zhTurn.modelLine).toBe("Model: claude-opus-5-5");
    expect(zhTurn.note).toContain("thinking and tool waits");

    const enTurn = formatTurnSpeedCopy(turn, "en-US", mSource);
    expect(enTurn.text).toBe("· 65.1 tok/s");
    expect(enTurn.detail).toContain("651 output tokens (incl. 120 thinking)");
    expect(enTurn.modelLine).toBe("Model: claude-opus-5-5");

    const fastTurn = computeTurnSpeed(
      makeTurn({
        id: ProviderTurnId.make("turn-2"),
        startedAt: DateTime.makeUnsafe(BASE_MS + 20_000),
        completedAt: DateTime.makeUnsafe(BASE_MS + 25_000),
        model: undefined,
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          inputTokens: 100,
          outputTokens: 590,
          hasSubagents: false,
        },
      }),
    )!;
    expect(formatTurnSpeedCopy(fastTurn, "en-US", mSource).text).toBe("· 118 tok/s");
    expect(formatTurnSpeedCopy(fastTurn, "en-US", mSource).modelLine).toBeNull();

    const singleSummary = summarizeThreadSpeed([makeTurn()])!;
    expect(formatThreadSpeedCopy(singleSummary, "zh-CN", mSource).averageLine).toBeNull();
    expect(formatThreadSpeedCopy(singleSummary, "zh-CN", mSource).value).toBe("65.1 tok/s");

    const multiSummary = summarizeThreadSpeed([
      makeTurn(),
      makeTurn({
        id: ProviderTurnId.make("turn-2"),
        ordinal: 2,
        startedAt: DateTime.makeUnsafe(BASE_MS + 20_000),
        completedAt: DateTime.makeUnsafe(BASE_MS + 25_000),
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          inputTokens: 100,
          outputTokens: 590,
          hasSubagents: false,
        },
      }),
    ])!;
    const zhSummary = formatThreadSpeedCopy(multiSummary, "zh-CN", mSource);
    expect(zhSummary.value).toBe("118 tok/s");
    expect(zhSummary.averageLine).toContain("2 turns");
    expect(zhSummary.averageLine).toContain("1,241 tokens / 15s");

    const enSummary = formatThreadSpeedCopy(multiSummary, "en-US", mSource);
    expect(enSummary.averageLine).toContain("2 turns");
    expect(enSummary.averageLine).toContain("1,241 tokens / 15s");
  });
});
