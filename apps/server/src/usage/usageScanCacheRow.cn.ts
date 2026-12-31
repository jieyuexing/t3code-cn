import type { UsageRecord } from "@t3tools/provider-core/server/usage";

// fork 缓存把请求起止时间插在一小时缓存写入量和模型调用数之间。
const REQUEST_START_INDEX = 14;
const REQUEST_END_INDEX = 15;
export const MODEL_CALLS_INDEX = 16;

export type SerializedUsageRecordTail = readonly [
  unresolvedServiceTierTurnId?: string | null,
  cacheCreation1hTokens?: number,
  requestStartMs?: number | null,
  requestEndMs?: number | null,
  modelCalls?: number,
];

export function encodeUsageRecordTail(record: UsageRecord): SerializedUsageRecordTail {
  const { unresolvedServiceTierTurnId, cacheCreation1hTokens, request, modelCalls } = record;
  if (modelCalls !== undefined && modelCalls > 1) {
    return [
      unresolvedServiceTierTurnId ?? null,
      cacheCreation1hTokens ?? 0,
      request?.startMs ?? null,
      request?.endMs ?? null,
      modelCalls,
    ];
  }
  if (request !== undefined) {
    return [
      unresolvedServiceTierTurnId ?? null,
      cacheCreation1hTokens ?? 0,
      request.startMs,
      request.endMs,
    ];
  }
  if (cacheCreation1hTokens !== undefined) {
    return [unresolvedServiceTierTurnId ?? null, cacheCreation1hTokens];
  }
  return unresolvedServiceTierTurnId === undefined ? [] : [unresolvedServiceTierTurnId];
}

export function decodeCachedRequestSpan(row: readonly unknown[]): UsageRecord["request"] | null {
  const startMs = row[REQUEST_START_INDEX];
  if (startMs == null) return undefined;
  const endMs = row[REQUEST_END_INDEX];
  if (
    typeof startMs !== "number" ||
    !Number.isFinite(startMs) ||
    typeof endMs !== "number" ||
    !Number.isFinite(endMs)
  ) {
    return null;
  }
  return { startMs, endMs };
}

export function sameCachedRequestSpan(
  left: UsageRecord["request"],
  right: UsageRecord["request"],
): boolean {
  return left?.startMs === right?.startMs && left?.endMs === right?.endMs;
}

export function requiresRequestSpanRefresh(
  provider: UsageRecord["provider"],
  version: number,
): boolean {
  return (provider === "codex" && version < 18) || (provider === "pi" && version < 20);
}
