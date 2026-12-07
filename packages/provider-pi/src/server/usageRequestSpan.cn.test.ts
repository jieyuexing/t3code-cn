import { describe, expect, it } from "@effect/vitest";

import { piUsageFormat } from "./usage.ts";

const START_MS = 1_796_285_032_773;
const END_ISO = "2026-12-03T08:04:01.070Z";
const END_MS = Date.parse(END_ISO);

const assistantEntry = (
  messageOverrides: Record<string, unknown> = {},
  entryTimestamp = END_ISO,
) => ({
  type: "message",
  id: "msg-1",
  timestamp: entryTimestamp,
  message: {
    role: "assistant",
    provider: "lmstudio",
    model: "qwen4-35b-a3b",
    timestamp: START_MS,
    durationMs: 8296,
    usage: {
      input: 100,
      output: 1200,
      cacheRead: 20,
      cacheWrite: 0,
      reasoning: 100,
      cost: { total: 0 },
    },
    ...messageOverrides,
  },
});

function parseLines(...entries: readonly unknown[]) {
  const state = piUsageFormat.state!.initial();
  return entries.flatMap((entry) => piUsageFormat.parseLine(JSON.stringify(entry), state));
}

describe("piUsageFormat request spans", () => {
  it("extracts request span from message.timestamp and message.durationMs", () => {
    const entry = assistantEntry();
    const records = parseLines({ type: "session", id: "pi-session" }, entry);
    expect(records).toHaveLength(1);
    expect(records[0]?.request).toEqual({
      startMs: START_MS,
      endMs: START_MS + 8296,
    });
    expect(piUsageFormat.selectFields.message).toMatchObject({
      timestamp: true,
      durationMs: true,
    });
    const projectedState = piUsageFormat.state!.initial();
    const projected = piUsageFormat.parseProjected(entry, projectedState);
    expect(projected[0]?.request).toEqual({
      startMs: START_MS,
      endMs: START_MS + 8296,
    });
  });

  it("falls back to entry.timestamp when durationMs is missing and entry is later", () => {
    const entry = assistantEntry();
    delete (entry.message as Record<string, unknown>)["durationMs"];
    const records = parseLines({ type: "session", id: "pi-session" }, entry);
    expect(records).toHaveLength(1);
    expect(records[0]?.request).toEqual({
      startMs: START_MS,
      endMs: END_MS,
    });

    const nonForward = assistantEntry({ timestamp: END_MS }, END_ISO);
    delete (nonForward.message as Record<string, unknown>)["durationMs"];
    expect(parseLines(nonForward)[0]?.request).toBeUndefined();
  });

  it.each<readonly [string, Record<string, unknown>]>([
    ["negative durationMs", { durationMs: -50 }],
    ["zero durationMs", { durationMs: 0 }],
    ["non-numeric durationMs", { durationMs: "8296" }],
    ["null durationMs", { durationMs: null }],
    ["non-integer message.timestamp", { timestamp: START_MS + 0.5 }],
    ["non-positive message.timestamp", { timestamp: 0 }],
    ["missing message.timestamp", { timestamp: undefined }],
  ])("omits request without dropping usage for %s", (_label, overrides) => {
    const entry = assistantEntry(overrides);
    if ("timestamp" in overrides && overrides["timestamp"] === undefined) {
      delete (entry.message as Record<string, unknown>)["timestamp"];
    }
    const records = parseLines({ type: "session", id: "pi-session" }, entry);
    expect(records).toHaveLength(1);
    expect(records[0]?.totals.outputTokens).toBe(1200);
    expect(records[0]?.request).toBeUndefined();
  });

  it("never attaches request spans to toolResult, compaction, branch_summary, or usage entries", () => {
    const records = parseLines(
      { type: "session", id: "pi-session" },
      {
        type: "message",
        id: "tool-1",
        timestamp: END_ISO,
        message: {
          role: "toolResult",
          timestamp: START_MS,
          durationMs: 120,
          usage: { input: 5, output: 10 },
        },
      },
      {
        type: "compaction",
        id: "cmp-1",
        timestamp: END_ISO,
        usage: { input: 50, output: 100 },
      },
      {
        type: "branch_summary",
        id: "br-1",
        timestamp: END_ISO,
        usage: { input: 40, output: 80 },
      },
      {
        type: "usage",
        id: "usg-1",
        timestamp: END_ISO,
        provider: "lmstudio",
        model: "qwen4-35b-a3b",
        usage: { input: 30, output: 60 },
      },
    );
    expect(records).toHaveLength(4);
    for (const record of records) {
      expect(record.request).toBeUndefined();
    }
  });
});
