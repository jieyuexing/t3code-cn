// @effect-diagnostics nodeBuiltinImport:off - mtime-cached local config reads and dynamic modelpace import use Node fs/path/url.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  ProviderInstanceId,
  type ModelSelection,
  type OrchestratorMcpTarget,
  type OrchestratorMcpTaskRole,
  type ProviderOptionSelection,
  type ProviderOptionSelectionValue,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

class DispatchBalancerLoadError extends Schema.TaggedError<DispatchBalancerLoadError>()(
  "DispatchBalancerLoadError",
  { cause: Schema.Defect() },
) {}

import * as ServerConfig from "../config.ts";
import type * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

export const CN_DISPATCH_BALANCER_FILE = "cn-dispatch-balancer.json";

const IN_FLIGHT_LEASE_TTL_MS = 10_000;
const PIN_TARGET_RE = /(?:^|\n)\s*(?:强制模型|锁定模型|pin[_-]?target)\s*[:：]/i;
const LIVE_RUN_STATUSES = new Set(["preparing", "starting", "running"]);

interface BalancerBridgeConfig {
  readonly version: 1;
  readonly enabled: boolean;
  readonly modelpaceEntry: string;
  readonly configPath: string;
  readonly scoresPath?: string | undefined;
}

interface ModelpaceModule {
  readonly normalizeT3ConfigToSnapshot: (
    config: { readonly providers: ReadonlyArray<ServerProvider> },
    now?: number,
  ) => unknown;
  readonly readDispatchRecords: (filePath: string) => ReadonlyArray<unknown>;
  readonly summarizeDispatchScores: (
    records: ReadonlyArray<unknown>,
    scoringConfig?: unknown,
  ) => unknown;
  readonly rebalanceTarget: (input: {
    readonly snapshot: unknown;
    readonly policy: unknown;
    readonly scoresSummary?: unknown;
    readonly requestedTarget?: {
      readonly providerInstanceId?: string;
      readonly model?: string;
      readonly options?: Record<string, unknown>;
    } | null;
    readonly role?: string | null;
    readonly task?: string | null;
    readonly activeCounts?: Record<string, number> | null;
    readonly now?: number;
    readonly pinned?: boolean;
  }) => {
    readonly changed: boolean;
    readonly target: {
      readonly providerInstanceId?: string;
      readonly model?: string;
      readonly options?: Record<string, unknown>;
    } | null;
    readonly slot: string | null;
    readonly task: string | null;
    readonly reason: string;
    readonly selectedCandidateId: string | null;
    readonly originalCandidateId: string | null;
  };
}

interface CachedEntry<T> {
  readonly filePath: string;
  readonly mtimeMs: number;
  readonly size: number;
  readonly value: T;
}

let bridgeCache: CachedEntry<BalancerBridgeConfig | null> | null = null;
let policyCache: CachedEntry<Record<string, unknown>> | null = null;
let scoresCache: CachedEntry<{ readonly scoringKey: string; readonly summary: unknown }> | null =
  null;
const moduleCache = new Map<string, Promise<ModelpaceModule>>();
const inFlightLeases = new Map<string, Array<number>>();

function statSignature(
  filePath: string,
): { readonly mtimeMs: number; readonly size: number } | null {
  try {
    const stat = NodeFS.statSync(filePath);
    if (!stat.isFile()) return null;
    return { mtimeMs: stat.mtimeMs, size: stat.size };
  } catch {
    return null;
  }
}

function readBridgeConfig(stateDir: string): BalancerBridgeConfig | null {
  const filePath = NodePath.join(stateDir, CN_DISPATCH_BALANCER_FILE);
  const sig = statSignature(filePath);
  if (!sig) {
    if (bridgeCache?.filePath === filePath) bridgeCache = null;
    return null;
  }
  if (
    bridgeCache &&
    bridgeCache.filePath === filePath &&
    bridgeCache.mtimeMs === sig.mtimeMs &&
    bridgeCache.size === sig.size
  ) {
    return bridgeCache.value;
  }
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as Record<string, unknown>;
    const valid =
      parsed &&
      parsed.version === 1 &&
      parsed.enabled === true &&
      typeof parsed.modelpaceEntry === "string" &&
      parsed.modelpaceEntry.trim().length > 0 &&
      typeof parsed.configPath === "string" &&
      parsed.configPath.trim().length > 0;
    const value: BalancerBridgeConfig | null = valid
      ? {
          version: 1,
          enabled: true,
          modelpaceEntry: (parsed.modelpaceEntry as string).trim(),
          configPath: (parsed.configPath as string).trim(),
          ...(typeof parsed.scoresPath === "string" && parsed.scoresPath.trim().length > 0
            ? { scoresPath: parsed.scoresPath.trim() }
            : {}),
        }
      : null;
    bridgeCache = { filePath, mtimeMs: sig.mtimeMs, size: sig.size, value };
    return value;
  } catch {
    bridgeCache = { filePath, mtimeMs: sig.mtimeMs, size: sig.size, value: null };
    return null;
  }
}

function readPolicyJson(configPath: string): Record<string, unknown> | null {
  const sig = statSignature(configPath);
  if (!sig) return null;
  if (
    policyCache &&
    policyCache.filePath === configPath &&
    policyCache.mtimeMs === sig.mtimeMs &&
    policyCache.size === sig.size
  ) {
    return policyCache.value;
  }
  const parsed = JSON.parse(NodeFS.readFileSync(configPath, "utf8")) as Record<string, unknown>;
  policyCache = { filePath: configPath, mtimeMs: sig.mtimeMs, size: sig.size, value: parsed };
  return parsed;
}

function loadModelpace(entryPath: string): Promise<ModelpaceModule> {
  const resolved = NodePath.resolve(entryPath);
  let cached = moduleCache.get(resolved);
  if (!cached) {
    cached = import(NodeURL.pathToFileURL(resolved).href) as Promise<ModelpaceModule>;
    moduleCache.set(resolved, cached);
  }
  return cached;
}

function readScoresSummary(
  mod: ModelpaceModule,
  scoresPath: string | undefined,
  scoringConfig: unknown,
): unknown {
  if (!scoresPath) return null;
  const sig = statSignature(scoresPath);
  if (!sig) return null;
  const scoringKey = JSON.stringify(scoringConfig ?? null);
  if (
    scoresCache &&
    scoresCache.filePath === scoresPath &&
    scoresCache.mtimeMs === sig.mtimeMs &&
    scoresCache.size === sig.size &&
    scoresCache.value.scoringKey === scoringKey
  ) {
    return scoresCache.value.summary;
  }
  const records = mod.readDispatchRecords(scoresPath);
  const summary = mod.summarizeDispatchScores(records, scoringConfig);
  scoresCache = {
    filePath: scoresPath,
    mtimeMs: sig.mtimeMs,
    size: sig.size,
    value: { scoringKey, summary },
  };
  return summary;
}

function pruneAndCountLeases(nowMs: number): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const [instanceId, timestamps] of inFlightLeases.entries()) {
    const alive = timestamps.filter((ts) => nowMs - ts < IN_FLIGHT_LEASE_TTL_MS);
    if (alive.length > 0) {
      inFlightLeases.set(instanceId, alive);
      counts[instanceId] = alive.length;
    } else {
      inFlightLeases.delete(instanceId);
    }
  }
  return counts;
}

function recordInFlightLease(instanceId: string, nowMs: number): void {
  const existing = inFlightLeases.get(instanceId) ?? [];
  existing.push(nowMs);
  inFlightLeases.set(instanceId, existing);
}

/** 仅用于单测隔离清理内存态，不影响生产行为。 */
export function resetDispatchBalancerStateForTests(): void {
  bridgeCache = null;
  policyCache = null;
  scoresCache = null;
  inFlightLeases.clear();
}

function optionListToRecord(
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
): Record<string, ProviderOptionSelectionValue> | undefined {
  if (!options || options.length === 0) return undefined;
  const record: Record<string, ProviderOptionSelectionValue> = {};
  for (const opt of options) {
    record[opt.id] = opt.value;
  }
  return record;
}

function recordToOptionList(
  record: Record<string, unknown> | undefined,
): ReadonlyArray<ProviderOptionSelection> | undefined {
  if (!record) return undefined;
  const list: Array<ProviderOptionSelection> = [];
  for (const [id, value] of Object.entries(record)) {
    if (typeof value === "string" || typeof value === "boolean") {
      list.push({ id, value });
    }
  }
  return list.length > 0 ? list : undefined;
}

const resolveStateDir = Effect.fn("cn.dispatchBalancer.resolveStateDir")(function* (
  explicitStateDir?: string,
) {
  if (explicitStateDir) return explicitStateDir;
  const configOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  if (Option.isSome(configOpt)) return configOpt.value.stateDir;
  const fromEnv = yield* Config.option(Config.String("T3_STATE_DIR")).pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  if (Option.isSome(fromEnv) && fromEnv.value.trim().length > 0) {
    return NodePath.resolve(fromEnv.value.trim());
  }
  return NodePath.join(NodeOS.homedir(), ".t3", "userdata");
});

type ActiveThreadReader = Pick<
  ThreadManagementService.ThreadManagementServiceShape,
  "listActiveShellIndex" | "readShellSnapshot"
>;

const collectActiveInstanceCounts = Effect.fn("cn.dispatchBalancer.collectActiveInstanceCounts")(
  function* (threadManagement: ActiveThreadReader | undefined, nowMs: number) {
    const counts = pruneAndCountLeases(nowMs);
    if (!threadManagement) return counts;
    const index = yield* threadManagement
      .listActiveShellIndex()
      .pipe(
        Effect.orElseSucceed(
          () => [] as ReadonlyArray<{ readonly id: never; readonly mayBeLive: boolean }>,
        ),
      );
    const liveIds = index.filter((entry) => entry.mayBeLive).map((entry) => entry.id);
    if (liveIds.length === 0) return counts;
    const snapshotEffect = yield* threadManagement
      .readShellSnapshot({ location: "active", threadIds: liveIds })
      .pipe(Effect.orElseSucceed(() => null));
    if (!snapshotEffect) return counts;
    const snapshot = yield* snapshotEffect.pipe(Effect.orElseSucceed(() => null));
    if (!snapshot) return counts;
    for (const shell of snapshot.threads) {
      if (shell.activeRunId !== null && LIVE_RUN_STATUSES.has(shell.status)) {
        const inst = shell.providerInstanceId;
        counts[inst] = (counts[inst] ?? 0) + 1;
      }
    }
    return counts;
  },
);

function hasPinDirective(text: string | undefined): boolean {
  return typeof text === "string" && PIN_TARGET_RE.test(text);
}

const balanceDelegatedTargetCore = Effect.fn("cn.dispatchBalancer.balanceDelegatedTarget")(
  function* (input: {
    readonly target: OrchestratorMcpTarget | undefined;
    readonly taskText: string;
    readonly role?: OrchestratorMcpTaskRole | undefined;
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly threadManagement?: ActiveThreadReader | undefined;
    readonly stateDir?: string | undefined;
    readonly nowMs?: number | undefined;
  }) {
    const nowMs = input.nowMs ?? (yield* Clock.currentTimeMillis);
    const stateDir = yield* resolveStateDir(input.stateDir);
    const bridge = readBridgeConfig(stateDir);
    if (!bridge) return input.target;

    const pinned = hasPinDirective(input.taskText);
    const policy = readPolicyJson(bridge.configPath);
    if (!policy) return input.target;

    const mod = yield* Effect.tryPromise({
      try: () => loadModelpace(bridge.modelpaceEntry),
      catch: (cause) => new DispatchBalancerLoadError({ cause }),
    });
    const snapshot = mod.normalizeT3ConfigToSnapshot({ providers: input.providers }, nowMs);
    const scoresSummary = readScoresSummary(mod, bridge.scoresPath, policy.scoring);
    const activeCounts = yield* collectActiveInstanceCounts(input.threadManagement, nowMs);

    const requestedOptions = optionListToRecord(input.target?.options);
    const result = mod.rebalanceTarget({
      snapshot,
      policy,
      scoresSummary,
      requestedTarget: input.target
        ? {
            ...(input.target.providerInstanceId !== undefined
              ? { providerInstanceId: input.target.providerInstanceId }
              : {}),
            ...(input.target.model !== undefined ? { model: input.target.model } : {}),
            ...(requestedOptions !== undefined ? { options: requestedOptions } : {}),
          }
        : null,
      role: input.role ?? null,
      activeCounts,
      now: nowMs,
      pinned,
    });

    const chosenInstance = result.changed
      ? result.target?.providerInstanceId
      : input.target?.providerInstanceId;
    if (chosenInstance) {
      recordInFlightLease(chosenInstance, nowMs);
    }

    if (!result.changed || !result.target?.providerInstanceId) {
      return input.target;
    }

    const mappedOptions = recordToOptionList(result.target.options);
    const nextTarget: OrchestratorMcpTarget = {
      ...input.target,
      providerInstanceId: ProviderInstanceId.make(result.target.providerInstanceId),
      ...(result.target.model !== undefined ? { model: result.target.model } : {}),
      ...(mappedOptions !== undefined
        ? { options: mappedOptions }
        : input.target?.options !== undefined
          ? { options: [] }
          : {}),
    };

    yield* Effect.logInfo("cn.dispatchBalancer rebalanced delegate_task target", {
      slot: result.slot,
      task: result.task,
      reason: result.reason,
      fromInstance: input.target?.providerInstanceId ?? null,
      fromModel: input.target?.model ?? null,
      toInstance: nextTarget.providerInstanceId,
      toModel: nextTarget.model ?? null,
      activeCounts,
    });

    return nextTarget;
  },
);

/**
 * B-1 均衡入口（delegate_task）：
 * 仅当 <stateDir>/cn-dispatch-balancer.json 存在且 enabled=true 时生效；
 * 任何读盘/加载/计算异常一律 fail-open 返回原 target。
 */
export const balanceDelegatedTarget = (
  input: Parameters<typeof balanceDelegatedTargetCore>[0],
): Effect.Effect<OrchestratorMcpTarget | undefined> =>
  balanceDelegatedTargetCore(input).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("cn.dispatchBalancer failed open on delegate_task", {
        error: Cause.pretty(cause),
      }).pipe(Effect.as(input.target)),
    ),
  );

const balanceScheduledModelSelectionCore = Effect.fn(
  "cn.dispatchBalancer.balanceScheduledModelSelection",
)(function* (input: {
  readonly modelSelection: ModelSelection;
  readonly prompt: string;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly threadManagement?: ActiveThreadReader | undefined;
  readonly stateDir?: string | undefined;
  readonly nowMs?: number | undefined;
}) {
  const nowMs = input.nowMs ?? (yield* Clock.currentTimeMillis);
  const stateDir = yield* resolveStateDir(input.stateDir);
  const bridge = readBridgeConfig(stateDir);
  if (!bridge) return input.modelSelection;

  const pinned = hasPinDirective(input.prompt);
  const policy = readPolicyJson(bridge.configPath);
  if (!policy) return input.modelSelection;

  const mod = yield* Effect.tryPromise({
    try: () => loadModelpace(bridge.modelpaceEntry),
    catch: (cause) => new DispatchBalancerLoadError({ cause }),
  });
  const snapshot = mod.normalizeT3ConfigToSnapshot({ providers: input.providers }, nowMs);
  const scoresSummary = readScoresSummary(mod, bridge.scoresPath, policy.scoring);
  const activeCounts = yield* collectActiveInstanceCounts(input.threadManagement, nowMs);

  const requestedOptions = optionListToRecord(input.modelSelection.options);
  const result = mod.rebalanceTarget({
    snapshot,
    policy,
    scoresSummary,
    requestedTarget: {
      providerInstanceId: input.modelSelection.instanceId,
      model: input.modelSelection.model,
      ...(requestedOptions !== undefined ? { options: requestedOptions } : {}),
    },
    task: "general",
    activeCounts,
    now: nowMs,
    pinned,
  });

  const chosenInstance = result.changed
    ? result.target?.providerInstanceId
    : input.modelSelection.instanceId;
  if (chosenInstance) {
    recordInFlightLease(chosenInstance, nowMs);
  }

  if (!result.changed || !result.target?.providerInstanceId || !result.target.model) {
    return input.modelSelection;
  }

  const mappedOptions = recordToOptionList(result.target.options);
  const nextSelection: ModelSelection = {
    instanceId: ProviderInstanceId.make(result.target.providerInstanceId),
    model: result.target.model,
    ...(mappedOptions !== undefined ? { options: mappedOptions } : {}),
  };

  yield* Effect.logInfo("cn.dispatchBalancer rebalanced scheduled task modelSelection", {
    slot: result.slot,
    reason: result.reason,
    fromInstance: input.modelSelection.instanceId,
    fromModel: input.modelSelection.model,
    toInstance: nextSelection.instanceId,
    toModel: nextSelection.model,
    activeCounts,
  });

  return nextSelection;
});

/**
 * B-1 均衡入口（仅新建线程模式的定时任务）：
 * 绑定固定线程的定时任务走 sendBound，不经过本入口。
 */
export const balanceScheduledModelSelection = (
  input: Parameters<typeof balanceScheduledModelSelectionCore>[0],
): Effect.Effect<ModelSelection> =>
  balanceScheduledModelSelectionCore(input).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("cn.dispatchBalancer failed open on scheduled task", {
        error: Cause.pretty(cause),
      }).pipe(Effect.as(input.modelSelection)),
    ),
  );
