import type { OrchestrationV2ProjectedTurnItem, RunId } from "@t3tools/contracts";

import { pendingItems } from "./replyPending.cn.ts";
import { replyOptions } from "./replyOptions.cn.ts";
import type {
  PromptAdvisorItem,
  PromptAdvisorKind,
  PromptAdvisorStyle,
} from "./promptAdvisorPayload.cn.ts";

export {
  isPromptAdvisorPayload,
  parsePromptAdvisorPayload,
  parsePromptAdvisorStyle,
  PROMPT_ADVISOR_PREFIX,
  type PromptAdvisorItem,
  type PromptAdvisorKind,
  type PromptAdvisorStyle,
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
  /** Set on a Socratic advisor question: picked one at a time, never merged. */
  readonly style?: "socratic";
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
const BADGES: Record<PromptAdvisorKind, { readonly zh: string; readonly en: string }> = {
  challenge: { zh: "反问", en: "Challenge" },
  next: { zh: "推进", en: "Next" },
  angle: { zh: "换角度", en: "Angle" },
};

const SOCRATIC_BADGE = { zh: "思考", en: "Think" } as const;

/**
 * Picking a Socratic question fills this, so the user answers it in their own words. The markers
 * are fixed: they tell the agent the line is a quoted question, and let usage be counted later.
 */
const SOCRATIC_ANCHOR = {
  zh: { question: "顾问反问：", answer: "我的回答：" },
  en: { question: "Advisor question: ", answer: "My answer:" },
} as const;

function socraticAnchor(fill: string): string {
  const copy = CJK.test(fill) ? SOCRATIC_ANCHOR.zh : SOCRATIC_ANCHOR.en;
  return `${copy.question}${fill}\n${copy.answer}`;
}

function advisorChoice(item: PromptAdvisorItem, style: PromptAdvisorStyle): ComposerChoice {
  const zh = CJK.test(item.fill);
  if (style === "socratic") {
    return {
      source: "advisor",
      kind: item.kind,
      badge: zh ? SOCRATIC_BADGE.zh : SOCRATIC_BADGE.en,
      label: item.label,
      fill: item.fill,
      detail: "",
      style,
    };
  }
  const badges = BADGES[item.kind];
  return {
    source: "advisor",
    kind: item.kind,
    badge: zh ? badges.zh : badges.en,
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

/** Whether a choice is the leading select-all/clear-all advisor merge button. */
export function isAdvisorMergeChoice(choice: ComposerChoice): boolean {
  return choice.source === "advisor" && choice.kind === undefined;
}

/** Whether the strip's advisor buttons are Socratic questions, picked one at a time. */
export function isSocraticAdvisor(advisorChoices: ReadonlyArray<ComposerChoice>): boolean {
  return advisorChoices.some((choice) => choice.style === "socratic");
}

/**
 * Format the composer text for the selected advisor items (already in display order). A Socratic
 * question is never merged: only the first one becomes a question for the user to answer.
 */
export function formatAdvisorSelection(
  selected: ReadonlyArray<{ readonly fill: string; readonly style?: "socratic" }>,
): string {
  if (selected.length === 0) return "";
  if (selected[0]!.style === "socratic") return socraticAnchor(selected[0]!.fill);
  if (selected.length === 1) return selected[0]!.fill;
  const copy = selected.some((item) => CJK.test(item.fill)) ? MERGE_COPY.zh : MERGE_COPY.en;
  return mergedAdvisorFill(selected, copy.header);
}

/**
 * The context advisor's suggestions (prefixed with a merge toggle when 2+ direct items exist)
 * placed to the left of the reply's own rule buttons. Socratic questions never get a merge toggle.
 */
export function mergeComposerChoices(
  reply: string,
  advisorItems: ReadonlyArray<PromptAdvisorItem>,
  style: PromptAdvisorStyle = "direct",
): ReadonlyArray<ComposerChoice> {
  const rules = composerChoices(reply);
  if (advisorItems.length === 0) return rules;
  const advisors = advisorItems.map((item) => advisorChoice(item, style));
  if (advisors.length < 2 || style === "socratic") return [...advisors, ...rules];
  const copy = advisorItems.some((item) => CJK.test(item.fill)) ? MERGE_COPY.zh : MERGE_COPY.en;
  const merge: ComposerChoice = {
    source: "advisor",
    badge: copy.badge,
    label: copy.label(advisors.length),
    fill: mergedAdvisorFill(advisorItems, copy.header),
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

/**
 * The indices after pressing advisor button `index`, or the merge button for "all". With `single`
 * (Socratic questions) a press replaces the pick and "all" does nothing.
 */
export function toggledAdvisorIndices(
  active: ReadonlyArray<number>,
  index: number | "all",
  advisorCount: number,
  single = false,
): ReadonlyArray<number> {
  if (single) {
    if (index === "all") return active;
    return active.includes(index) ? NO_INDICES : [index];
  }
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
  const inRange = indices.filter((index) => index >= 0 && index < advisorChoices.length);
  const valid = isSocraticAdvisor(advisorChoices) ? inRange.slice(0, 1) : inRange;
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
