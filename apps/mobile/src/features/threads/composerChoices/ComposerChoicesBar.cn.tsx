import { useAtomValue } from "@effect/atom-react";
import {
  activeAdvisorIndices,
  advisorSelection,
  advisorSelectionKey,
  composerChoicesVisible,
  EMPTY_ADVISOR_SELECTION,
  FOLLOW_RECOMMENDATION,
  FOLLOW_RECOMMENDATION_LABEL,
  isAdvisorItemChoice,
  isAdvisorMergeChoice,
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
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentThread,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react-native";
import { useState, useSyncExternalStore } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import * as Dialog from "../../../components/ui/Dialog";
import { cn } from "../../../lib/cn";
import type { ComposerEditorSelection } from "../../../native/T3ComposerEditor.types";
import { useServerConfigs } from "../../../state/entities";
import { orchestrationEnvironment } from "../../../state/orchestration";
import { useEnvironmentQuery } from "../../../state/query";
import { environmentThreadDetails } from "../../../state/threads";
import { setComposerDraftText } from "../../../state/use-composer-drafts";
import {
  composerChoicesRunId,
  dismissComposerChoices,
  isComposerChoicesDismissed,
  offeredSuggestionText,
  readComposerChoiceDismissals,
  retainedAdvisorSelection,
  subscribeComposerChoiceDismissals,
} from "./composerChoicesGate.cn";

const NO_RUNS: ReadonlyArray<OrchestrationV2Run> = [];
const NO_THREAD_ATOM = Atom.make<EnvironmentThread | null>(null).pipe(
  Atom.withLabel("mobile-composer-choices:no-thread"),
);
const NO_TEXT_ATOM = Atom.make<string | null>(null).pipe(
  Atom.withLabel("mobile-composer-choices:no-text"),
);
const selectRuns = (thread: EnvironmentThread | null) => thread?.projection.runs ?? NO_RUNS;

const CHIP = "h-8 max-w-[240px] flex-row items-center gap-1 rounded-full border px-3";

interface ComposerChoicesBarProps {
  readonly environmentId: EnvironmentId;
  readonly thread: EnvironmentThreadShell;
  readonly draftKey: string;
  readonly prompt: string;
  readonly hidden: boolean;
  readonly onSelectionChange: (selection: ComposerEditorSelection) => void;
  /** Sends the draft through the composer's own send path. */
  readonly onSend: () => void;
}

/**
 * Buttons above the composer for the latest completed reply: 按推荐 then its labelled options, and
 * the context advisor's toggles. Shown while the next-step suggestions setting is on.
 */
export function ComposerChoicesBar(props: ComposerChoicesBarProps) {
  const enabled =
    useServerConfigs().get(props.environmentId)?.settings.promptSuggestionsEnabled === true;
  // A thread that never ran (a new-task draft) has no reply, and may not exist on the server yet.
  const threadRef =
    enabled && !props.hidden && props.thread.latestRun !== null
      ? scopeThreadRef(props.environmentId, props.thread.id)
      : null;
  const runs = useAtomValue(
    threadRef === null ? NO_THREAD_ATOM : environmentThreadDetails.threadAtom(threadRef),
    selectRuns,
  );
  const runId = threadRef === null ? null : composerChoicesRunId(props.thread.latestRun, runs);
  const dismissals = useSyncExternalStore(
    subscribeComposerChoiceDismissals,
    readComposerChoiceDismissals,
  );
  if (
    threadRef === null ||
    runId === null ||
    isComposerChoicesDismissed(dismissals, props.environmentId, runId)
  ) {
    return null;
  }
  // Keyed by run so a new turn starts with nothing picked.
  return <ComposerChoicesStrip key={runId} {...props} threadRef={threadRef} runId={runId} />;
}

function ComposerChoicesStrip(
  props: ComposerChoicesBarProps & { readonly threadRef: ScopedThreadRef; readonly runId: RunId },
) {
  const { environmentId, threadRef, runId, prompt } = props;
  const gt = useGT();
  const resolve = useMessages();
  const suggestion = useEnvironmentQuery(
    orchestrationEnvironment.v2.promptSuggestion({
      environmentId,
      input: { threadId: threadRef.threadId },
    }),
  ).data;
  const advisorText = offeredSuggestionText(suggestion, runId);
  const rows = useAtomValue(environmentThreadDetails.timelineVisibleTurnItemsAtom(threadRef));
  const answerId = lastAnswerItem(rows, runId)?.id;
  const text = useAtomValue(
    answerId === undefined
      ? NO_TEXT_ATOM
      : environmentThreadDetails.assistantMessageTextAtom(threadRef, answerId),
  );
  const choices =
    text === null ? [] : mergeComposerChoices(text, parsePromptAdvisorPayload(advisorText) ?? []);
  const advisorChoices = choices.filter(isAdvisorItemChoice);
  const optionChoices = choices.filter(isOptionChoice);

  const [selection, setSelection] = useState<AdvisorSelection>(EMPTY_ADVISOR_SELECTION);
  const selectionKey = advisorSelectionKey(environmentId, threadRef.threadId, runId, advisorText);
  const active = activeAdvisorIndices(selection, selectionKey, prompt, advisorChoices.length);
  const optionKey = optionSelectionKey(environmentId, threadRef.threadId, runId);
  const activeOptions = activeAdvisorIndices(selection, optionKey, prompt, optionChoices.length);
  const visible = composerChoicesVisible(
    choices.length,
    prompt,
    active.length + activeOptions.length,
  );
  const retained = retainedAdvisorSelection(selection, visible);
  if (retained !== selection) setSelection(retained);
  if (!visible) return null;

  const fill = (value: string) => {
    setComposerDraftText(props.draftKey, value);
    props.onSelectionChange({ start: value.length, end: value.length });
  };
  // The draft changes first, so a render between the two updates never sees a stale pick.
  const pickAdvisors = (indices: ReadonlyArray<number>) => {
    const next = advisorSelection(selectionKey, indices, advisorChoices);
    fill(next.generatedText);
    setSelection(next);
  };
  const pickOptions = (indices: ReadonlyArray<number>) => {
    const next = optionSelection(optionKey, indices, optionChoices);
    fill(next.generatedText);
    setSelection(next);
  };
  const press = (choice: ComposerChoice) => {
    if (isOptionChoice(choice)) {
      const index = optionChoices.indexOf(choice);
      pickOptions(toggledAdvisorIndices(activeOptions, index, optionChoices.length));
    } else if (isAdvisorItemChoice(choice)) {
      const index = advisorChoices.indexOf(choice);
      pickAdvisors(toggledAdvisorIndices(active, index, advisorChoices.length));
    } else if (isAdvisorMergeChoice(choice)) {
      pickAdvisors(toggledAdvisorIndices(active, "all", advisorChoices.length));
    } else {
      fill(FOLLOW_RECOMMENDATION);
      props.onSend();
    }
  };
  const allPicked = advisorChoices.length > 0 && active.length === advisorChoices.length;

  return (
    <View className="flex-row items-center pb-2">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        accessibilityRole="toolbar"
        accessibilityLabel={gt`Reply options`}
        className="min-w-0 flex-1"
        contentContainerClassName="gap-1.5 pr-1"
      >
        {choices.map((choice) => {
          const advisor = choice.source === "advisor";
          const toggle = advisor || isOptionChoice(choice);
          const fillLabel =
            choice.fill === FOLLOW_RECOMMENDATION
              ? resolve(FOLLOW_RECOMMENDATION_LABEL)
              : choice.fill;
          const advisorLabel = resolve(choice.label);
          const picked = isOptionChoice(choice)
            ? activeOptions.includes(optionChoices.indexOf(choice))
            : isAdvisorItemChoice(choice)
              ? active.includes(advisorChoices.indexOf(choice))
              : isAdvisorMergeChoice(choice) && allPicked;
          return (
            <Pressable
              key={`${choice.source ?? "reply"}:${choice.kind ?? ""}:${choice.fill}`}
              accessibilityRole="button"
              accessibilityState={toggle ? { selected: picked } : undefined}
              accessibilityHint={advisor ? choice.fill : undefined}
              onPress={() => press(choice)}
              onLongPress={() =>
                Dialog.alert(
                  advisor ? (advisorLabel ?? "") : fillLabel,
                  choice.detail || choice.fill,
                )
              }
              className={cn(
                CHIP,
                advisor && !picked && "border-dashed border-border bg-grouped-card",
                picked && "border-primary bg-primary/10",
                !advisor && !picked && "border-border bg-grouped-card",
                "active:opacity-70",
              )}
            >
              <Text
                numberOfLines={1}
                className={cn(
                  "shrink-0 text-sm",
                  advisor ? "text-foreground-muted" : "font-t3-medium text-foreground",
                )}
              >
                {advisor ? resolve(choice.badge) : fillLabel}
              </Text>
              <Text
                numberOfLines={1}
                className={cn(
                  "min-w-0 shrink text-sm",
                  advisor ? "text-foreground" : "text-foreground-muted",
                )}
              >
                {advisor ? advisorLabel : choice.detail}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Hide reply options`}
        hitSlop={8}
        onPress={() => dismissComposerChoices(environmentId, runId)}
        className="size-8 items-center justify-center active:opacity-70"
      >
        <SymbolView name="xmark" size={12} tintColorClassName="accent-icon" type="monochrome" />
      </Pressable>
    </View>
  );
}
