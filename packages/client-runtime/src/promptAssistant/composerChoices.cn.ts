import type { OrchestrationV2ProjectedTurnItem, RunId } from "@t3tools/contracts";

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
  readonly label?: string;
  /** The advisor kind's tag shown before the caption. */
  readonly badge?: string;
}

/** The buttons for one reply: its options and 按推荐, or 按推荐 alone when the labels cannot be told apart or only 待你定 is there. */
export function composerChoices(reply: string): ReadonlyArray<ComposerChoice> {
  const options = replyOptions(reply);
  const follow: ComposerChoice = { fill: FOLLOW_RECOMMENDATION, detail: "" };
  if (options !== "multi" && options.length >= 2) {
    return [...options.map((option) => ({ fill: option.label, detail: option.text })), follow];
  }
  return options === "multi" || pendingItems(reply).length > 0 ? [follow] : [];
}

const CJK = /[\u3040-\u30ff\u3400-\u9fff]/;
const BADGES: Record<PromptAdvisorKind, { readonly zh: string; readonly en: string }> = {
  challenge: { zh: "反问", en: "Challenge" },
  next: { zh: "推进", en: "Next" },
  angle: { zh: "换角度", en: "Angle" },
};
const BESIDE_RULES: Record<"challenge" | "angle", { readonly zh: string; readonly en: string }> = {
  challenge: { zh: "盲点", en: "Blind spot" },
  angle: { zh: "换角度", en: "Angle" },
};

function advisorChoice(item: PromptAdvisorItem, beside: boolean): ComposerChoice {
  const badges = beside && item.kind !== "next" ? BESIDE_RULES[item.kind] : BADGES[item.kind];
  return {
    source: "advisor",
    kind: item.kind,
    badge: CJK.test(item.fill) ? badges.zh : badges.en,
    label: item.label,
    fill: item.fill,
    detail: "",
  };
}

const MERGE_COPY = {
  zh: {
    badge: "全部",
    label: (count: number) => `合并 ${count} 条`,
    header: "请逐条回应以下几点：",
  },
  en: {
    badge: "All",
    label: (count: number) => `Merge ${count}`,
    header: "Please respond to each point:",
  },
} as const;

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

/** Whether a choice is the trailing select-all/clear-all advisor merge button. */
export function isAdvisorMergeChoice(choice: ComposerChoice): boolean {
  return choice.source === "advisor" && choice.kind === undefined;
}

/** Format the composer text for the selected advisor items (already in display order). */
export function formatAdvisorSelection(selected: ReadonlyArray<{ readonly fill: string }>): string {
  if (selected.length === 0) return "";
  if (selected.length === 1) return selected[0]!.fill;
  const copy = selected.some((item) => CJK.test(item.fill)) ? MERGE_COPY.zh : MERGE_COPY.en;
  return mergedAdvisorFill(selected, copy.header);
}

/**
 * The reply's own buttons, shown at once, with the context advisor's suggestions: one blind-spot
 * or angle button beside rule buttons, all of them when the reply held no options (plus a trailing
 * merge chip when 2+ advisor items appear alone).
 */
export function mergeComposerChoices(
  reply: string,
  advisorItems: ReadonlyArray<PromptAdvisorItem>,
): ReadonlyArray<ComposerChoice> {
  const rules = composerChoices(reply);
  if (rules.length === 0) {
    const advisors = advisorItems.map((item) => advisorChoice(item, false));
    if (advisors.length < 2) return advisors;
    const copy = advisorItems.some((item) => CJK.test(item.fill)) ? MERGE_COPY.zh : MERGE_COPY.en;
    return [
      ...advisors,
      {
        source: "advisor",
        badge: copy.badge,
        label: copy.label(advisors.length),
        fill: mergedAdvisorFill(advisorItems, copy.header),
        detail: "",
      },
    ];
  }
  const extra =
    advisorItems.find((item) => item.kind === "challenge") ??
    advisorItems.find((item) => item.kind === "angle");
  return extra === undefined ? rules : [...rules, advisorChoice(extra, true)];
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

/** The picked advisor buttons, while the selection is this strip's and the composer still holds its text. */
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
