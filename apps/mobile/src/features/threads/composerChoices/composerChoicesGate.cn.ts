import {
  EMPTY_ADVISOR_SELECTION,
  type AdvisorSelection,
} from "@t3tools/client-runtime/composer-choices-cn";
import { announcedRun } from "@t3tools/client-runtime/state/thread-activity-announcement";
import type { ThreadRunSummary } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, RunId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2PromptSuggestion,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";

/** The run whose reply the strip answers: the thread's latest run that ran, once it completed. */
export function composerChoicesRunId(
  latestRun: ThreadRunSummary | null,
  runs: ReadonlyArray<OrchestrationV2Run>,
): RunId | null {
  const run = announcedRun(latestRun, runs);
  return run?.status === "completed" ? run.runId : null;
}

/** The server's suggestion text, only while it belongs to the run the strip answers. */
export function offeredSuggestionText(
  suggestion: OrchestrationV2PromptSuggestion | null,
  runId: RunId | null,
): string | null {
  return suggestion !== null && runId !== null && suggestion.runId === runId
    ? suggestion.text
    : null;
}

/**
 * The selection to keep after a render: once the strip stops showing (the user edited the text),
 * its picks are forgotten, so backspacing to the old text does not bring the strip back.
 */
export function retainedAdvisorSelection(
  selection: AdvisorSelection,
  visible: boolean,
): AdvisorSelection {
  return visible || selection.indices.length === 0 ? selection : EMPTY_ADVISOR_SELECTION;
}

// Closed strips, kept across remounts; run ids derive from thread ids, so the environment is part of the key.
let dismissed: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const dismissalKey = (environmentId: EnvironmentId, runId: RunId) =>
  `${environmentId}\u0000${runId}`;

export function subscribeComposerChoiceDismissals(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function readComposerChoiceDismissals(): ReadonlySet<string> {
  return dismissed;
}

export function isComposerChoicesDismissed(
  keys: ReadonlySet<string>,
  environmentId: EnvironmentId,
  runId: RunId,
): boolean {
  return keys.has(dismissalKey(environmentId, runId));
}

export function dismissComposerChoices(environmentId: EnvironmentId, runId: RunId): void {
  dismissed = new Set(dismissed).add(dismissalKey(environmentId, runId));
  for (const listener of listeners) listener();
}
