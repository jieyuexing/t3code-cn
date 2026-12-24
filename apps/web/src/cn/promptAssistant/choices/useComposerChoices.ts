import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { announcedRun } from "@t3tools/client-runtime/state/thread-activity-announcement";
import { useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import {
  useAssistantMessageText,
  useServerConfigs,
  useTimelineVisibleTurnItems,
} from "~/state/entities";
import type { Thread } from "~/types";

import {
  activeAdvisorIndices,
  advisorSelection,
  advisorSelectionKey,
  composerChoicesVisible,
  EMPTY_ADVISOR_SELECTION,
  isAdvisorItemChoice,
  isOptionChoice,
  lastAnswerItem,
  mergeComposerChoices,
  optionSelection,
  optionSelectionKey,
  parsePromptAdvisorPayload,
  toggledAdvisorIndices,
  type AdvisorSelection,
  type ComposerChoice,
} from "@t3tools/client-runtime/composer-choices-cn";

import { useAdvisorEnabled } from "../settings/advisorSwitch.cn";
import { dismissChoices, useChoicesDismissed } from "./composerChoiceDismissal";

export interface ComposerChoicesController {
  readonly choices: ReadonlyArray<ComposerChoice>;
  readonly visible: boolean;
  readonly selectedAdvisorIndices: ReadonlyArray<number>;
  readonly selectedOptionIndices: ReadonlyArray<number>;
  readonly toggleAdvisor: (index: number) => string;
  readonly toggleOption: (index: number) => string;
  readonly toggleAllAdvisors: () => string;
  readonly selectFirstAdvisor: () => string;
  readonly dismiss: () => void;
  readonly resetSelection: () => void;
}

/**
 * The buttons for the thread's latest reply while its run is done and either the Prompt
 * suggestions setting or the context advisor is on; empty after Esc on this run. Advisor buttons support toggling multiple items and
 * stay visible as long as the composer text still matches the generated preview (or is empty).
 * The reply's own options toggle the same way; picking from one group replaces the other's text.
 */
export function useComposerChoices(
  environmentId: EnvironmentId,
  thread: Thread | undefined,
  runs: ReadonlyArray<OrchestrationV2Run>,
  threadRef: ScopedThreadRef,
  promptSuggestion: string | null,
  prompt: string,
): ComposerChoicesController {
  const advisorOn = useAdvisorEnabled(environmentId) === true;
  const enabled =
    useServerConfigs().get(environmentId)?.settings.promptSuggestionsEnabled === true || advisorOn;
  const run = announcedRun(thread?.latestRun ?? null, runs);
  const runId = run?.status === "completed" ? run.runId : null;
  const dismissed = useChoicesDismissed(environmentId, runId);
  // Reading the text only once the run is done keeps streaming from re-rendering the composer.
  const open = enabled && runId !== null && !dismissed ? threadRef : null;
  const rows = useTimelineVisibleTurnItems(open);
  const answerId = open === null || runId === null ? undefined : lastAnswerItem(rows, runId)?.id;
  const text = useAssistantMessageText(open, answerId);
  const advisorItems = parsePromptAdvisorPayload(promptSuggestion) ?? [];
  const choices = text === null ? [] : mergeComposerChoices(text, advisorItems);
  const advisorChoices = choices.filter(isAdvisorItemChoice);
  const optionChoices = choices.filter(isOptionChoice);

  const [selection, setSelection] = useState<AdvisorSelection>(EMPTY_ADVISOR_SELECTION);
  const selectionKey = advisorSelectionKey(
    environmentId,
    threadRef.threadId,
    runId,
    promptSuggestion,
  );
  const activeSelection = activeAdvisorIndices(
    selection,
    selectionKey,
    prompt,
    advisorChoices.length,
  );

  const optionKey = optionSelectionKey(environmentId, threadRef.threadId, runId);
  const activeOptions = activeAdvisorIndices(selection, optionKey, prompt, optionChoices.length);

  const commitSelection = (nextIndices: ReadonlyArray<number>): string => {
    const next = advisorSelection(selectionKey, nextIndices, advisorChoices);
    setSelection(next);
    return next.generatedText;
  };

  const commitOptions = (nextIndices: ReadonlyArray<number>): string => {
    const next = optionSelection(optionKey, nextIndices, optionChoices);
    setSelection(next);
    return next.generatedText;
  };

  const resetSelection = useStableCallback(() => {
    setSelection((current) => (current.indices.length === 0 ? current : EMPTY_ADVISOR_SELECTION));
  });

  return {
    choices,
    visible: composerChoicesVisible(
      choices.length,
      prompt,
      activeSelection.length + activeOptions.length,
    ),
    selectedAdvisorIndices: activeSelection,
    selectedOptionIndices: activeOptions,
    toggleAdvisor: (index) =>
      commitSelection(toggledAdvisorIndices(activeSelection, index, advisorChoices.length)),
    toggleOption: (index) =>
      commitOptions(toggledAdvisorIndices(activeOptions, index, optionChoices.length)),
    toggleAllAdvisors: () =>
      commitSelection(toggledAdvisorIndices(activeSelection, "all", advisorChoices.length)),
    selectFirstAdvisor: () => commitSelection([0]),
    dismiss: () => {
      resetSelection();
      if (runId !== null) dismissChoices(environmentId, runId);
    },
    resetSelection,
  };
}
