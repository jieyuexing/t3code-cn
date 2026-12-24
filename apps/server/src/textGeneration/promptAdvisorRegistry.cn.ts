import { type ServerProvider } from "@t3tools/contracts/server";
import { TextGenerationError } from "@t3tools/contracts/git";
import { exhaustedUsageWindow, windowLimitsModel } from "@t3tools/shared/usageLimits";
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
  type RoleModelSelection,
  targetSignature,
} from "./promptAdvisorConfig.cn.ts";

// Process-wide on purpose: drivers register at instance creation and the session manager reads it,
// so neither needs a new service dependency in its layer.
const registered = new Map<string, PromptAdvisorRuntime>();
const snapshots = new Map<string, Effect.Effect<ServerProvider>>();
const MAX_USES = 20;

export type AdvisorFamily = "gemini" | "claude";
export interface AdvisorCandidate {
  readonly instanceId: string;
  readonly model: string;
  readonly family: AdvisorFamily;
}

/** User 12-11: the helper trusts only tier-1 models over their official channels. */
export const PROMPT_ADVISOR_CANDIDATES: ReadonlyArray<AdvisorCandidate> = [
  { instanceId: "antigravity", model: "gemini-4-neon", family: "gemini" },
  { instanceId: "antigravity_2", model: "gemini-4-neon", family: "gemini" },
  { instanceId: "claudeAgent", model: "claude-opus-5-5", family: "claude" },
];

/** Who wrote the reviewed turn; OpenCode prefixes models with their vendor. */
export const reviewedFamily = (
  reviewed: { readonly instanceId: string; readonly model: string } | undefined,
): AdvisorFamily | "other" | undefined => {
  if (reviewed === undefined) return undefined;
  if (/^claude/i.test(reviewed.instanceId)) return "claude";
  const model = reviewed.model.toLowerCase().split("/").at(-1) ?? "";
  if (/^(claude|opus|sonnet|haiku|fable)/.test(model)) return "claude";
  return model.startsWith("gemini") ? "gemini" : "other";
};

const modelFamily = (model: string): AdvisorFamily =>
  reviewedFamily({ instanceId: "", model }) === "claude" ? "claude" : "gemini";

/** The window that blocks `model`; Claude's model-scoped weekly windows block only their own model. */
export const exhaustedWindowFor = (snapshot: ServerProvider, now: number, model: string) =>
  exhaustedUsageWindow(
    snapshot.usageLimits === undefined
      ? snapshot
      : {
          ...snapshot,
          usageLimits: {
            ...snapshot.usageLimits,
            windows: snapshot.usageLimits.windows.filter((window) =>
              windowLimitsModel(window, model),
            ),
          },
        },
    now,
    model,
  );

export type AdvisorPick =
  | { readonly _tag: "Run"; readonly candidate: AdvisorCandidate; readonly selfReview: boolean }
  | {
      readonly _tag: "Paused";
      readonly candidate: AdvisorCandidate;
      readonly resumesAt: string | undefined;
    };

/**
 * The other family reviews first, then the reviewed family reviews itself; with every candidate out
 * of quota the role pauses until the earliest reset. Unknown and third families go to Gemini first.
 */
export function pickAdvisorCandidate<C extends AdvisorCandidate>(
  candidates: ReadonlyArray<
    C & { readonly exhausted: { readonly resetsAt?: string | null | undefined } | undefined }
  >,
  reviewed: AdvisorFamily | "other" | undefined,
): AdvisorPick | undefined {
  const first = reviewed === "gemini" ? "claude" : "gemini";
  const ordered = candidates.toSorted(
    (left, right) => Number(right.family === first) - Number(left.family === first),
  );
  const open = ordered.find((candidate) => candidate.exhausted === undefined);
  if (open !== undefined) {
    return { _tag: "Run", candidate: open, selfReview: open.family === reviewed };
  }
  const paused = ordered[0];
  if (paused === undefined) return undefined;
  const resumesAt = ordered
    .flatMap(({ exhausted }) => (exhausted?.resetsAt ? [exhausted.resetsAt] : []))
    .toSorted((left, right) => Date.parse(left) - Date.parse(right))[0];
  return { _tag: "Paused", candidate: paused, resumesAt };
}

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

export type ReviewedModel = { readonly instanceId: string; readonly model: string };

export interface ResolvedRuntime {
  readonly instanceId: string;
  readonly runtime: PromptAdvisorRuntime;
  /** What the role runs on for this request: the instance and model picked for it. */
  readonly target: RoleModelSelection;
  readonly selfReview: boolean;
  /** True when every tier-1 candidate is exhausted and the runtime will fail fast. */
  readonly paused?: boolean;
}

// The settings page has no thread, so it shows what the last real request was routed by.
const lastReviewed = new Map<
  PromptAdvisorRole,
  { readonly config: PromptAdvisorConfig; readonly reviewed: ReviewedModel | undefined }
>();

/** Runs every prompt on `target`, noting the reviewed thread for the status. */
const pinnedRuntime = (
  runtime: PromptAdvisorRuntime,
  target: RoleModelSelection,
  used: Effect.Effect<void>,
  paused: string | undefined,
): PromptAdvisorRuntime => {
  const fail =
    paused === undefined
      ? undefined
      : Effect.fail(new TextGenerationError({ operation: "samplePromptAdvisor", detail: paused }));
  return {
    ...runtime,
    sample: (input) => Effect.andThen(used, fail ?? runtime.sample(input, target)),
    sampleDetailed: (input) => Effect.andThen(used, fail ?? runtime.sampleDetailed(input, target)),
    runPrompt: (prompt) => Effect.andThen(used, fail ?? runtime.runPrompt(prompt, target)),
    runAdvisorPrompt: (prompt) =>
      Effect.andThen(used, fail ?? runtime.runAdvisorPrompt(prompt, target)),
    inspect:
      paused === undefined
        ? runtime.inspect
        : Effect.map(runtime.inspect, (inspection) => ({
            ...inspection,
            activity: {
              advisor: { ...inspection.activity.advisor, lastError: paused },
              refiner: { ...inspection.activity.refiner, lastError: paused },
            },
          })),
  };
};

/**
 * A named instance runs while it can, a named model is never swapped, and otherwise the tier-1
 * candidate of the reviewed thread's other family that has quota. All exhausted pauses the role
 * rather than returning none, which would turn on the providers' own suggestions instead.
 */
export const resolvePromptRole = Effect.fn("PromptAdvisorRegistry.resolveRole")(function* (
  role: PromptAdvisorRole,
  config: PromptAdvisorConfig,
  reviewed?: ReviewedModel,
) {
  const target = resolveRoleTarget(config, role);
  const family = reviewedFamily(reviewed);
  const used = Effect.sync(() => {
    if (reviewed !== undefined) lastReviewed.set(role, { config, reviewed });
  });
  const resolved = (
    instanceId: string,
    runtime: PromptAdvisorRuntime,
    model: string | null,
    paused?: string,
  ) => {
    const pinned = { ...target, instanceId, model };
    return Option.some<ResolvedRuntime>({
      instanceId,
      runtime: pinnedRuntime(runtime, pinned, used, paused),
      target: pinned,
      selfReview: model !== null && modelFamily(model) === family,
      paused: paused !== undefined,
    });
  };
  const pool =
    target.model === null
      ? PROMPT_ADVISOR_CANDIDATES
      : PROMPT_ADVISOR_CANDIDATES.filter(
          (candidate) => candidate.family === modelFamily(target.model!),
        ).map((candidate) => ({ ...candidate, model: target.model! }));
  const requested = target.instanceId;
  const named = requested === null ? undefined : registered.get(requested);
  if (requested !== null && named !== undefined && (yield* named.available)) {
    const model =
      target.model ??
      pickAdvisorCandidate(
        pool
          .filter((candidate) => candidate.instanceId === requested)
          .map((candidate) => ({ ...candidate, exhausted: undefined })),
        family,
      )?.candidate.model ??
      null;
    return resolved(requested, named, model);
  }
  const now = yield* Clock.currentTimeMillis;
  const candidates = [];
  for (const candidate of pool) {
    const runtime = registered.get(candidate.instanceId);
    if (runtime === undefined || !(yield* runtime.available)) continue;
    const snapshot = snapshots.get(candidate.instanceId);
    const exhausted =
      snapshot === undefined
        ? undefined
        : exhaustedWindowFor(yield* snapshot, now, candidate.model);
    candidates.push({ ...candidate, runtime, exhausted });
  }
  const pick = pickAdvisorCandidate(candidates, family);
  if (pick === undefined) return Option.none<ResolvedRuntime>();
  const { instanceId, model } = pick.candidate;
  const runtime = registered.get(instanceId)!;
  if (pick._tag === "Run") return resolved(instanceId, runtime, model);
  const models = [...new Set(candidates.map((candidate) => candidate.model))].join(", ");
  return resolved(
    instanceId,
    runtime,
    model,
    `Prompt advisor paused: every trusted advisor model is out of quota (${models}).${
      pick.resumesAt === undefined ? "" : ` Resumes at ${pick.resumesAt}.`
    }`,
  );
});

const runtimeOf = (role: PromptAdvisorRole, reviewed?: ReviewedModel) =>
  Effect.map(
    Effect.suspend(() => resolvePromptRole(role, getPromptAdvisorConfig(), reviewed)),
    Option.map(({ runtime }) => runtime),
  );

/** The runtime that reviews a thread's last turn; without the thread, Gemini goes first. */
export const resolvePromptAdvisor = (
  reviewed?: ReviewedModel,
): Effect.Effect<Option.Option<PromptAdvisorRuntime>> => runtimeOf("advisor", reviewed);

/** Same selection as `resolvePromptAdvisor`, keeping routing metadata for the run log. */
export const resolvePromptAdvisorRun = (
  reviewed?: ReviewedModel,
): Effect.Effect<Option.Option<ResolvedRuntime>> =>
  Effect.suspend(() => resolvePromptRole("advisor", getPromptAdvisorConfig(), reviewed));

/** The runtime that rewrites a draft, paired against the model of the thread it is written in. */
export const resolvePromptRefiner = (
  reviewed?: ReviewedModel,
): Effect.Effect<Option.Option<PromptAdvisorRuntime>> => runtimeOf("refiner", reviewed);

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
    signatures.add(targetSignature(resolved.value.target));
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
  const drop = new Map<string, Set<string>>();
  for (const role of roles) {
    const resolved = yield* resolvePromptRole(role, config);
    if (Option.isNone(resolved)) continue;
    const signatures = drop.get(resolved.value.instanceId) ?? new Set<string>();
    signatures.add(targetSignature(resolved.value.target));
    drop.set(resolved.value.instanceId, signatures);
  }
  for (const [instanceId, signatures] of drop) {
    yield* registered.get(instanceId)?.release(signatures) ?? Effect.void;
  }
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
  /** The last reviewed thread is of the same family as the model reviewing it. */
  readonly selfReview: boolean;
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
  const requested = resolveRoleTarget(config, role);
  const target = Option.match(resolved, {
    onNone: () => requested,
    onSome: (value) => value.target,
  });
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
    requestedInstanceId: requested.instanceId,
    resolvedInstanceId: Option.match(resolved, {
      onNone: () => null,
      onSome: ({ instanceId }) => instanceId,
    }),
    activeModel: slot?.live.activeModel ?? target.model,
    activeThinking: slot?.live.activeThinking ?? target.thinking,
    modelSource: slot === undefined ? "preset" : "live",
    availableModels:
      slot?.live.availableModels ?? known?.presetModels ?? PROMPT_ADVISOR_PRESET_MODELS,
    availableThinking:
      slot?.live.availableThinking ?? known?.presetThinking ?? PROMPT_ADVISOR_PRESET_THINKING,
    uses: slot?.uses ?? 0,
    maxUses: MAX_USES,
    sharesSlot,
    selfReview: Option.exists(resolved, ({ selfReview }) => selfReview),
  };
};

/** What the settings page shows. Reads memory only: a cold helper stays cold. */
export const describePromptAdvisors = Effect.fn("PromptAdvisorRegistry.describe")(function* (
  config: PromptAdvisorConfig,
) {
  const instances = yield* Effect.forEach([...registered], ([instanceId, runtime]) =>
    Effect.map(runtime.available, (available) => ({ instanceId, available })),
  );
  const lastOf = (role: PromptAdvisorRole) => {
    const last = lastReviewed.get(role);
    return last?.config === config ? last.reviewed : undefined;
  };
  const advisor = yield* resolvePromptRole("advisor", config, lastOf("advisor"));
  const refiner = yield* resolvePromptRole("refiner", config, lastOf("refiner"));
  const [advisorInspection = Option.none(), refinerInspection = Option.none()] =
    yield* Effect.forEach([advisor, refiner], (resolved) =>
      Option.isNone(resolved) ? Effect.succeedNone : Effect.asSome(resolved.value.runtime.inspect),
    );
  const sharesSlot =
    Option.isSome(advisor) &&
    Option.isSome(refiner) &&
    advisor.value.instanceId === refiner.value.instanceId &&
    targetSignature(advisor.value.target) === targetSignature(refiner.value.target);
  return {
    instances,
    advisor: roleStatus("advisor", config, advisor, advisorInspection, sharesSlot),
    refiner: roleStatus("refiner", config, refiner, refinerInspection, sharesSlot),
  } satisfies PromptAdvisorStatus;
});
