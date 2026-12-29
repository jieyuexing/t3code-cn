// oxlint-disable effecttsgo/node-builtin-import -- mtime-cached local settings/config reads use Node fs/path.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  type OrchestratorMcpTaskRole,
} from "@t3tools/contracts/orchestratorMcp";
import { carriesCompanyData } from "@t3tools/contracts/threadTags";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";

import * as ServerConfig from "../config.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import { CN_DISPATCH_BALANCER_FILE } from "./dispatchBalancer.cn.ts";

const CLIENT_SETTINGS_FILE = "client-settings.json";
const REMOTE_LOAD_CACHE_TTL_MS = 15_000;
const REMOTE_READ_TIMEOUT = Duration.seconds(2);
const IN_FLIGHT_ENV_LEASE_TTL_MS = 10_000;
const FAILED_ENV_COOLDOWN_MS = 60_000;
const DEFAULT_WEIGHT = 50;
const DEFAULT_ALLOWED_ROLES: ReadonlyArray<string> = ["research", "review", "design"];
const PIN_LOCAL_RE = /(?:^|\n)\s*(?:强制本机|锁定设备|pin[_-]?environment)\s*[:：]?/i;

const PressureLevel = Schema.Literals(["none", "elevated", "severe"]);

const RemoteMachineSchema = Schema.Struct({
  pressure: Schema.Struct({
    memory: PressureLevel,
    cpu: PressureLevel,
    io: PressureLevel,
    disk: PressureLevel,
  }),
  cpuCount: Schema.Number,
  cpuUsedPercent: Schema.NullOr(Schema.Number),
  memoryAvailableGb: Schema.Number,
  memoryTotalGb: Schema.Number,
  diskFreeGb: Schema.NullOr(Schema.Number),
});

const RemoteEnvironmentReadTool = Tool.make("t3_environment_read", {
  parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
  success: Schema.Struct({
    environmentId: ExecutionEnvironmentDescriptor.fields.environmentId,
    label: Schema.String,
    serverVersion: Schema.String,
    machine: Schema.optionalKey(RemoteMachineSchema),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
});

export interface EnvironmentMachineSnapshot {
  readonly pressure: {
    readonly memory: "none" | "elevated" | "severe";
    readonly cpu: "none" | "elevated" | "severe";
    readonly io: "none" | "elevated" | "severe";
    readonly disk: "none" | "elevated" | "severe";
  };
  readonly cpuCount: number;
  readonly cpuUsedPercent: number | null;
  readonly memoryAvailableGb: number;
  readonly memoryTotalGb: number;
}

export interface EnvironmentPolicyRule {
  readonly allowEtech?: boolean | undefined;
  readonly allowWrite?: boolean | undefined;
}

export interface MultiDevicePolicy {
  readonly enabled: boolean;
  readonly respectClientSettings: boolean;
  readonly allowedRoles: ReadonlyArray<string>;
  readonly etechPatterns: ReadonlyArray<string>;
  readonly environments: Readonly<Record<string, EnvironmentPolicyRule>>;
  readonly byLabel: Readonly<Record<string, EnvironmentPolicyRule>>;
}

interface ClientLoadBalancingSettings {
  readonly loadBalancingEnabled: boolean;
  readonly loadBalancingWeights: Readonly<Record<string, number>>;
}

interface CachedEntry<T> {
  readonly filePath: string;
  readonly mtimeMs: number;
  readonly size: number;
  readonly value: T;
}

let policyCache: CachedEntry<MultiDevicePolicy | null> | null = null;
let clientSettingsCache: CachedEntry<ClientLoadBalancingSettings | null> | null = null;
const remoteLoadCache = new Map<
  string,
  { readonly sampledAt: number; readonly machine: EnvironmentMachineSnapshot | null }
>();
const inFlightEnvLeases = new Map<string, Array<number>>();
const failedEnvProjectUntil = new Map<string, number>();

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

function normalizeRuleMap(raw: unknown): Record<string, EnvironmentPolicyRule> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, EnvironmentPolicyRule> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const obj = value as Record<string, unknown>;
    out[key] = {
      ...(typeof obj.allowEtech === "boolean" ? { allowEtech: obj.allowEtech } : {}),
      ...(typeof obj.allowWrite === "boolean" ? { allowWrite: obj.allowWrite } : {}),
    };
  }
  return out;
}

function readMultiDevicePolicy(stateDir: string): MultiDevicePolicy | null {
  const filePath = NodePath.join(stateDir, CN_DISPATCH_BALANCER_FILE);
  const sig = statSignature(filePath);
  if (!sig) {
    if (policyCache?.filePath === filePath) policyCache = null;
    return null;
  }
  if (
    policyCache &&
    policyCache.filePath === filePath &&
    policyCache.mtimeMs === sig.mtimeMs &&
    policyCache.size === sig.size
  ) {
    return policyCache.value;
  }
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as Record<string, unknown>;
    const rawMd = parsed?.multiDevice;
    if (!rawMd || typeof rawMd !== "object" || Array.isArray(rawMd)) {
      policyCache = { filePath, mtimeMs: sig.mtimeMs, size: sig.size, value: null };
      return null;
    }
    const md = rawMd as Record<string, unknown>;
    if (md.enabled !== true) {
      policyCache = { filePath, mtimeMs: sig.mtimeMs, size: sig.size, value: null };
      return null;
    }
    const allowedRoles = Array.isArray(md.allowedRoles)
      ? md.allowedRoles.filter((r): r is string => typeof r === "string" && r.trim().length > 0)
      : DEFAULT_ALLOWED_ROLES;
    const etechPatterns = Array.isArray(md.etechPatterns)
      ? md.etechPatterns.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      : [];
    const value: MultiDevicePolicy = {
      enabled: true,
      respectClientSettings: md.respectClientSettings !== false,
      allowedRoles: allowedRoles.length > 0 ? allowedRoles : DEFAULT_ALLOWED_ROLES,
      etechPatterns,
      environments: normalizeRuleMap(md.environments),
      byLabel: normalizeRuleMap(md.byLabel),
    };
    policyCache = { filePath, mtimeMs: sig.mtimeMs, size: sig.size, value };
    return value;
  } catch {
    policyCache = { filePath, mtimeMs: sig.mtimeMs, size: sig.size, value: null };
    return null;
  }
}

function readClientLoadBalancingSettings(stateDir: string): ClientLoadBalancingSettings {
  const fallback: ClientLoadBalancingSettings = {
    loadBalancingEnabled: false,
    loadBalancingWeights: {},
  };
  const filePath = NodePath.join(stateDir, CLIENT_SETTINGS_FILE);
  const sig = statSignature(filePath);
  if (!sig) {
    if (clientSettingsCache?.filePath === filePath) clientSettingsCache = null;
    return fallback;
  }
  if (
    clientSettingsCache &&
    clientSettingsCache.filePath === filePath &&
    clientSettingsCache.mtimeMs === sig.mtimeMs &&
    clientSettingsCache.size === sig.size
  ) {
    return clientSettingsCache.value ?? fallback;
  }
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as Record<string, unknown>;
    const weights: Record<string, number> = {};
    if (
      parsed?.loadBalancingWeights &&
      typeof parsed.loadBalancingWeights === "object" &&
      !Array.isArray(parsed.loadBalancingWeights)
    ) {
      for (const [envId, weight] of Object.entries(
        parsed.loadBalancingWeights as Record<string, unknown>,
      )) {
        if (typeof weight === "number" && Number.isFinite(weight) && weight >= 0) {
          weights[envId] = weight;
        }
      }
    }
    const value: ClientLoadBalancingSettings = {
      loadBalancingEnabled: parsed?.loadBalancingEnabled === true,
      loadBalancingWeights: weights,
    };
    clientSettingsCache = { filePath, mtimeMs: sig.mtimeMs, size: sig.size, value };
    return value;
  } catch {
    clientSettingsCache = { filePath, mtimeMs: sig.mtimeMs, size: sig.size, value: fallback };
    return fallback;
  }
}

/** Multi-device balancing as the Assistant settings page shows it. */
/** Whether dispatch may leave this machine: the policy is on and the Connections switch does not hold it back. */
function spreadAllowed(
  policy: MultiDevicePolicy | null,
  clientSettings: ClientLoadBalancingSettings,
): policy is MultiDevicePolicy {
  return policy !== null && (!policy.respectClientSettings || clientSettings.loadBalancingEnabled);
}

export function multiDeviceStatusCn(stateDir: string): {
  readonly enabled: boolean;
  readonly respectClientSettings: boolean | null;
  readonly clientLoadBalancing: boolean;
} {
  const policy = readMultiDevicePolicy(stateDir);
  const clientSettings = readClientLoadBalancingSettings(stateDir);
  return {
    enabled: spreadAllowed(policy, clientSettings),
    respectClientSettings: policy?.respectClientSettings ?? null,
    clientLoadBalancing: clientSettings.loadBalancingEnabled,
  };
}

function pruneAndCountEnvLeases(nowMs: number): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const [envId, timestamps] of inFlightEnvLeases.entries()) {
    const alive = timestamps.filter((ts) => nowMs - ts < IN_FLIGHT_ENV_LEASE_TTL_MS);
    if (alive.length > 0) {
      inFlightEnvLeases.set(envId, alive);
      counts[envId] = alive.length;
    } else {
      inFlightEnvLeases.delete(envId);
    }
  }
  return counts;
}

function recordEnvLease(envId: string, nowMs: number): void {
  const existing = inFlightEnvLeases.get(envId) ?? [];
  existing.push(nowMs);
  inFlightEnvLeases.set(envId, existing);
}

function failureCacheKey(envId: string, projectId: string): string {
  return `${envId}\0${projectId}`;
}

export function recordEnvironmentDelegationFailure(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  nowMs: number,
): void {
  failedEnvProjectUntil.set(
    failureCacheKey(environmentId, projectId),
    nowMs + FAILED_ENV_COOLDOWN_MS,
  );
}

function isEnvironmentCoolingDown(envId: string, projectId: string, nowMs: number): boolean {
  const key = failureCacheKey(envId, projectId);
  const until = failedEnvProjectUntil.get(key);
  if (until === undefined) return false;
  if (nowMs >= until) {
    failedEnvProjectUntil.delete(key);
    return false;
  }
  return true;
}

/** 仅用于单测隔离清理内存态，不影响生产行为。 */
export function resetEnvironmentBalancerStateForTests(): void {
  policyCache = null;
  clientSettingsCache = null;
  remoteLoadCache.clear();
  inFlightEnvLeases.clear();
  failedEnvProjectUntil.clear();
}

function resolveEnvironmentRule(
  policy: MultiDevicePolicy,
  environmentId: string,
  label: string | undefined,
  isLocal: boolean,
): { readonly allowEtech: boolean; readonly allowWrite: boolean } {
  const byId = policy.environments[environmentId];
  const byLabel = label ? policy.byLabel[label] : undefined;
  return {
    allowEtech: byId?.allowEtech ?? byLabel?.allowEtech ?? isLocal,
    allowWrite: byId?.allowWrite ?? byLabel?.allowWrite ?? isLocal,
  };
}

function isEtechTask(input: {
  readonly parentTags?: ReadonlyArray<string> | undefined;
  readonly taskText: string;
  readonly etechPatterns: ReadonlyArray<string>;
}): boolean {
  if (carriesCompanyData(input.parentTags ?? [])) {
    return true;
  }
  for (const pattern of input.etechPatterns) {
    try {
      if (new RegExp(pattern, "i").test(input.taskText)) return true;
    } catch {
      // Ignore malformed pattern rather than breaking dispatch.
    }
  }
  return false;
}

/**
 * 与 T3 上游 load-balancing.ts 同口径的机器评分，叠加压力折扣与并发惩罚。
 * 返回 null 表示该机器当前不可选（权重为 0、CPU/内存满载或压力 severe）。
 */
export function scoreEnvironmentCandidate(input: {
  readonly machine: EnvironmentMachineSnapshot | null;
  readonly weight: number;
  readonly activeCount: number;
}): number | null {
  const { machine, weight, activeCount } = input;
  if (!machine || !Number.isFinite(weight) || weight <= 0) return null;
  if (machine.cpuCount <= 0 || machine.memoryTotalGb <= 0) return null;
  if (machine.cpuUsedPercent === null || machine.cpuUsedPercent >= 95) return null;
  const memAvailRatio = machine.memoryAvailableGb / machine.memoryTotalGb;
  if (memAvailRatio <= 0.05) return null;
  if (machine.pressure.cpu === "severe" || machine.pressure.memory === "severe") return null;

  const pressureFactor =
    machine.pressure.cpu === "elevated" ||
    machine.pressure.memory === "elevated" ||
    machine.pressure.io === "elevated"
      ? 0.35
      : 1;
  const cpuFreeRatio = Math.max(0, Math.min(1, 1 - machine.cpuUsedPercent / 100));
  const concurrencyDivisor = 1 + 0.35 * Math.max(0, activeCount);
  return (
    (weight * machine.cpuCount * cpuFreeRatio * memAvailRatio * pressureFactor) / concurrencyDivisor
  );
}

export function chooseBalancedEnvironmentCandidate(
  candidates: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly isLocal: boolean;
    readonly machine: EnvironmentMachineSnapshot | null;
    readonly weight: number;
    readonly activeCount: number;
  }>,
): {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly isLocal: boolean;
  readonly score: number;
} | null {
  let best: {
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly isLocal: boolean;
    readonly score: number;
  } | null = null;
  for (const candidate of candidates) {
    const score = scoreEnvironmentCandidate({
      machine: candidate.machine,
      weight: candidate.weight,
      activeCount: candidate.activeCount,
    });
    if (score === null) continue;
    if (best === null || score > best.score || (score === best.score && candidate.isLocal)) {
      best = {
        environmentId: candidate.environmentId,
        label: candidate.label,
        isLocal: candidate.isLocal,
        score,
      };
    }
  }
  return best;
}

const resolveStateDir = Effect.fn("cn.environmentBalancer.resolveStateDir")(function* (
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

const readLocalMachine = Effect.fn("cn.environmentBalancer.readLocalMachine")(function* () {
  const hostOpt = yield* Effect.serviceOption(HostResources.HostResources);
  if (Option.isNone(hostOpt)) return null;
  const pair = yield* Effect.all([hostOpt.value.read, hostOpt.value.readPressure], {
    concurrency: "unbounded",
  }).pipe(Effect.orElseSucceed(() => null));
  if (!pair) return null;
  const [snapshot, pressure] = pair;
  const GB = 1e9;
  return {
    pressure: {
      memory: pressure.memory,
      cpu: pressure.cpu,
      io: pressure.io,
      disk: pressure.disk,
    },
    cpuCount: snapshot.cpuCount,
    cpuUsedPercent:
      snapshot.cpuUtilization === null ? null : Math.round(snapshot.cpuUtilization * 100),
    memoryAvailableGb: Math.round((snapshot.availableMemoryBytes / GB) * 10) / 10,
    memoryTotalGb: Math.round((snapshot.totalMemoryBytes / GB) * 10) / 10,
  } satisfies EnvironmentMachineSnapshot;
});

const readRemoteMachineCached = Effect.fn("cn.environmentBalancer.readRemoteMachineCached")(
  function* (
    forwarding: PeerForwarding.PeerForwarding["Service"],
    scope: McpInvocationContext.McpInvocationScope,
    environmentId: EnvironmentId,
    nowMs: number,
  ) {
    const cached = remoteLoadCache.get(environmentId);
    if (cached && nowMs - cached.sampledAt < REMOTE_LOAD_CACHE_TTL_MS) {
      return cached.machine;
    }
    const fetched = yield* forwarding
      .call(scope, RemoteEnvironmentReadTool, environmentId, { environmentId })
      .pipe(
        Effect.timeoutOption(REMOTE_READ_TIMEOUT),
        Effect.orElseSucceed(() => Option.none()),
      );
    const machine: EnvironmentMachineSnapshot | null = Option.isSome(fetched)
      ? (fetched.value.machine ?? null)
      : null;
    remoteLoadCache.set(environmentId, { sampledAt: nowMs, machine });
    return machine;
  },
);

/**
 * 结合 T3 关联环境与设置页权重的多设备自动选机入口：
 * - 返回目标远端 EnvironmentId 时，由调用方交上游 remoteDelegation.delegate 执行，失败可回落本机；
 * - 返回 null 时留在发令机本地执行（走 B-1 本地选号）。
 */
const selectBalancedEnvironmentCore = Effect.fn("cn.environmentBalancer.selectBalancedEnvironment")(
  function* (input: {
    readonly scope: McpInvocationContext.McpInvocationScope;
    readonly projectId: ProjectId;
    readonly parentTags?: ReadonlyArray<string> | undefined;
    readonly taskText: string;
    readonly role?: OrchestratorMcpTaskRole | undefined;
    readonly isolation?: "shared" | "worktree" | undefined;
    readonly stateDir?: string | undefined;
    readonly nowMs?: number | undefined;
  }) {
    if (input.isolation === "worktree") return null;
    if (PIN_LOCAL_RE.test(input.taskText)) return null;

    const nowMs = input.nowMs ?? (yield* Clock.currentTimeMillis);
    const stateDir = yield* resolveStateDir(input.stateDir);
    const policy = readMultiDevicePolicy(stateDir);
    const clientSettings = readClientLoadBalancingSettings(stateDir);
    if (!spreadAllowed(policy, clientSettings)) return null;

    const forwardingOpt = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
    if (Option.isNone(forwardingOpt)) return null;
    const forwarding = forwardingOpt.value;

    const linksResult = yield* forwarding.links(input.scope).pipe(Effect.orElseSucceed(() => null));
    if (!linksResult || linksResult.links.length === 0) return null;

    const role = input.role ?? "implementation";
    const roleAllowedForRemote = policy.allowedRoles.includes(role);
    const etech = isEtechTask({
      parentTags: input.parentTags,
      taskText: input.taskText,
      etechPatterns: policy.etechPatterns,
    });

    const eligibleLinks = linksResult.links.filter((link) => {
      if (link.status !== "reachable" || link.access !== "full-access") return false;
      if (isEnvironmentCoolingDown(link.environmentId, input.projectId, nowMs)) return false;
      const weight = clientSettings.loadBalancingWeights[link.environmentId] ?? DEFAULT_WEIGHT;
      if (weight <= 0) return false;
      const rule = resolveEnvironmentRule(policy, link.environmentId, link.label, false);
      if (etech && !rule.allowEtech) return false;
      if (!roleAllowedForRemote && !rule.allowWrite) return false;
      return true;
    });
    if (eligibleLinks.length === 0) return null;

    const leaseCounts = pruneAndCountEnvLeases(nowMs);
    const localMachine = yield* readLocalMachine();
    const remoteMachines = yield* Effect.forEach(
      eligibleLinks,
      (link) =>
        readRemoteMachineCached(forwarding, input.scope, link.environmentId, nowMs).pipe(
          Effect.map((machine) => ({ link, machine })),
        ),
      { concurrency: "unbounded" },
    );

    const localEnvId = EnvironmentId.make(input.scope.environmentId);
    const candidates = [
      {
        environmentId: localEnvId,
        label: "local",
        isLocal: true,
        machine: localMachine,
        weight: clientSettings.loadBalancingWeights[localEnvId] ?? DEFAULT_WEIGHT,
        activeCount: leaseCounts[localEnvId] ?? 0,
      },
      ...remoteMachines.map(({ link, machine }) => ({
        environmentId: link.environmentId,
        label: link.label,
        isLocal: false,
        machine,
        weight: clientSettings.loadBalancingWeights[link.environmentId] ?? DEFAULT_WEIGHT,
        activeCount: leaseCounts[link.environmentId] ?? 0,
      })),
    ];

    const winner = chooseBalancedEnvironmentCandidate(candidates);
    if (!winner) return null;

    recordEnvLease(winner.environmentId, nowMs);

    if (winner.isLocal) return null;

    yield* Effect.logInfo("cn.environmentBalancer selected remote environment for delegate_task", {
      environmentId: winner.environmentId,
      label: winner.label,
      score: Math.round(winner.score * 10) / 10,
      role,
      etech,
    });

    return winner.environmentId;
  },
);

export const selectBalancedEnvironment = (
  input: Parameters<typeof selectBalancedEnvironmentCore>[0],
): Effect.Effect<EnvironmentId | null> =>
  selectBalancedEnvironmentCore(input).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("cn.environmentBalancer failed open to local", {
        error: Cause.pretty(cause),
      }).pipe(Effect.as(null)),
    ),
  );
