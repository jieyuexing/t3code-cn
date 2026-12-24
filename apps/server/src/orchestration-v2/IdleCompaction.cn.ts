import {
  type IdleCompactionMode,
  resolveIdleCompaction,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import {
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { COMPACTION_SUGGESTION_MIN_TOKENS } from "@t3tools/shared/claudeCompaction";
import * as DateTime from "effect/DateTime";

// Antigravity 不上报 promptCacheExpiresAt；实测其提示缓存约 60 分钟过期，完成 55 分钟后触发压缩。
const ANTIGRAVITY_IDLE_DELAY_MS = 55 * 60_000;
const ANTIGRAVITY_CACHE_TTL_MS = 60 * 60_000;

type IdleCompactionSettings = Pick<
  ServerSettings,
  "providerInstances" | "compactIdleThreads" | "idleCompaction"
>;

export function antigravityIdleCompactionWindowCn(
  latestRun: Pick<OrchestrationV2Run, "id" | "completedAt">,
  providerThread: Pick<OrchestrationV2ProviderThread, "contextUsage">,
  nowMs: number,
): {
  readonly runId: OrchestrationV2Run["id"];
  readonly startMs: number;
  readonly endMs: number;
} | null {
  if (latestRun.completedAt === null) return null;
  if ((providerThread.contextUsage?.usedTokens ?? 0) < COMPACTION_SUGGESTION_MIN_TOKENS) {
    return null;
  }
  const completedMs = DateTime.toEpochMillis(latestRun.completedAt);
  const startMs = completedMs + ANTIGRAVITY_IDLE_DELAY_MS;
  const endMs = completedMs + ANTIGRAVITY_CACHE_TTL_MS;
  if (!Number.isFinite(completedMs) || nowMs >= endMs) return null;
  return { runId: latestRun.id, startMs, endMs };
}

export function isAntigravityInstanceCn(
  settings: Pick<ServerSettings, "providerInstances">,
  instanceId: ProviderInstanceId,
): boolean {
  return Object.hasOwn(settings.providerInstances, instanceId)
    ? settings.providerInstances[instanceId]?.driver === "antigravity"
    : instanceId === "antigravity";
}

// Antigravity 无独立闲置压缩设置与 onReturn 弹窗，仅全局为 beforeCacheExpires 时启用 55 分钟定时（onReturn 下有意跳过，含 continue 定时任务）。
export function resolveIdleCompactionCn(
  settings: IdleCompactionSettings,
  instanceId: ProviderInstanceId,
): IdleCompactionMode {
  const mode = resolveIdleCompaction(settings, instanceId);
  if (isAntigravityInstanceCn(settings, instanceId)) {
    return mode === "beforeCacheExpires" ? "beforeCacheExpires" : "off";
  }
  return mode;
}
