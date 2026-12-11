import { type ServerProvider, TextGenerationError } from "@t3tools/contracts";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  PROMPT_ADVISOR_PRESET_MODELS,
  PROMPT_ADVISOR_PRESET_THINKING,
  type PromptAdvisorInspection,
  type PromptAdvisorRoleActivity,
  type PromptAdvisorRuntime,
} from "./promptAdvisor.cn.ts";
import {
  getPromptAdvisorConfig,
  type PromptAdvisorConfig,
  type PromptAdvisorRole,
  resolveRoleTarget,
  targetSignature,
} from "./promptAdvisorConfig.cn.ts";

// Process-wide on purpose: drivers register at instance creation and the session manager reads it,
// so neither needs a new service dependency in its layer.
const registered = new Map<string, PromptAdvisorRuntime>();
const snapshots = new Map<string, Effect.Effect<ServerProvider>>();
const PREFERRED_INSTANCE_ID = "antigravity";
const MAX_USES = 20;

/**
 * Offers `sampler` as a prompt advisor until the surrounding scope closes. With the instance's
 * `snapshot`, automatic selection passes over it while its usage limits show the model exhausted.
 */
export const registerPromptAdvisor = (
  instanceId: string,
  sampler: PromptAdvisorRuntime,
  snapshot?: Effect.Effect<ServerProvider>,
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      registered.set(instanceId, sampler);
      if (snapshot === undefined) snapshots.delete(instanceId);
      else snapshots.set(instanceId, snapshot);
    }),
    () =>
      Effect.sync(() => {
        if (registered.get(instanceId) !== sampler) return;
        registered.delete(instanceId);
        snapshots.delete(instanceId);
      }),
  );

export interface ResolvedRuntime {
  readonly instanceId: string;
  readonly runtime: PromptAdvisorRuntime;
}

/** Fails every prompt up front while the status shows why; slots, trials and cleanup still pass through. */
const pausedRuntime = (runtime: PromptAdvisorRuntime, detail: string): PromptAdvisorRuntime => {
  const paused = Effect.fail(new TextGenerationError({ operation: "samplePromptAdvisor", detail }));
  return {
    ...runtime,
    sample: () => paused,
    sampleDetailed: () => paused,
    runPrompt: () => paused,
    runAdvisorPrompt: () => paused,
    inspect: Effect.map(runtime.inspect, (inspection) => ({
      ...inspection,
      activity: {
        advisor: { ...inspection.activity.advisor, lastError: detail },
        refiner: { ...inspection.activity.refiner, lastError: detail },
      },
    })),
  };
};

/**
 * The named instance while it can run, else the first that can and has quota for the model; a
 * named one is never swapped for quota. All exhausted pauses the role rather than returning none,
 * which would turn on the providers' own suggestions and let the reviewed model review itself.
 */
export const resolvePromptRole = Effect.fn("PromptAdvisorRegistry.resolveRole")(function* (
  role: PromptAdvisorRole,
  config: PromptAdvisorConfig,
) {
  const target = resolveRoleTarget(config, role);
  const requested = target.instanceId;
  const named = requested === null ? undefined : registered.get(requested);
  if (requested !== null && named !== undefined && (yield* named.available)) {
    return Option.some<ResolvedRuntime>({ instanceId: requested, runtime: named });
  }
  const ordered = [...registered].toSorted(
    ([left], [right]) =>
      Number(right === PREFERRED_INSTANCE_ID) - Number(left === PREFERRED_INSTANCE_ID),
  );
  const model = target.model ?? PROMPT_ADVISOR_PRESET_MODELS[0];
  const now = yield* Clock.currentTimeMillis;
  let exhausted: ResolvedRuntime | undefined;
  const resets: Array<string> = [];
  for (const [instanceId, runtime] of ordered) {
    if (!(yield* runtime.available)) continue;
    const snapshot = snapshots.get(instanceId);
    const window =
      snapshot === undefined ? undefined : exhaustedUsageWindow(yield* snapshot, now, model);
    if (window === undefined) return Option.some<ResolvedRuntime>({ instanceId, runtime });
    exhausted ??= { instanceId, runtime };
    if (window.resetsAt) resets.push(window.resetsAt);
  }
  if (exhausted === undefined) return Option.none<ResolvedRuntime>();
  const resumes = resets.toSorted((left, right) => Date.parse(left) - Date.parse(right))[0];
  const detail = `Prompt advisor paused: every Antigravity account is out of quota for ${model}.${
    resumes === undefined ? "" : ` Resumes at ${resumes}.`
  }`;
  return Option.some<ResolvedRuntime>({
    instanceId: exhausted.instanceId,
    runtime: pausedRuntime(exhausted.runtime, detail),
  });
});

const runtimeOf = (role: PromptAdvisorRole) =>
  Effect.map(
    Effect.suspend(() => resolvePromptRole(role, getPromptAdvisorConfig())),
    Option.map(({ runtime }) => runtime),
  );

/** The runtime that samples next-message suggestions. */
export const resolvePromptAdvisor: Effect.Effect<Option.Option<PromptAdvisorRuntime>> =
  runtimeOf("advisor");

/** The runtime that rewrites a draft. */
export const resolvePromptRefiner: Effect.Effect<Option.Option<PromptAdvisorRuntime>> =
  runtimeOf("refiner");

const ROLES = ["advisor", "refiner"] as const;

/** Releases the helpers no role points at any more; a role whose target did not change keeps its own. */
export const retainPromptAdvisorSlots = Effect.fn("PromptAdvisorRegistry.retain")(function* (
  config: PromptAdvisorConfig,
) {
  const keep = new Map<string, Set<string>>();
  for (const role of ROLES) {
    const resolved = yield* resolvePromptRole(role, config);
    if (Option.isNone(resolved)) continue;
    const signatures = keep.get(resolved.value.instanceId) ?? new Set<string>();
    signatures.add(targetSignature(resolveRoleTarget(config, role)));
    keep.set(resolved.value.instanceId, signatures);
  }
  for (const [instanceId, runtime] of registered) {
    yield* runtime.retain(keep.get(instanceId) ?? new Set());
  }
});

/** Restarts the helper each of `roles` runs on; a role on a different helper is left alone. */
export const releasePromptAdvisorSlots = Effect.fn("PromptAdvisorRegistry.release")(function* (
  config: PromptAdvisorConfig,
  roles: ReadonlyArray<PromptAdvisorRole>,
) {
  const drop = new Map<PromptAdvisorRuntime, Set<string>>();
  for (const role of roles) {
    const resolved = yield* resolvePromptRole(role, config);
    if (Option.isNone(resolved)) continue;
    const signatures = drop.get(resolved.value.runtime) ?? new Set<string>();
    signatures.add(targetSignature(resolveRoleTarget(config, role)));
    drop.set(resolved.value.runtime, signatures);
  }
  for (const [runtime, signatures] of drop) yield* runtime.release(signatures);
});

export interface PromptAdvisorRoleStatus extends PromptAdvisorRoleActivity {
  /** warm: a helper is running; idle: ready to start one; unavailable: no instance can run. */
  readonly state: "warm" | "idle" | "unavailable";
  readonly requestedInstanceId: string | null;
  readonly resolvedInstanceId: string | null;
  readonly activeModel: string | null;
  readonly activeThinking: string | null;
  /** live: reported by a helper that ran; preset: the built-in list a cold slot offers. */
  readonly modelSource: "live" | "preset";
  readonly availableModels: ReadonlyArray<string>;
  readonly availableThinking: ReadonlyArray<string>;
  readonly uses: number;
  readonly maxUses: number;
  /** The other role runs on this very helper. */
  readonly sharesSlot: boolean;
}

export interface PromptAdvisorStatus {
  readonly instances: ReadonlyArray<{ readonly instanceId: string; readonly available: boolean }>;
  readonly advisor: PromptAdvisorRoleStatus;
  readonly refiner: PromptAdvisorRoleStatus;
}

const roleStatus = (
  role: PromptAdvisorRole,
  config: PromptAdvisorConfig,
  resolved: Option.Option<ResolvedRuntime>,
  inspection: Option.Option<PromptAdvisorInspection>,
  sharesSlot: boolean,
): PromptAdvisorRoleStatus => {
  const target = resolveRoleTarget(config, role);
  const known = Option.getOrUndefined(inspection);
  const slot = known?.slots.find(({ signature }) => signature === targetSignature(target));
  const activity = known?.activity[role] ?? {
    lastSampleAt: null,
    lastDurationMs: null,
    lastError: null,
  };
  return {
    ...activity,
    state: Option.isNone(resolved) ? "unavailable" : slot?.warm === true ? "warm" : "idle",
    requestedInstanceId: target.instanceId,
    resolvedInstanceId: Option.match(resolved, {
      onNone: () => null,
      onSome: ({ instanceId }) => instanceId,
    }),
    activeModel: slot?.live.activeModel ?? target.model,
    activeThinking: slot?.live.activeThinking ?? target.thinking,
    modelSource: slot === undefined ? "preset" : "live",
    availableModels: slot?.live.availableModels ?? PROMPT_ADVISOR_PRESET_MODELS,
    availableThinking: slot?.live.availableThinking ?? PROMPT_ADVISOR_PRESET_THINKING,
    uses: slot?.uses ?? 0,
    maxUses: MAX_USES,
    sharesSlot,
  };
};

/** What the settings page shows. Reads memory only: a cold helper stays cold. */
export const describePromptAdvisors = Effect.fn("PromptAdvisorRegistry.describe")(function* (
  config: PromptAdvisorConfig,
) {
  const instances = yield* Effect.forEach([...registered], ([instanceId, runtime]) =>
    Effect.map(runtime.available, (available) => ({ instanceId, available })),
  );
  const advisor = yield* resolvePromptRole("advisor", config);
  const refiner = yield* resolvePromptRole("refiner", config);
  const [advisorInspection = Option.none(), refinerInspection = Option.none()] =
    yield* Effect.forEach([advisor, refiner], (resolved) =>
      Option.isNone(resolved) ? Effect.succeedNone : Effect.asSome(resolved.value.runtime.inspect),
    );
  const sharesSlot =
    Option.isSome(advisor) &&
    Option.isSome(refiner) &&
    advisor.value.instanceId === refiner.value.instanceId &&
    targetSignature(resolveRoleTarget(config, "advisor")) ===
      targetSignature(resolveRoleTarget(config, "refiner"));
  return {
    instances,
    advisor: roleStatus("advisor", config, advisor, advisorInspection, sharesSlot),
    refiner: roleStatus("refiner", config, refiner, refinerInspection, sharesSlot),
  } satisfies PromptAdvisorStatus;
});
