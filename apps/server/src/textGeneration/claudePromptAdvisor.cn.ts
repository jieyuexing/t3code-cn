import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { TextGenerationError } from "@t3tools/contracts/git";
import type * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  buildPromptAdvisorPrompt,
  type PromptAdvisorLiveOptions,
  type PromptAdvisorRoleActivity,
  type PromptAdvisorRuntime,
  readPromptAdvisorOutput,
  sampleFrom,
  UNPARSEABLE_OUTPUT_MESSAGE,
} from "./promptAdvisor.cn.ts";
import {
  getPromptAdvisorConfig,
  type PromptAdvisorRole,
  resolveRoleTarget,
  type RoleModelSelection,
  targetSignature,
} from "./promptAdvisorConfig.cn.ts";
import { exhaustedWindowFor } from "./promptAdvisorRegistry.cn.ts";

const CLAUDE_ADVISOR_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5"] as const;
// `claude --effort` accepts exactly these.
const CLAUDE_ADVISOR_THINKING = ["low", "medium", "high", "xhigh", "max"] as const;
const OPERATION = "samplePromptAdvisor";
const TIMEOUT = Duration.seconds(60);
const CLI_FAILURE_PREFIX = "Claude CLI command failed: ";
// Subscription limits read "You've hit your session limit · resets 5:20pm (Europe/Berlin)".
const USAGE_LIMIT = /hit your (?:\w+ )?limit|usage limit reached/i;
const EMPTY_ACTIVITY: PromptAdvisorRoleActivity = {
  lastSampleAt: null,
  lastDurationMs: null,
  lastError: null,
};

// Structured output keeps nested JSON as text only when the schema asks for text.
const Envelope = Schema.Struct({ output: Schema.String });
const ENVELOPE_INSTRUCTION = 'Put that JSON object, serialized as text, in the "output" field.';

/** The thinking setting is shared with Antigravity, whose minimal/off/none sit below Claude's lowest. */
const claudeAdvisorEffort = (thinking: string | null): string =>
  CLAUDE_ADVISOR_THINKING.find((level) => level === thinking) ?? CLAUDE_ADVISOR_THINKING[0];

export interface ClaudePromptAdvisorOptions {
  readonly instanceId: string;
  /** Only resolves a relative settings path; the run itself uses the title runs' fixed folder. */
  readonly cwd: string;
  readonly runJson: TextGenerationOperations.Runner;
  readonly snapshot: Effect.Effect<ServerProvider>;
}

/**
 * The advisor on the user's own Claude subscription: one `claude -p` per prompt through the same
 * isolated call thread titles use (no tools, hooks or MCP servers), so there is no warm process.
 */
export const makeClaudePromptAdvisorRuntime = (
  options: ClaudePromptAdvisorOptions,
): PromptAdvisorRuntime => {
  const remembered = new Map<string, PromptAdvisorLiveOptions>();
  const activity: Record<PromptAdvisorRole, PromptAdvisorRoleActivity> = {
    advisor: EMPTY_ACTIVITY,
    refiner: EMPTY_ACTIVITY,
  };
  const fail = (detail: string, cause?: unknown) =>
    new TextGenerationError({ operation: OPERATION, detail, cause });

  // A limit can also surface as unreadable output; the instance's usage windows settle it.
  const explain = Effect.fn("ClaudePromptAdvisor.explain")(function* (
    error: TextGenerationError,
    model: string,
  ) {
    const reported = error.detail.startsWith(CLI_FAILURE_PREFIX)
      ? error.detail.slice(CLI_FAILURE_PREFIX.length)
      : error.detail;
    const window = exhaustedWindowFor(
      yield* options.snapshot,
      yield* Clock.currentTimeMillis,
      model,
    );
    if (!USAGE_LIMIT.test(reported) && window === undefined) return fail(reported, error);
    const resets = window?.resetsAt ? ` Resets at ${window.resetsAt}.` : "";
    return fail(`Claude usage limit reached: ${reported.replace(/\.$/, "")}.${resets}`, error);
  });

  const ask = Effect.fn("ClaudePromptAdvisor.ask")(function* (
    prompt: string,
    target: RoleModelSelection,
  ) {
    const model = target.model ?? CLAUDE_ADVISOR_MODELS[0];
    const thinking = claudeAdvisorEffort(target.thinking);
    const { output } = yield* options
      .runJson({
        // Title runs share one working folder, so the advisor leaves no project entry per call.
        operation: "generateThreadTitle",
        cwd: options.cwd,
        prompt: `${prompt}\n\n${ENVELOPE_INSTRUCTION}`,
        outputSchema: Envelope,
        modelSelection: {
          instanceId: ProviderInstanceId.make(options.instanceId),
          model,
          options: [{ id: "effort", value: thinking }],
        },
      })
      .pipe(
        Effect.timeoutOrElse({
          duration: TIMEOUT,
          orElse: () => Effect.fail(fail("Claude advisor timed out.")),
        }),
        Effect.catch((error) => Effect.flip(explain(error, model))),
      );
    const live = {
      activeModel: model,
      activeThinking: thinking,
      availableModels: CLAUDE_ADVISOR_MODELS,
      availableThinking: CLAUDE_ADVISOR_THINKING,
    };
    return { output: output.trim(), live };
  });

  const run = Effect.fn("ClaudePromptAdvisor.run")(function* (
    role: PromptAdvisorRole,
    prompt: string,
    recordActivity: boolean,
    requested: RoleModelSelection | undefined,
  ) {
    const target = requested ?? resolveRoleTarget(getPromptAdvisorConfig(), role);
    const started = yield* Clock.currentTimeMillis;
    const record = (lastError: string | null) =>
      recordActivity
        ? Effect.map(Clock.currentTimeMillis, (finished) => {
            activity[role] = {
              lastSampleAt: finished,
              lastDurationMs: finished - started,
              lastError,
            };
          })
        : Effect.void;
    const { output, live } = yield* ask(prompt, target).pipe(
      Effect.tap(() => record(null)),
      Effect.tapError((error) => record(error.detail)),
    );
    remembered.set(targetSignature(target), live);
    return output;
  });

  const sampleDetailed: PromptAdvisorRuntime["sampleDetailed"] = (input, target) =>
    Effect.map(
      run(
        "advisor",
        buildPromptAdvisorPrompt(input.messages, {
          hasExplicitChoices: input.hasExplicitChoices,
          config: getPromptAdvisorConfig().advisor,
        }),
        true,
        target,
      ),
      (raw) => readPromptAdvisorOutput(raw, input),
    );

  const available = options.snapshot.pipe(
    Effect.map(
      (snapshot) =>
        snapshot.enabled &&
        snapshot.installed &&
        snapshot.auth.status !== "unauthenticated" &&
        isProviderAvailable(snapshot),
    ),
    Effect.orElseSucceed(() => false),
  );

  return {
    available,
    sample: sampleFrom(sampleDetailed, (lastError) => {
      activity.advisor = { ...activity.advisor, lastError };
    }),
    sampleDetailed,
    noteUnparseable: () => {
      activity.advisor = { ...activity.advisor, lastError: UNPARSEABLE_OUTPUT_MESSAGE };
    },
    runPrompt: (prompt, target) => run("refiner", prompt, true, target),
    runAdvisorPrompt: (prompt, target) => run("advisor", prompt, false, target),
    runIsolated: ask,
    inspect: Effect.map(available, (isAvailable) => ({
      available: isAvailable,
      slots: [...remembered].map(([signature, live]) => ({
        signature,
        warm: false,
        uses: 0,
        live,
      })),
      activity: { ...activity },
      presetModels: CLAUDE_ADVISOR_MODELS,
      presetThinking: CLAUDE_ADVISOR_THINKING,
    })),
    retain: () => Effect.void,
    release: () => Effect.void,
  };
};
