import type { SpeedRanking } from "@t3tools/shared/usageSpeed";
import { describe, expect, it } from "vite-plus/test";

import {
  foldSpeedRows,
  formatRate,
  modelDisplayName,
  speedBarShares,
  speedBarValue,
  speedModelLabel,
} from "./usageSpeedView";

const ranking = (overrides: Partial<SpeedRanking>): SpeedRanking => ({
  provider: "claude",
  model: "claude-opus-5-5",
  tier: undefined,
  requests: 100,
  longRequests: 40,
  shortRequests: 10,
  outputTokens: 1_000_000,
  firstMs: 0,
  lastMs: 1,
  longRate: 92.7,
  allRate: 70,
  shortSeconds: 3.8,
  lowSample: false,
  dispatch: null,
  ...overrides,
});

describe("usage speed view", () => {
  it("falls back to the all-request speed, marked thin, when no long request exists", () => {
    expect(speedBarValue(ranking({ longRate: null, allRate: 55 }))).toEqual({
      value: 55,
      thin: true,
    });
    expect(speedBarValue(ranking({ lowSample: true }))).toEqual({ value: 92.7, thin: true });
  });

  it("scales bars to the fastest row", () => {
    expect(
      speedBarShares([
        ranking({ longRate: 200 }),
        ranking({ longRate: 50 }),
        ranking({ longRate: null, allRate: 0 }),
      ]),
    ).toEqual([1, 0.25, 0]);
  });

  it("formats rates and tier labels", () => {
    expect(formatRate(92.74)).toBe("92.7");
    expect(formatRate(124.6)).toBe("125");
    expect(speedModelLabel(ranking({ tier: "fast" }))).toBe("Claude Opus 5.5 (fast)");
  });

  it("folds rows with few long samples behind a toggle and lists them after the rest", () => {
    const rows = [
      ranking({ model: "claude-opus-5-5", longRate: 90 }),
      ranking({ model: "gemini-pro-orchestrator-neon", longRate: 300, lowSample: true }),
      ranking({ model: "claude-sonnet-5-5", longRate: 60 }),
      ranking({ model: "gpt-5.6-terra", longRate: null, lowSample: true }),
    ];
    const names = (listed: readonly SpeedRanking[]) => listed.map((row) => row.model);
    const collapsed = foldSpeedRows(rows, false);
    expect(names(collapsed.rows)).toEqual(["claude-opus-5-5", "claude-sonnet-5-5"]);
    expect(collapsed.folded).toBe(2);
    const expanded = foldSpeedRows(rows, true);
    expect(names(expanded.rows)).toEqual([
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "gemini-pro-orchestrator-neon",
      "gpt-5.6-terra",
    ]);
    expect(expanded.folded).toBe(2);
  });

  it("folds nothing when no row has enough samples", () => {
    const rows = [ranking({ lowSample: true }), ranking({ model: "x", lowSample: true })];
    expect(foldSpeedRows(rows, false)).toEqual({ rows, folded: 0 });
  });
});

describe("modelDisplayName", () => {
  it.each([
    ["claude-opus-5-5", "Claude Opus 5.5"],
    ["claude-sonnet-5", "Claude Sonnet 5"],
    ["claude-fable-5-2", "Claude Fable 5.2"],
    ["claude-haiku-4-5-20251001", "Claude Haiku 4.5"],
    ["gpt-6.1-sol", "GPT-6.1 Sol"],
    ["gpt-6-astra", "GPT-6 Astra"],
    ["gpt-5.6-terra", "GPT-5.6 Terra"],
    ["gpt-oss-120b-medium", "GPT-OSS 120B (medium)"],
    ["gemini-4-argon-high", "Gemini 4 Argon (high)"],
    ["gemini-3.8-flash-high", "Gemini 3.8 Flash (high)"],
    ["claude-sonnet-5-5-high", "Claude Sonnet 5.5 (high)"],
    ["deepseek-flash", "DeepSeek V4.1 Flash"],
    ["deepseek-v4-pro", "DeepSeek V4 Pro"],
    ["grok-4.6-build", "Grok 4.6"],
    ["deepseek/deepseek-flash", "DeepSeek V4.1 Flash"],
  ])("turns %s into %s", (id, name) => {
    expect(modelDisplayName(id)).toBe(name);
  });
});
