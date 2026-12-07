import type { UsageRequestSpan } from "@t3tools/provider-core/server/usage";

export function piRequestSpan(
  message: { readonly timestamp?: unknown; readonly durationMs?: unknown },
  entryTimestampMs: number,
): UsageRequestSpan | undefined {
  const startMs = message.timestamp;
  if (typeof startMs !== "number" || !Number.isInteger(startMs) || startMs <= 0) {
    return undefined;
  }
  const endMs =
    message.durationMs === undefined
      ? entryTimestampMs
      : typeof message.durationMs === "number" &&
          Number.isFinite(message.durationMs) &&
          message.durationMs > 0
        ? startMs + message.durationMs
        : Number.NaN;
  return Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
    ? { startMs, endMs }
    : undefined;
}
