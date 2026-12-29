import { msg, part, plural, type Msg } from "gt-i18n";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import type { RunId } from "@t3tools/contracts/baseSchemas";

import { pendingItems } from "./replyPending.cn.ts";
import { replyOptions } from "./replyOptions.cn.ts";
import type { PromptAdvisorItem, PromptAdvisorKind } from "./promptAdvisorPayload.cn.ts";

export {
  isPromptAdvisorPayload,
  parsePromptAdvisorPayload,
  PROMPT_ADVISOR_PREFIX,
  type PromptAdvisorItem,
  type PromptAdvisorKind,
} from "./promptAdvisorPayload.cn.ts";

/** The text that tells a thread to take the recommendation it just wrote. */
export const FOLLOW_RECOMMENDATION = "按推荐";

export interface ComposerChoice {
  /** What lands in the composer. */
  readonly fill: string;
  /** The label next to the button text; empty for the follow-the-recommendation button. */
  readonly detail: string;
  /** Absent on a button read from the reply's own options. */
  readonly source?: "rule" | "advisor";
  readonly kind?: PromptAdvisorKind;
  /** The advisor's caption for the button. */
  readonly label?: string | Msg;
  /** The advisor kind's tag shown before the caption. */
  readonly badge?: string | Msg;
}

/** The buttons for one reply: 按推荐 then its options, or 按推荐 alone when the labels cannot be told apart or only 待你定 is there. */
export function composerChoices(reply: string): ReadonlyArray<ComposerChoice> {
  const options = replyOptions(reply);
  const follow: ComposerChoice = { fill: FOLLOW_RECOMMENDATION, detail: "" };
  if (options !== "multi" && options.length >= 2) {
    return [follow, ...options.map((option) => ({ fill: option.label, detail: option.text }))];
  }
  return options === "multi" || pendingItems(reply).length > 0 ? [follow] : [];
}

const CJK = /[\u3040-\u30ff\u3400-\u9fff]/;
const BADGES = {
  challenge: msg({ context: "reply advisor action" })`Challenge`,
  next: msg({ context: "reply advisor action" })`Next`,
  angle: msg({ context: "reply advisor action" })`Angle`,
};

export const FOLLOW_RECOMMENDATION_LABEL = msg("Follow advice");

function advisorChoice(item: PromptAdvisorItem): ComposerChoice {
  return {
    source: "advisor",
    kind: item.kind,
    badge: BADGES[item.kind],
    label: item.label,
    fill: item.fill,
    detail: "",
  };
}

const advisorHeader = (items: ReadonlyArray<{ readonly fill: string }>) =>
  items.some((item) => CJK.test(item.fill))
    ? "请逐条回应以下几点："
    : "Please respond to each point:";

/** Combine multiple advisor prompts into one numbered follow-up message. */
function mergedAdvisorFill(
  items: ReadonlyArray<{ readonly fill: string }>,
  header: string,
): string {
  return [header, ...items.map((item, index) => `${index + 1}. ${item.fill}`)].join("\n");
}

/** Whether a choice is an individual selectable context-advisor button. */
export function isAdvisorItemChoice(choice: ComposerChoice): boolean {
  return choice.source === "advisor" && choice.kind !== undefined;
}

/** Whether a choice is the leading select-all/clear-all advisor merge button. */
export function isAdvisorMergeChoice(choice: ComposerChoice): boolean {
  return choice.source === "advisor" && choice.kind === undefined;
}

/** Whether a choice is one of the reply's own labelled options, as opposed to 按推荐 or an advisor button. */
export function isOptionChoice(choice: ComposerChoice): boolean {
  return choice.source !== "advisor" && choice.fill !== FOLLOW_RECOMMENDATION;
}

/** Format the composer text for the selected advisor items (already in display order). */
export function formatAdvisorSelection(selected: ReadonlyArray<{ readonly fill: string }>): string {
  if (selected.length === 0) return "";
  if (selected.length === 1) return selected[0]!.fill;
  return mergedAdvisorFill(selected, advisorHeader(selected));
}

/** The composer text for the picked reply options: one `选 <label>：<text>` line each, in display order. */
export function formatOptionSelection(
  selected: ReadonlyArray<Pick<ComposerChoice, "fill" | "detail">>,
): string {
  return selected
    .map((option) =>
      option.detail === "" ? `选 ${option.fill}` : `选 ${option.fill}：${option.detail}`,
    )
    .join("\n");
}

/**
 * The context advisor's suggestions (prefixed with a merge toggle when 2+ items exist) placed to
 * the left of the reply's own rule buttons.
 */
export function mergeComposerChoices(
  reply: string,
  advisorItems: ReadonlyArray<PromptAdvisorItem>,
): ReadonlyArray<ComposerChoice> {
  const rules = composerChoices(reply);
  if (advisorItems.length === 0) return rules;
  const advisors = advisorItems.map(advisorChoice);
  if (advisors.length < 2) return [...advisors, ...rules];
  const count = advisors.length;
  const merge: ComposerChoice = {
    source: "advisor",
    badge: msg({ context: "select all advisor suggestions" })`All`,
    label: msg`${plural({ count }, { one: part`Merge ${{ count }}`, other: part`Merge ${{ count }}` })}`,
    fill: mergedAdvisorFill(advisorItems, advisorHeader(advisorItems)),
    detail: "",
  };
  return [merge, ...advisors, ...rules];
}

/** Advisor buttons picked for one run's strip, and the composer text picking them produced. */
export interface AdvisorSelection {
  /** The environment, thread, run and suggestion the selection belongs to. */
  readonly key: string;
  readonly indices: ReadonlyArray<number>;
  readonly generatedText: string;
}

const NO_INDICES: ReadonlyArray<number> = [];
export const EMPTY_ADVISOR_SELECTION: AdvisorSelection = {
  key: "",
  indices: NO_INDICES,
  generatedText: "",
};

export function advisorSelectionKey(
  environmentId: string,
  threadId: string,
  runId: RunId | null,
  promptSuggestion: string | null,
): string {
  return runId === null
    ? ""
    : `${environmentId}\u0000${threadId}\u0000${runId}\u0000${promptSuggestion ?? ""}`;
}

/**
 * The key for the reply options' picks on one run. It leaves out the advisor's suggestion, so a
 * suggestion arriving late does not drop a pick, and differs from `advisorSelectionKey`, so
 * picking from one group replaces the other group's text.
 */
export function optionSelectionKey(
  environmentId: string,
  threadId: string,
  runId: RunId | null,
): string {
  return runId === null
    ? ""
    : `${advisorSelectionKey(environmentId, threadId, runId, null)}\u0000option`;
}

/** The picked buttons of one group (advisor or reply option), while the selection is this strip's and the composer still holds its text. */
export function activeAdvisorIndices(
  selection: AdvisorSelection,
  key: string,
  prompt: string,
  advisorCount: number,
): ReadonlyArray<number> {
  return selection.key === key && selection.indices.length > 0 && prompt === selection.generatedText
    ? selection.indices.filter((index) => index >= 0 && index < advisorCount)
    : NO_INDICES;
}

/** The indices after pressing advisor button `index`, or the merge button for "all". */
export function toggledAdvisorIndices(
  active: ReadonlyArray<number>,
  index: number | "all",
  advisorCount: number,
): ReadonlyArray<number> {
  if (index === "all") {
    return active.length === advisorCount
      ? NO_INDICES
      : Array.from({ length: advisorCount }, (_, item) => item);
  }
  return active.includes(index)
    ? active.filter((item) => item !== index)
    : [...active, index].sort((a, b) => a - b);
}

/** A selection of `indices` among the strip's advisor buttons, with the text it fills in. */
export function advisorSelection(
  key: string,
  indices: ReadonlyArray<number>,
  advisorChoices: ReadonlyArray<ComposerChoice>,
): AdvisorSelection {
  const valid = indices.filter((index) => index >= 0 && index < advisorChoices.length);
  return {
    key,
    indices: valid,
    generatedText: formatAdvisorSelection(valid.map((index) => advisorChoices[index]!)),
  };
}

/** A selection of `indices` among the strip's reply option buttons, with the text it fills in. */
export function optionSelection(
  key: string,
  indices: ReadonlyArray<number>,
  optionChoices: ReadonlyArray<ComposerChoice>,
): AdvisorSelection {
  const valid = indices.filter((index) => index >= 0 && index < optionChoices.length);
  return {
    key,
    indices: valid,
    generatedText: formatOptionSelection(valid.map((index) => optionChoices[index]!)),
  };
}

/** The strip shows over an empty composer, or one still holding the advisor text it generated. */
export function composerChoicesVisible(
  choiceCount: number,
  prompt: string,
  activeCount: number,
): boolean {
  return choiceCount > 0 && (prompt.length === 0 || activeCount > 0);
}

/** The item of the run's last assistant message that is not a commentary line, or undefined. */
export function lastAnswerItem(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  runId: RunId,
) {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const { item, visibility } = rows[index]!;
    if (
      visibility === "local" &&
      item.type === "assistant_message" &&
      item.runId === runId &&
      item.phase !== "commentary"
    ) {
      return item;
    }
  }
  return undefined;
}
