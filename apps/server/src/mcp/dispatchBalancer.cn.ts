// oxlint-disable effecttsgo/node-builtin-import -- mtime-cached local config reads and dynamic modelpace import use Node fs/path/url.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  OrchestratorMcpFailure,
  type OrchestratorMcpTarget,
  type OrchestratorMcpTaskRole,
} from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { carriesCompanyData } from "@t3tools/contracts/threadTags";
import {
  isDelegatedAppThread,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type ProviderOptionSelection,
  type ProviderOptionSelectionValue,
} from "@t3tools/contracts/model";
import { type Project } from "@t3tools/contracts/project";
import { type ServerProvider } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

class DispatchBalancerLoadError extends Schema.TaggedError<DispatchBalancerLoadError>()(
  "DispatchBalancerLoadError",
  { cause: Schema.Defect() },
) {}

import * as ServerConfig from "../config.ts";
import type * as ProjectService from "../project/ProjectService.ts";
import {
  AUTO_TAGS_FILE,
  makeAutoTagsLoader,
  matchAutoTagMetadataRule,
  matchAutoTagRule,
  type AutoTagsDocument,
} from "../orchestration-v2/autoTagReactor.cn.ts";
import type * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

export const CN_DISPATCH_BALANCER_FILE = "cn-dispatch-balancer.json";

const IN_FLIGHT_LEASE_TTL_MS = 10_000;
const PIN_TARGET_RE = /(?:^|\n)\s*(?:强制模型|锁定模型|pin[_-]?target)\s*[:：]/i;
const LIVE_RUN_STATUSES = new Set(["preparing", "starting", "running"]);

interface BalancerBridgeConfig {
  readonly version: 1;
  /** Only B-1 balancing follows it; the tier checks read `configPath` either way. */
  readonly enabled: boolean;
  readonly modelpaceEntry: string;
  readonly configPath: string;
  readonly scoresPath?: string | undefined;
}

interface FailoverCandidate {
  readonly id?: string;
  readonly instanceId: string;
  readonly model: string;
  readonly enabled?: boolean;
}

interface ModelpaceModule {
  readonly normalizeT3ConfigToSnapshot: (
    config: { readonly providers: ReadonlyArray<ServerProvider> },
    now?: number,
  ) => { readonly instances: Readonly<Record<string, unknown>> };
  readonly normalizePolicy: (policy: unknown) => {
    readonly instances: Readonly<Record<string, unknown>>;
    readonly slots: Readonly<
      Record<string, { readonly candidates: ReadonlyArray<FailoverCandidate> } | undefined>
    >;
    readonly pacing: unknown;
  };
  readonly evaluateInstanceCandidate: (input: {
    readonly instance: unknown;
    readonly instancePolicy: unknown;
    readonly candidate: FailoverCandidate;
    readonly pacingConfig: unknown;
    readonly now: number;
  }) => {
    readonly quotaState: string;
    readonly freshness: string;
    readonly applicableWindows: ReadonlyArray<unknown>;
    readonly blockers: ReadonlyArray<{ readonly state: string; readonly resetsAt: string | null }>;
  };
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
    readonly tier?: string | null;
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
  readonly failoverTarget?: (input: {
    readonly snapshot: unknown;
    readonly policy: unknown;
    readonly scoresSummary?: unknown;
    readonly currentTarget?: {
      readonly providerInstanceId?: string;
      readonly model?: string;
      readonly options?: Record<string, unknown>;
    } | null;
    readonly role?: string | null;
    readonly task?: string | null;
    readonly slot?: string | null;
    readonly tier?: string | null;
    readonly activeCounts?: Record<string, number> | null;
    readonly now?: number;
    readonly trigger?: "usage_limit" | "turn_boundary" | "provider_failure";
    readonly resetAt?: string | null;
    readonly minResetWaitMinutes?: number;
    readonly excludedInstanceIds?: ReadonlyArray<string>;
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
    readonly trigger: string;
    readonly resetWaitMinutes: number | null;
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
const autoTagLoaders = new Map<string, () => AutoTagsDocument>();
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
      typeof parsed.modelpaceEntry === "string" &&
      parsed.modelpaceEntry.trim().length > 0 &&
      typeof parsed.configPath === "string" &&
      parsed.configPath.trim().length > 0;
    const value: BalancerBridgeConfig | null = valid
      ? {
          version: 1,
          enabled: parsed.enabled === true,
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
  autoTagLoaders.clear();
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
    /** Only candidates that may take this tier's work; omitted, modelpace uses the config's default. */
    readonly tier?: string | undefined;
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly threadManagement?: ActiveThreadReader | undefined;
    readonly stateDir?: string | undefined;
    readonly nowMs?: number | undefined;
  }) {
    const nowMs = input.nowMs ?? (yield* Clock.currentTimeMillis);
    const stateDir = yield* resolveStateDir(input.stateDir);
    const bridge = readBridgeConfig(stateDir);
    if (!bridge?.enabled) return input.target;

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
      tier: input.tier ?? null,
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
  if (!bridge?.enabled) return input.modelSelection;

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

// 档位与派活权：档位表是 dispatch.json 各实例的 modelTiers（"*" 为该通道其他模型），
// 主控上限是 slots.lead.maxTier；口径见总仓 host/docs/TASK-TEMPLATES.md「公司资料交给 AI 的条件与档位」。
const COMPANY_DATA_TAG = "etech";
const COMPANY_DATA_MAX_TIER = "T3";
const TEXT_PATH_RE = /(?:^|[^\w./~:-])(~?\/[^\s`'"<>()（）「」【】，。；、]+)/gu;
const TRAILING_PUNCTUATION_RE = /[.,;:!?：！？]+$/u;

type TierPolicy = {
  readonly tiers: ReadonlyArray<string>;
  readonly instances: Record<string, unknown>;
  readonly leadMaxTier: string | null;
};

type DispatchSelection = Pick<ModelSelection, "instanceId" | "model">;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readPolicyJsonOrNull(configPath: string): Record<string, unknown> | null {
  try {
    return readPolicyJson(configPath);
  } catch {
    return null;
  }
}

function tierPolicyOf(policy: Record<string, unknown> | null): TierPolicy | null {
  const tiers = policy?.tiers;
  const instances = asRecord(policy?.instances);
  if (!Array.isArray(tiers) || instances === undefined) return null;
  const leadMaxTier = asRecord(asRecord(policy?.slots)?.lead)?.maxTier;
  return {
    tiers: tiers.filter((tier): tier is string => typeof tier === "string"),
    instances,
    leadMaxTier: typeof leadMaxTier === "string" ? leadMaxTier : null,
  };
}

const readTierPolicy = Effect.fn("cn.dispatchAuthority.readTierPolicy")(function* (
  explicitStateDir: string | undefined,
) {
  const bridge = readBridgeConfig(yield* resolveStateDir(explicitStateDir));
  return bridge ? tierPolicyOf(readPolicyJsonOrNull(bridge.configPath)) : null;
});

/** What the Assistant settings page shows; `universe render` writes these files, so it is read-only. */
export const dispatchBalancerStatusCn = Effect.fn("cn.dispatchBalancer.status")(function* (
  stateDir: string,
) {
  const bridge = readBridgeConfig(stateDir);
  const policy = yield* readTierPolicy(stateDir);
  const leadTiers =
    policy === null || policy.leadMaxTier === null || !policy.tiers.includes(policy.leadMaxTier)
      ? null
      : policy.tiers.slice(0, policy.tiers.indexOf(policy.leadMaxTier) + 1);
  return {
    bridgeFile: NodePath.join(stateDir, CN_DISPATCH_BALANCER_FILE),
    configured: bridge !== null,
    enabled: bridge?.enabled === true,
    configPath: bridge?.configPath ?? null,
    leadTiers,
  };
});

function tierOf(policy: TierPolicy, selection: DispatchSelection): string | null {
  const modelTiers = asRecord(asRecord(policy.instances[selection.instanceId])?.modelTiers);
  if (modelTiers === undefined) return null;
  const tier = modelTiers[selection.model.replace(/\[.*\]$/u, "")] ?? modelTiers["*"];
  return typeof tier === "string" && policy.tiers.includes(tier) ? tier : null;
}

const describeSelection = (selection: DispatchSelection) =>
  `${selection.instanceId}·${selection.model}`;

/**
 * 派活权：发起线程当前的模型低于 lead.maxTier 时拒绝 delegate_task、t3_thread_launch、create_threads。
 * 没有发起线程（界面、外部客户端）、读不到配置或认不出模型时放行并记日志，与总仓派活权 Hook 一致。
 */
export const refuseDispatchBelowLead = Effect.fn("cn.dispatchAuthority.refuseDispatchBelowLead")(
  function* (operation: string, selection: DispatchSelection | undefined, stateDir?: string) {
    if (selection === undefined) return;
    const policy = yield* readTierPolicy(stateDir);
    const tier = policy === null ? null : tierOf(policy, selection);
    if (policy === null || policy.leadMaxTier === null || tier === null) {
      yield* Effect.logWarning("cn.dispatchAuthority allowed: tier unknown", {
        operation,
        instanceId: selection.instanceId,
        model: selection.model,
        reason:
          policy === null
            ? "dispatch.json unreadable"
            : policy.leadMaxTier === null
              ? "slots.lead.maxTier missing"
              : "model not in modelTiers",
      });
      return;
    }
    const allowed = policy.tiers.slice(0, policy.tiers.indexOf(policy.leadMaxTier) + 1);
    if (allowed.includes(tier)) return;
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message:
        `派活只限主控档位 ${allowed.join("/")}；当前会话 ${describeSelection(selection)} 是 ${tier}，只接活、不往下派` +
        "（delegate_task、t3_thread_launch、create_threads 都算派活）。" +
        "需要拆出去的部分写进回执交回主控线程，由主控派发。",
    });
  },
);

export interface CompanyDataContext {
  readonly threadTags?: ReadonlyArray<string> | undefined;
  readonly threadTitle?: string | undefined;
  readonly projectTitle?: string | null | undefined;
  readonly workspaceRoot: string | null;
  readonly worktreePath: string | null;
  /** Where the work runs. */
  readonly cwd?: string | undefined;
  /** The task or first message: its absolute paths and remote commands count as targets too. */
  readonly text?: string | undefined;
}

function pathsInText(text: string, homeDir: string): Array<string> {
  return Array.from(text.matchAll(TEXT_PATH_RE), (match) => {
    const raw = (match[1] ?? "").replace(TRAILING_PUNCTUATION_RE, "");
    return NodePath.resolve(raw.startsWith("~/") ? NodePath.join(homeDir, raw.slice(2)) : raw);
  });
}

/** 公司资料规则与历史撤标记录互相独立。 */
const findCompanyData = Effect.fn("cn.dispatchAuthority.findCompanyData")(function* (
  context: CompanyDataContext,
  explicitStateDir?: string,
) {
  if (carriesCompanyData(context.threadTags ?? []))
    return "发起线程带公司资料保护标记（cn:company 或旧 ETECH 标记）";
  const filePath = NodePath.join(yield* resolveStateDir(explicitStateDir), AUTO_TAGS_FILE);
  let load = autoTagLoaders.get(filePath);
  if (load === undefined) {
    load = makeAutoTagsLoader(filePath);
    autoTagLoaders.set(filePath, load);
  }
  const rules = load().rules.filter((rule) => rule.tag.toLowerCase() === COMPANY_DATA_TAG);
  const paths = [
    ...(context.cwd === undefined ? [] : [NodePath.resolve(context.cwd)]),
    ...pathsInText(context.text ?? "", NodeOS.homedir()),
  ];
  for (const rule of rules) {
    if (
      matchAutoTagMetadataRule(rule, {
        title: context.threadTitle ?? "",
        projectTitle: context.projectTitle ?? null,
      })
    ) {
      return "发起线程标题或项目名命中 ETECH 规则";
    }
    if (
      matchAutoTagRule(
        rule,
        { paths, mcpTool: null, commandPatternText: context.text ?? null },
        { workspaceRoot: context.workspaceRoot, worktreePath: context.worktreePath },
      )
    ) {
      return "目标目录或任务里的路径、远端命令命中 ETECH 规则";
    }
  }
  return null;
});

/**
 * 公司资料不进 T4：目标档位低于 T3 且任务命中 ETECH 时，有 `reroute` 就请 B-1 均衡器在 T0–T3 候选里改派，
 * 返回新目标与说明；改派不成或没有 `reroute` 则拒绝。读不到配置或认不出目标档位时放行并记日志。
 */
export const guardCompanyDataTarget = Effect.fn("cn.dispatchAuthority.guardCompanyDataTarget")(
  function* (input: {
    readonly operation: string;
    readonly target: DispatchSelection;
    /** Read only when the target may be too low, so ordinary dispatches skip the project lookup. */
    readonly context: Effect.Effect<CompanyDataContext>;
    readonly reroute?:
      | {
          readonly taskText: string;
          readonly role?: OrchestratorMcpTaskRole | undefined;
          readonly providers: ReadonlyArray<ServerProvider>;
          readonly threadManagement?: ActiveThreadReader | undefined;
          readonly nowMs?: number | undefined;
        }
      | undefined;
    readonly stateDir?: string | undefined;
  }) {
    const policy = yield* readTierPolicy(input.stateDir);
    const tier = policy === null ? null : tierOf(policy, input.target);
    const ceiling = policy?.tiers.indexOf(COMPANY_DATA_MAX_TIER) ?? -1;
    if (policy === null || tier === null || ceiling < 0) {
      yield* Effect.logWarning("cn.dispatchAuthority allowed target: tier unknown", {
        operation: input.operation,
        instanceId: input.target.instanceId,
        model: input.target.model,
      });
      return null;
    }
    if (policy.tiers.indexOf(tier) <= ceiling) return null;
    const reason = yield* findCompanyData(yield* input.context, input.stateDir);
    if (reason === null) return null;
    const rerouted =
      input.reroute === undefined
        ? undefined
        : yield* balanceDelegatedTarget({
            ...input.reroute,
            target: undefined,
            tier: COMPANY_DATA_MAX_TIER,
            stateDir: input.stateDir,
          });
    const reroutedSelection =
      rerouted?.providerInstanceId === undefined || rerouted.model === undefined
        ? undefined
        : { instanceId: rerouted.providerInstanceId, model: rerouted.model };
    const reroutedTier = reroutedSelection === undefined ? null : tierOf(policy, reroutedSelection);
    const refused = `公司资料（${reason}）只给 T0–${COMPANY_DATA_MAX_TIER}；目标 ${describeSelection(input.target)} 是 ${tier}`;
    if (
      rerouted === undefined ||
      reroutedSelection === undefined ||
      reroutedTier === null ||
      policy.tiers.indexOf(reroutedTier) > ceiling
    ) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: `${refused}，已拒绝。请改派 T0–${COMPANY_DATA_MAX_TIER} 的目标。`,
      });
    }
    const note = `${refused}，B-1 均衡器已改派到 ${describeSelection(reroutedSelection)}（${reroutedTier}）。`;
    yield* Effect.logInfo("cn.dispatchAuthority rerouted company data off a low tier", {
      operation: input.operation,
      note,
    });
    return { target: rerouted, note };
  },
);

/** 发起线程那一侧的判断依据：线程标签与标题、所在项目、工作目录与任务正文。 */
export const threadCompanyDataContext = Effect.fn("cn.dispatchAuthority.threadCompanyDataContext")(
  function* (input: {
    readonly thread: Pick<
      OrchestrationV2ThreadShell,
      "tags" | "title" | "projectId" | "worktreePath"
    >;
    readonly projects: Pick<ProjectService.ProjectService["Service"], "getById">;
    readonly cwd: string | undefined;
    readonly text: string | undefined;
  }) {
    const project = Option.getOrUndefined(
      yield* input.projects
        .getById(input.thread.projectId)
        .pipe(Effect.orElseSucceed(() => Option.none<Project>())),
    );
    return {
      threadTags: input.thread.tags,
      threadTitle: input.thread.title,
      projectTitle: project?.title ?? null,
      workspaceRoot: project?.workspaceRoot ?? null,
      worktreePath: input.thread.worktreePath,
      cwd: input.cwd,
      text: input.text,
    } satisfies CompanyDataContext;
  },
);

/** 把改派说明放进 delegate_task 返回的 `next`，调用方不用另读日志。 */
export function withDispatchNote<A extends { readonly next?: string | undefined }>(
  result: A,
  note: string | undefined,
): A {
  if (note === undefined) return result;
  return { ...result, next: result.next === undefined ? note : `${note} ${result.next}` };
}

/** 按请求里写明的目标先查，用在派往别的环境之前：命中公司资料且目标低于 T3 时拒绝。 */
export const refuseCompanyDataOnRequestedTarget = (
  operation: string,
  target: OrchestratorMcpTarget | undefined,
  context: Effect.Effect<CompanyDataContext>,
  stateDir?: string,
) =>
  target?.providerInstanceId === undefined
    ? Effect.void
    : guardCompanyDataTarget({
        operation,
        target: { instanceId: target.providerInstanceId, model: target.model ?? "" },
        context,
        stateDir,
      }).pipe(Effect.asVoid);

/** 自动选机前用：请求目标会因公司资料被拒时留在本机，交给本机的 B-1 改派。 */
export const keepsCompanyDataLocal = (
  target: OrchestratorMcpTarget | undefined,
  context: Effect.Effect<CompanyDataContext>,
  stateDir?: string,
) =>
  Effect.isFailure(refuseCompanyDataOnRequestedTarget("delegate_task", target, context, stateDir));

export type FailoverThread = Pick<
  OrchestrationV2ThreadShell,
  "modelSelection" | "tags" | "title" | "projectId" | "worktreePath" | "lineage" | "delegatedFrom"
>;

export interface FailoverPlanResult {
  readonly modelSelection: ModelSelection;
  readonly fromSelection: ModelSelection;
  readonly reason: string;
  readonly resetWaitMinutes: number | null;
}

function isFailoverTargetAvailable(
  providers: ReadonlyArray<ServerProvider>,
  instanceId: string,
  model: string,
  strictModelCatalog = false,
): boolean {
  const provider = providers.find(
    (candidate) =>
      candidate.instanceId === instanceId &&
      candidate.enabled &&
      candidate.status !== "disabled" &&
      candidate.status !== "error",
  );
  if (!provider) return false;
  if (
    strictModelCatalog &&
    (provider.availability === "unavailable" ||
      provider.installed === false ||
      provider.auth?.status === "unauthenticated")
  ) {
    return false;
  }
  if (provider.models.length === 0) {
    return !(strictModelCatalog && provider.driver === "antigravity");
  }
  const lowered = model.toLowerCase();
  return provider.models.some(
    (candidate) =>
      (!strictModelCatalog || !candidate.isLegacy) &&
      (candidate.slug === model ||
        candidate.aliases?.some((alias) => alias.toLowerCase() === lowered) === true),
  );
}

function scheduledMaxTier(policy: Record<string, unknown>): string | null {
  const tiers = Array.isArray(policy.tiers)
    ? policy.tiers.filter((tier): tier is string => typeof tier === "string")
    : [];
  const ceilingIdx = tiers.indexOf(COMPANY_DATA_MAX_TIER);
  const defaultTier = typeof policy.defaultTier === "string" ? policy.defaultTier : null;
  if (ceilingIdx < 0) return defaultTier ?? COMPANY_DATA_MAX_TIER;
  const defaultIdx = defaultTier === null ? -1 : tiers.indexOf(defaultTier);
  return defaultIdx >= 0 && defaultIdx < ceilingIdx ? defaultTier : COMPANY_DATA_MAX_TIER;
}

function filterScheduledPolicyCandidates(
  policy: Record<string, unknown>,
  providers: ReadonlyArray<ServerProvider>,
  currentInstanceId: string,
  currentModel: string,
  excludedIds: ReadonlySet<string>,
): Record<string, unknown> {
  const slots = asRecord(policy.slots);
  if (!slots) return policy;
  const nextSlots: Record<string, unknown> = {};
  for (const [slotName, rawSlot] of Object.entries(slots)) {
    const slot = asRecord(rawSlot);
    const candidates = Array.isArray(slot?.candidates) ? slot.candidates : null;
    if (!slot || !candidates) {
      nextSlots[slotName] = rawSlot;
      continue;
    }
    const filtered = candidates.filter((rawCandidate) => {
      const candidate = asRecord(rawCandidate);
      const instanceId =
        typeof candidate?.instanceId === "string" ? candidate.instanceId.trim() : "";
      const model = typeof candidate?.model === "string" ? candidate.model.trim() : "";
      if (!instanceId || !model) return false;
      // 保留当前失败候选供 modelpace 锁定原槽位，其余按排除实例和可用型号预过滤（不改 policy 缓存）。
      if (instanceId === currentInstanceId && model === currentModel) return true;
      if (excludedIds.has(instanceId)) return false;
      return isFailoverTargetAvailable(providers, instanceId, model, true);
    });
    nextSlots[slotName] = { ...slot, candidates: filtered };
  }
  return { ...policy, slots: nextSlots };
}

function mainFailoverPolicy({
  mod,
  policy,
  snapshot,
  current,
  tierPolicy,
  tier,
  includeSnapshot,
  resetAt,
  nowMs,
}: {
  readonly mod: ModelpaceModule;
  readonly policy: Record<string, unknown>;
  readonly snapshot: ReturnType<ModelpaceModule["normalizeT3ConfigToSnapshot"]>;
  readonly current: DispatchSelection;
  readonly tierPolicy: TierPolicy;
  readonly tier: string;
  readonly includeSnapshot: boolean;
  readonly resetAt: string | null;
  readonly nowMs: number;
}) {
  const normalized = mod.normalizePolicy(policy);
  const lead = normalized.slots.lead;
  if (!lead) return null;
  const isCurrent = (candidate: FailoverCandidate) =>
    candidate.instanceId === current.instanceId && candidate.model === current.model;
  const quotaOf = (candidate: FailoverCandidate) =>
    mod.evaluateInstanceCandidate({
      instance: snapshot.instances[candidate.instanceId],
      instancePolicy: normalized.instances[candidate.instanceId],
      candidate,
      pacingConfig: normalized.pacing,
      now: nowMs,
    });

  let exhaustedUntil = Date.parse(resetAt ?? "") || 0;
  if (includeSnapshot) {
    const quota = quotaOf(
      lead.candidates.find((candidate) => candidate.enabled !== false && isCurrent(candidate)) ?? {
        instanceId: current.instanceId,
        model: current.model,
      },
    );
    if (quota.freshness === "fresh" && quota.quotaState === "exhausted") {
      for (const blocker of quota.blockers) {
        if (blocker.state === "exhausted") {
          exhaustedUntil = Math.max(exhaustedUntil, Date.parse(blocker.resetsAt ?? "") || 0);
        }
      }
    }
  }
  if (exhaustedUntil <= nowMs) return null;

  const seen = new Set<string>();
  const canSubstitute = (candidate: FailoverCandidate) => {
    const selection = {
      instanceId: ProviderInstanceId.make(candidate.instanceId),
      model: candidate.model,
    };
    const key = JSON.stringify([candidate.instanceId, candidate.model]);
    if (seen.has(key) || tierOf(tierPolicy, selection) !== tier) return false;
    seen.add(key);
    if (isCurrent(candidate)) return true;
    const quota = quotaOf(candidate);
    return (
      quota.freshness === "fresh" &&
      quota.applicableWindows.length > 0 &&
      (quota.quotaState === "available" || quota.quotaState === "conserve")
    );
  };
  const leadCandidates = lead.candidates.filter(canSubstitute);
  const otherCandidates = Object.entries(normalized.slots)
    .flatMap(([name, slot]) => (name === "lead" ? [] : (slot?.candidates ?? [])))
    .filter(canSubstitute)
    // 候选 id 只在原槽位内唯一，合并后用位置区分来自不同槽位的同名 id。
    .map((candidate, index) => ({ ...candidate, id: `${candidate.id}:${index}` }));
  const policyWithCandidates = (candidates: ReadonlyArray<FailoverCandidate>) => ({
    ...normalized,
    slots: { ...normalized.slots, lead: { ...lead, candidates } },
  });
  return {
    policy: policyWithCandidates(leadCandidates),
    fallbackPolicy: otherCandidates.length > 0 ? policyWithCandidates(otherCandidates) : null,
    resetAt: DateTime.formatIso(DateTime.makeUnsafe(exhaustedUntil)),
  };
}

const planFailoverCore = Effect.fn("cn.dispatchBalancer.planFailover")(function* (input: {
  readonly trigger: "usage_limit" | "turn_boundary" | "provider_failure";
  readonly thread: FailoverThread;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly resetAt?: string | null | undefined;
  readonly excludedInstanceIds?: ReadonlyArray<string> | undefined;
  readonly messageText?: string | undefined;
  readonly threadMessageTexts?: ReadonlyArray<string> | undefined;
  readonly threadManagement?: ActiveThreadReader | undefined;
  readonly projects?: Pick<ProjectService.ProjectService["Service"], "getById"> | undefined;
  readonly nowMs?: number | undefined;
  readonly stateDir?: string | undefined;
}) {
  const pinnedByText =
    hasPinDirective(input.messageText) ||
    (input.threadMessageTexts?.some((text) => hasPinDirective(text)) ?? false);
  if (isDelegatedAppThread(input.thread) || pinnedByText) {
    return null;
  }

  const nowMs = input.nowMs ?? (yield* Clock.currentTimeMillis);
  const stateDir = yield* resolveStateDir(input.stateDir);
  const bridge = readBridgeConfig(stateDir);
  if (!bridge?.enabled) return null;

  const policy = readPolicyJson(bridge.configPath);
  if (!policy) return null;

  const mod = yield* Effect.tryPromise({
    try: () => loadModelpace(bridge.modelpaceEntry),
    catch: (cause) => new DispatchBalancerLoadError({ cause }),
  });
  if (typeof mod.failoverTarget !== "function") return null;

  const snapshot = mod.normalizeT3ConfigToSnapshot({ providers: input.providers }, nowMs);
  const scoresSummary = readScoresSummary(mod, bridge.scoresPath, policy.scoring);

  const isProviderFailure = input.trigger === "provider_failure";
  const current = input.thread.modelSelection;
  const tierPolicy = isProviderFailure ? null : tierPolicyOf(policy);
  let tier: string | null;
  let mainPolicy: ReturnType<typeof mainFailoverPolicy> = null;
  if (isProviderFailure) {
    // 定时接管始终封顶 T3（策略默认 T0–T2 时保留更严档位），避免历史消息或成长资料漏入 T4。
    tier = scheduledMaxTier(policy);
  } else {
    if (!tierPolicy?.leadMaxTier || tierOf(tierPolicy, current) !== tierPolicy.leadMaxTier) {
      return null;
    }
    tier = tierPolicy.leadMaxTier;
    mainPolicy = mainFailoverPolicy({
      mod,
      policy,
      snapshot,
      current,
      tierPolicy,
      tier,
      includeSnapshot: input.trigger === "turn_boundary",
      resetAt: input.resetAt ?? null,
      nowMs,
    });
    if (!mainPolicy) return null;
    const fallbackCompanyContext: CompanyDataContext = {
      threadTags: input.thread.tags,
      threadTitle: input.thread.title,
      projectTitle: null,
      workspaceRoot: null,
      worktreePath: input.thread.worktreePath,
      cwd: undefined,
      text: input.messageText,
    };
    let projectResolved = false;
    const companyContext =
      input.projects && typeof input.projects.getById === "function"
        ? yield* threadCompanyDataContext({
            thread: input.thread,
            projects: input.projects,
            cwd: undefined,
            text: input.messageText,
          }).pipe(
            Effect.tap((ctx) =>
              Effect.sync(() => {
                projectResolved = ctx.workspaceRoot !== null || ctx.projectTitle !== null;
              }),
            ),
            Effect.catchCause(() => Effect.succeed(fallbackCompanyContext)),
          )
        : fallbackCompanyContext;
    const companyReason = yield* findCompanyData(companyContext, stateDir);
    if (
      (companyReason !== null || !projectResolved) &&
      tierPolicy.tiers.indexOf(tier) > tierPolicy.tiers.indexOf(COMPANY_DATA_MAX_TIER)
    ) {
      return null;
    }
  }

  const currentInstanceId = current.instanceId;
  const currentModel = current.model;
  const excludedIds = new Set(
    isProviderFailure
      ? [
          currentInstanceId,
          ...(input.excludedInstanceIds ?? []).map((id) => id.trim()).filter(Boolean),
        ]
      : [currentInstanceId],
  );
  const failoverPolicy = isProviderFailure
    ? filterScheduledPolicyCandidates(
        policy,
        input.providers,
        currentInstanceId,
        currentModel,
        excludedIds,
      )
    : mainPolicy?.policy;
  const activeCounts = yield* collectActiveInstanceCounts(input.threadManagement, nowMs);
  const currentOptions = optionListToRecord(input.thread.modelSelection.options);

  const request: Parameters<NonNullable<ModelpaceModule["failoverTarget"]>>[0] = {
    snapshot,
    policy: failoverPolicy,
    scoresSummary,
    currentTarget: {
      providerInstanceId: currentInstanceId,
      model: currentModel,
      ...(currentOptions !== undefined ? { options: currentOptions } : {}),
    },
    tier,
    activeCounts,
    now: nowMs,
    // 主会话已经确认耗尽，沿用撞限入口的重置时间门槛和选号逻辑。
    ...(mainPolicy
      ? { slot: "lead", trigger: "usage_limit", resetAt: mainPolicy.resetAt }
      : { trigger: "provider_failure", excludedInstanceIds: Array.from(excludedIds) }),
    pinned: pinnedByText,
  };
  const leadResult = mod.failoverTarget(request);
  // 先保留原 lead 的选号顺序和参数，再用其他槽位的同档候选补位。
  const result =
    !leadResult.changed && mainPolicy?.fallbackPolicy
      ? mod.failoverTarget({ ...request, policy: mainPolicy.fallbackPolicy })
      : leadResult;

  if (
    !result.changed ||
    typeof result.target?.providerInstanceId !== "string" ||
    result.target.providerInstanceId.trim().length === 0 ||
    typeof result.target.model !== "string" ||
    result.target.model.trim().length === 0
  ) {
    return null;
  }

  const targetInstanceId = result.target.providerInstanceId.trim();
  const targetModel = result.target.model.trim();
  // 防御性兜底：无论 modelpace 返回什么，都禁止切回当前或已失败实例，且必须通过可用性校验。
  if (
    excludedIds.has(targetInstanceId) ||
    !isFailoverTargetAvailable(input.providers, targetInstanceId, targetModel, isProviderFailure)
  ) {
    return null;
  }

  const mappedOptions = recordToOptionList(result.target?.options);
  const modelSelection: ModelSelection = {
    instanceId: ProviderInstanceId.make(targetInstanceId),
    model: targetModel,
    ...(mappedOptions !== undefined ? { options: mappedOptions } : {}),
  };
  if (tierPolicy && (result.slot !== "lead" || tierOf(tierPolicy, modelSelection) !== tier)) {
    return null;
  }
  recordInFlightLease(targetInstanceId, nowMs);

  const resetWaitMinutes = isProviderFailure ? null : result.resetWaitMinutes;
  yield* Effect.logInfo("cn.dispatchBalancer planned failover", {
    trigger: input.trigger,
    reason: result.reason,
    resetWaitMinutes,
    fromInstance: input.thread.modelSelection.instanceId,
    fromModel: input.thread.modelSelection.model,
    toInstance: modelSelection.instanceId,
    toModel: modelSelection.model,
    tier,
    ...(isProviderFailure ? { excludedInstanceIds: Array.from(excludedIds) } : {}),
    activeCounts,
  });

  return {
    modelSelection,
    fromSelection: input.thread.modelSelection,
    reason: result.reason,
    resetWaitMinutes,
  } satisfies FailoverPlanResult;
});

/** 同步快检均衡器是否已启用（命中 mtime 缓存，未启用时零 SQL 额外开销）。 */
export function isDispatchBalancerEnabledCn(explicitStateDir?: string): boolean {
  const stateDir = explicitStateDir ?? NodePath.join(NodeOS.homedir(), ".t3", "userdata");
  return readBridgeConfig(stateDir)?.enabled === true;
}

/** 撞限长等待自动跨号故障转移规划；任何异常或未配置一律 fail-open 返回 null。 */
export const planUsageLimitFailoverCn = (
  input: Omit<
    Parameters<typeof planFailoverCore>[0],
    "trigger" | "messageText" | "excludedInstanceIds"
  >,
): Effect.Effect<FailoverPlanResult | null> =>
  planFailoverCore({ ...input, trigger: "usage_limit" }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("cn.dispatchBalancer failed open on usage_limit failover", {
        error: Cause.pretty(cause),
      }).pipe(Effect.as(null)),
    ),
  );

/** 空闲轮次边界跨号故障转移规划；任何异常或未配置一律 fail-open 返回 null。 */
export const planTurnBoundaryFailoverCn = (
  input: Omit<Parameters<typeof planFailoverCore>[0], "trigger" | "excludedInstanceIds"> & {
    readonly messageText: string;
  },
): Effect.Effect<FailoverPlanResult | null> =>
  planFailoverCore({ ...input, trigger: "turn_boundary" }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("cn.dispatchBalancer failed open on turn_boundary failover", {
        error: Cause.pretty(cause),
      }).pipe(Effect.as(null)),
    ),
  );

/** 定时任务同线程 provider 故障续跑规划；复用 modelpace 的 provider_failure 与 excludedInstanceIds，任何异常或未配置一律 fail-open 返回 null。 */
export const planScheduledFailoverCn = (
  input: Omit<Parameters<typeof planFailoverCore>[0], "trigger" | "resetAt"> & {
    readonly excludedInstanceIds: ReadonlyArray<string>;
  },
): Effect.Effect<FailoverPlanResult | null> =>
  planFailoverCore({ ...input, trigger: "provider_failure" }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("cn.dispatchBalancer failed open on scheduled failover", {
        error: Cause.pretty(cause),
      }).pipe(Effect.as(null)),
    ),
  );
