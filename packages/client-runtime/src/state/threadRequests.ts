import type { EnvironmentId, ThreadId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2UserInputQuestion,
} from "@t3tools/contracts/orchestrationV2";
import type {
  ProviderApprovalFullAccessOverride,
  ProviderApprovalOption,
  ProviderApprovalPushHooks,
  ProviderApprovalDecision,
  ProviderRequestKind,
} from "@t3tools/contracts/providerPolicy";
import { backgroundWorkNeedsUserAction } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Atom from "effect/reactivity/Atom";
import { deadlineStore } from "../clock.ts";
import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import { childQuestionAnswerDeadline, visibleMountedChildren } from "./childThreads.cn.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import {
  getProjectionArrayReplacementIndex,
  replaceProjectionArrayItem,
} from "./orchestrationV2Projection.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { PendingUserInputDraftAnswer } from "./pendingUserInput.ts";
import { leaksCompanyData } from "./researchThreads.cn.ts";
import * as DateTime from "effect/DateTime";
import type { AtomCommandResult } from "./runtime.ts";
import type { ThreadStructure, ThreadStructureVisibleTurnItem } from "./models.ts";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

export type ApprovalResponder = (
  requestId: RuntimeRequestId,
  decision: ProviderApprovalDecision,
  feedback?: string,
) => Promise<AtomCommandResult<unknown, unknown> | undefined>;

/** Feedback belongs to the displayed request, which may be a native child's tool call. */
export async function sendApprovalFeedback(
  approval: ThreadPendingApproval,
  feedback: string,
  respond: ApprovalResponder,
): Promise<boolean> {
  if (!approval.supportsFeedback || approval.responseCapability !== "live" || !feedback.trim())
    return false;
  return (await respond(approval.requestId, "decline", feedback.trim()))?._tag === "Success";
}

/** Declines every approval a redirect replaces; any one still pending would block the agent. */
export async function declinePendingApprovals(
  approvals: ReadonlyArray<ThreadPendingApproval>,
  respond: ApprovalResponder,
): Promise<boolean> {
  for (const approval of approvals) {
    // A request the provider can no longer answer has nothing to decline.
    if (approval.responseCapability !== "live") continue;
    if ((await respond(approval.requestId, "decline"))?._tag !== "Success") return false;
  }
  return true;
}

export interface ThreadPendingApproval {
  readonly requestId: RuntimeRequestId;
  readonly requestKind: ProviderRequestKind;
  readonly createdAt: string;
  readonly detail?: string;
  readonly reason?: string;
  readonly fullAccessOverride?: ProviderApprovalFullAccessOverride;
  readonly appName?: string;
  /** Set when T3 Code itself asks to run a repository's push hooks; `detail` is the same in one sentence. */
  readonly pushHooks?: ProviderApprovalPushHooks;
  readonly options?: ReadonlyArray<ProviderApprovalOption>;
  readonly responseCapability: "live" | "not_resumable";
  readonly supportsFeedback?: boolean;
}

export interface ApprovalTextPart {
  readonly text: string;
  /** Set when `text` names a character a screen would not draw. */
  readonly named?: true;
}

// Control, format, separator and ignorable characters draw as nothing or as a blank box, and some
// reorder the text beside them. A line feed and a tab draw as themselves and are not in the set.
const UNDRAWN = /[\0-\x08\x0B-\x1F\x7F-\x9F\p{Zl}\p{Zp}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const UNDRAWN_NAMES: Readonly<Record<string, string>> = {
  "\r": "\\r",
  "\b": "\\b",
  "\u001B": "\\e",
};
const PICTOGRAPH = /^\p{Extended_Pictographic}$/u;
// The pictographic range also holds code points reserved for emoji that do not exist yet.
const EMOJI = /^\p{Emoji}$/u;
const SKIN_TONE_BASE = /^\p{Emoji_Modifier_Base}$/u;
const JOINER = 0x200d;
const TEXT_SELECTOR = 0xfe0e;
const EMOJI_SELECTOR = 0xfe0f;
const KEYCAP = 0x20e3;

const isSkinTone = (codePoint: number) => codePoint >= 0x1f3fb && codePoint <= 0x1f3ff;
// An emoji that is not a skin tone, which only colours the emoji before it.
const isPicture = (codePoint: number) => {
  if (codePoint < 0 || isSkinTone(codePoint)) return false;
  const character = String.fromCodePoint(codePoint);
  return PICTOGRAPH.test(character) && EMOJI.test(character);
};
// A digit, # or *.
const isKeycapBase = (codePoint: number) =>
  (codePoint >= 0x30 && codePoint <= 0x39) || codePoint === 0x23 || codePoint === 0x2a;

/** The code point that ends at `end`, or -1 at the start of the text. */
function codePointBefore(text: string, end: number): number {
  if (end <= 0) return -1;
  const unit = text.charCodeAt(end - 1);
  if (unit >= 0xdc00 && unit <= 0xdfff && end >= 2) {
    const lead = text.charCodeAt(end - 2);
    if (lead >= 0xd800 && lead <= 0xdbff) return text.codePointAt(end - 2) ?? unit;
  }
  return unit;
}

/**
 * Whether the undrawn character at `index` is part of an emoji: a joiner directly between two
 * emoji, or a presentation selector directly after an emoji or in a keycap. It reads at most two
 * code points before the character and one after it.
 */
function isInsideEmoji(text: string, index: number, codePoint: number): boolean {
  if (codePoint !== JOINER && codePoint !== EMOJI_SELECTOR && codePoint !== TEXT_SELECTOR) {
    return false;
  }
  const before = codePointBefore(text, index);
  const after = text.codePointAt(index + 1) ?? -1;
  if (codePoint !== JOINER) {
    return (
      isPicture(before) ||
      (codePoint === EMOJI_SELECTOR && isKeycapBase(before) && after === KEYCAP)
    );
  }
  if (!isPicture(after)) return false;
  if (isPicture(before)) return true;
  // The emoji before the joiner may end in its emoji selector or its skin tone.
  const base = codePointBefore(text, index - (before > 0xffff ? 2 : 1));
  if (before === EMOJI_SELECTOR) return isPicture(base);
  return isSkinTone(before) && base >= 0 && SKIN_TONE_BASE.test(String.fromCodePoint(base));
}

export interface ApprovalTextLimit {
  /** UTF-16 units of the text a card shows at most, its beginning and its end together. */
  readonly length: number;
  /** Runs of named characters, each one element in a card, shown at most in the beginning. */
  readonly namedRuns: number;
  /** UTF-16 units of the end of the text shown at most when the text is cut. */
  readonly tailLength: number;
  /** Runs of named characters shown at most in the end. */
  readonly tailNamedRuns: number;
}

// A card draws one element per run of named characters and lays the whole text out at once, so
// both are bounded: measured in Chromium, the web card at these limits renders in about 100 ms,
// and past them the time grows in step with the text. The end comes out of the same 100,000
// units (some 1,250 full lines, 50 of them the end) and adds at most a tenth to the elements.
const APPROVAL_TEXT_LIMIT: ApprovalTextLimit = {
  length: 100_000,
  namedRuns: 2_000,
  tailLength: 4_000,
  tailNamedRuns: 200,
};

export interface ApprovalTextScan {
  /** The text, or its shown beginning when it is cut. A run of named characters is one part. */
  readonly parts: ReadonlyArray<ApprovalTextPart>;
  /** The shown end of a cut text. Empty when the text is not cut. */
  readonly tail: ReadonlyArray<ApprovalTextPart>;
  /** UTF-16 units of the text that `parts` covers. */
  readonly shownLength: number;
  /** UTF-16 units between the beginning and the end that no part covers. 0 when not cut. */
  readonly hiddenLength: number;
  /** UTF-16 units of the whole text. */
  readonly length: number;
}

const isLowSurrogate = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;
const isHighSurrogate = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
/** Whether `index` is between the two halves of one code point. */
const splitsCodePoint = (text: string, index: number) =>
  index > 0 &&
  index < text.length &&
  isLowSurrogate(text.charCodeAt(index)) &&
  isHighSurrogate(text.charCodeAt(index - 1));

/**
 * `shown` in parts, each character a screen would not draw replaced by its name, up to
 * `namedRuns` runs. `starts[i]` is where part `i` begins in `shown` and `stop` where the parts
 * end. One pass: the work per character does not depend on what surrounds it.
 */
function scanApprovalText(shown: string, namedRuns: number) {
  const parts: ApprovalTextPart[] = [];
  const starts: number[] = [];
  let stop = shown.length;
  let end = 0;
  let names = "";
  let namesStart = 0;
  let runs = 0;
  for (const match of shown.matchAll(UNDRAWN)) {
    const [character] = match;
    const codePoint = character.codePointAt(0) ?? 0;
    if (isInsideEmoji(shown, match.index, codePoint)) continue;
    if (match.index > end || names === "") {
      if (runs === namedRuns) {
        stop = match.index;
        break;
      }
      if (names !== "") {
        parts.push({ text: names, named: true });
        starts.push(namesStart);
      }
      if (match.index > end) {
        parts.push({ text: shown.slice(end, match.index) });
        starts.push(end);
      }
      names = "";
      namesStart = match.index;
      runs += 1;
    }
    names +=
      UNDRAWN_NAMES[character] ?? `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;
    end = match.index + character.length;
  }
  if (names !== "") {
    parts.push({ text: names, named: true });
    starts.push(namesStart);
  }
  if (end < stop) {
    parts.push({ text: shown.slice(end, stop) });
    starts.push(end);
  }
  return { parts, starts, stop };
}

/**
 * Approval text in parts, each character a screen would not draw replaced by its name. Text that
 * passes `limit` is cut in the middle: `parts` is its beginning and `tail` its end, so what the
 * text ends with is always shown. Only the shown text is read, in one pass, and a cut never falls
 * inside a code point.
 */
export function approvalTextParts(
  text: string,
  limit: ApprovalTextLimit = APPROVAL_TEXT_LIMIT,
): ApprovalTextScan {
  const { length } = text;
  const tailLength = Math.max(0, Math.min(limit.tailLength, limit.length));
  let headEnd = length > limit.length ? Math.max(0, limit.length - tailLength) : length;
  if (splitsCodePoint(text, headEnd)) headEnd -= 1;
  const head = scanApprovalText(headEnd < length ? text.slice(0, headEnd) : text, limit.namedRuns);
  if (head.stop === length) {
    return { parts: head.parts, tail: [], shownLength: length, hiddenLength: 0, length };
  }

  let tailStart = Math.max(head.stop, length - tailLength);
  if (splitsCodePoint(text, tailStart)) tailStart += 1;
  const end = scanApprovalText(text.slice(tailStart), Number.POSITIVE_INFINITY);
  // Past its runs the end keeps the last of them: it starts after the run before those.
  let first = 0;
  for (let index = end.parts.length - 1, runs = 0; index >= 0; index -= 1) {
    if (!end.parts[index]?.named) continue;
    if (runs === limit.tailNamedRuns) {
      first = index + 1;
      break;
    }
    runs += 1;
  }
  const tail = first === 0 ? end.parts : end.parts.slice(first);
  tailStart += end.starts[first] ?? end.stop;

  // The end begins where the beginning stopped: nothing is hidden, so the text is not cut.
  if (tailStart === head.stop) {
    return {
      parts: [...head.parts, ...tail],
      tail: [],
      shownLength: length,
      hiddenLength: 0,
      length,
    };
  }
  return {
    parts: head.parts,
    tail,
    shownLength: head.stop,
    hiddenLength: tailStart - head.stop,
    length,
  };
}

export const PUSH_HOOKS_APPROVAL_LABEL = msg("Push hooks approval");
export const PROJECT_APPROVAL_LABEL = msg("Always allow in this project");
export const PUSH_HOOKS_APPROVAL_QUESTION = msg("Run this repository's push hooks?");

export interface ApprovalDetailRow {
  readonly label: string;
  /** Plain text ahead of the code: a configured hook's name. */
  readonly name?: string;
  /** A branch, file path or command. */
  readonly code: string;
}

/** What a push hooks approval names: the branch, then each hook the push would run. */
export function pushHooksApprovalRows(
  pushHooks: ProviderApprovalPushHooks,
  resolve: M = mSource,
): ReadonlyArray<ApprovalDetailRow> {
  return [
    { label: resolve(msg({ context: "field label" })`Branch`), code: pushHooks.branch },
    ...pushHooks.files.map((file) => ({ label: resolve(msg("Hook file")), code: file })),
    ...pushHooks.commands.map(({ name, command }) => ({
      label: resolve(msg({ context: "a hook Git's configuration defines" })`Configured hook`),
      name,
      code: command,
    })),
  ];
}

export const FULL_ACCESS_OVERRIDE_QUESTION = msg("Why am I being asked this?");

export function fullAccessOverrideExplanation(
  override: ProviderApprovalFullAccessOverride,
  resolve: M = mSource,
): string {
  return override === "ask_rule"
    ? resolve(
        msg(
          "Full access skips approvals, but an ask rule in the agent's own settings matches this action, so it still asks. Remove or narrow that rule to stop these prompts.",
        ),
      )
    : resolve(
        msg(
          "Full access skips approvals, but the agent still stops for a few safety checks of its own that no setting can skip, such as a delete whose path it can't verify. T3 Code can't turn these off, so check the request and approve it if it's what you expect.",
        ),
      );
}

export interface ThreadUserInputQuestion extends Omit<
  OrchestrationV2UserInputQuestion,
  "multiSelect"
> {
  readonly multiSelect: boolean;
}

export interface ThreadPendingUserInput {
  readonly requestId: RuntimeRequestId;
  readonly createdAt: string;
  readonly questions: ReadonlyArray<ThreadUserInputQuestion>;
  readonly responseCapability: OrchestrationV2RuntimeRequest["responseCapability"]["type"];
  readonly responseMode?: "message";
  readonly dismissible: boolean;
}

export function questionAnswerModel(
  request: ThreadPendingUserInput,
  saved: ModelSelection | undefined,
  pick: ModelSelection | undefined,
) {
  return request.responseCapability === "message" &&
    saved &&
    pick &&
    pick.instanceId !== saved.instanceId
    ? { modelSelection: pick }
    : {};
}

export interface PendingThreadRequests {
  readonly approvals: ReadonlyArray<ThreadPendingApproval>;
  readonly userInputs: ReadonlyArray<ThreadPendingUserInput>;
}

export function seedUserInputDraftAnswers<Draft extends { readonly customAnswer?: string }>(
  questions: ReadonlyArray<
    Pick<OrchestrationV2UserInputQuestion, "id" | "allowCustomAnswer" | "initialAnswer">
  >,
  drafts: Record<string, Draft>,
): Record<string, Draft | { customAnswer: string }> {
  // Entries, not assignment, so an id such as `__proto__` becomes an own draft.
  const seeds = questions.flatMap((question) =>
    question.initialAnswer === undefined ||
    question.allowCustomAnswer === false ||
    Object.hasOwn(drafts, question.id)
      ? []
      : [[question.id, { customAnswer: question.initialAnswer }] as const],
  );
  return seeds.length === 0 ? drafts : { ...drafts, ...Object.fromEntries(seeds) };
}

/** Keys a user-input draft by thread so a thread's resolved requests can be pruned together. */
export function userInputDraftKey(
  environmentId: string,
  threadId: string | null,
  requestId: string | undefined,
): string {
  return JSON.stringify([environmentId, threadId, requestId]);
}

/**
 * Drops the thread's drafts for requests outside `pendingRequestIds`, leaving
 * other threads alone. Returns the input itself when nothing is dropped.
 */
export function pruneResolvedUserInputDrafts<T>(
  draftsByRequestKey: Record<string, T>,
  environmentId: string,
  threadId: string,
  pendingRequestIds: ReadonlyArray<string>,
): Record<string, T> {
  const threadPrefix = JSON.stringify([environmentId, threadId]).slice(0, -1);
  const pendingKeys = new Set(
    pendingRequestIds.map((requestId) => userInputDraftKey(environmentId, threadId, requestId)),
  );
  const retained = Object.entries(draftsByRequestKey).filter(
    ([key]) => !key.startsWith(threadPrefix) || pendingKeys.has(key),
  );
  return retained.length === Object.keys(draftsByRequestKey).length
    ? draftsByRequestKey
    : Object.fromEntries(retained);
}

/** Custom answers typed for `unansweredRequestIds`, which closed unsent. */
export function unsentCustomAnswers(
  draftsByRequestKey: Record<string, Record<string, PendingUserInputDraftAnswer>>,
  environmentId: string,
  threadId: string,
  unansweredRequestIds: ReadonlyArray<string>,
): string[] {
  return unansweredRequestIds.flatMap((requestId) =>
    Object.values(draftsByRequestKey[userInputDraftKey(environmentId, threadId, requestId)] ?? {})
      .map((draft) => draft.customAnswer?.trim() ?? "")
      .filter((answer) => answer.length > 0),
  );
}

/** Typed answer text an option selection replaced, which belongs in the thread's draft; "" when none. */
export function displacedCustomAnswer(
  before: PendingUserInputDraftAnswer | undefined,
  after: PendingUserInputDraftAnswer,
): string {
  const text = before?.customAnswer?.trim() ?? "";
  return text.length > 0 && after.customAnswer !== before?.customAnswer ? text : "";
}

/** The composer text with unsent answers after it, each in its own paragraph. */
export function appendUnsentAnswers(draftText: string, answers: ReadonlyArray<string>): string {
  const text = draftText.trimEnd();
  return [...(text ? [text] : []), ...answers].join("\n\n");
}

/**
 * Question attachment drafts are keyed `<thread prefix><encoded [requestId, questionId]>`.
 * Returns the keys under `threadPrefix` whose request is outside `pendingRequestIds`.
 */
export function resolvedQuestionDraftKeys(
  keys: Iterable<string>,
  threadPrefix: string,
  pendingRequestIds: ReadonlyArray<string>,
): string[] {
  // encodeURIComponent is per character, so an encoded JSON prefix prefixes the encoded key.
  const pendingPrefixes = pendingRequestIds.map(
    (requestId) =>
      `${threadPrefix}${encodeURIComponent(`${JSON.stringify([requestId]).slice(0, -1)},`)}`,
  );
  const resolved: string[] = [];
  for (const key of keys) {
    if (key.startsWith(threadPrefix) && !pendingPrefixes.some((prefix) => key.startsWith(prefix)))
      resolved.push(key);
  }
  return resolved;
}

export interface ThreadRequestsResolved {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** Every request the thread still waits on; drafts for any other request are stale. */
  readonly pendingRequestIds: ReadonlyArray<RuntimeRequestId>;
  /** Requests that closed without an answer (stopped, expired or dismissed), so typed drafts were never sent. */
  readonly unansweredRequestIds: ReadonlyArray<RuntimeRequestId>;
}

const threadRequestsResolvedListeners = new Set<(event: ThreadRequestsResolved) => void>();

/**
 * Clients register draft pruners once at module level. Thread state announces
 * when its synchronized projection first lands and whenever a request leaves
 * pending, wherever the resolution came from (another device, interrupt, turn end).
 */
export function onThreadRequestsResolved(
  listener: (event: ThreadRequestsResolved) => void,
): () => void {
  threadRequestsResolvedListeners.add(listener);
  return () => threadRequestsResolvedListeners.delete(listener);
}

function notifyThreadRequestsResolved(event: ThreadRequestsResolved): void {
  for (const listener of threadRequestsResolvedListeners) {
    try {
      listener(event);
    } catch (error) {
      // A failing pruner must neither stop the others nor break thread sync.
      queueMicrotask(() => {
        throw error;
      });
    }
  }
}

/**
 * Tracks one thread's announced pending requests. Feed it the runtime requests
 * of each authoritative projection; it notifies on the first one and whenever an
 * announced request is no longer pending. New requests alone stay quiet.
 */
export function makeThreadRequestsResolvedAnnouncer(
  environmentId: EnvironmentId,
  threadId: ThreadId,
) {
  let announced: ReadonlySet<RuntimeRequestId> | null = null;
  let lastRuntimeRequests: ReadonlyArray<
    Pick<OrchestrationV2ThreadProjection["runtimeRequests"][number], "id" | "status" | "answers">
  > | null = null;
  return (
    runtimeRequests: ReadonlyArray<
      Pick<OrchestrationV2ThreadProjection["runtimeRequests"][number], "id" | "status" | "answers">
    >,
  ) => {
    if (announced !== null && runtimeRequests === lastRuntimeRequests) return;
    lastRuntimeRequests = runtimeRequests;
    const pendingRequestIds = runtimeRequests.flatMap((request) =>
      request.status === "pending" ? [request.id] : [],
    );
    const pending = new Set(pendingRequestIds);
    const resolvedSome = announced === null || [...announced].some((id) => !pending.has(id));
    announced = pending;
    if (!resolvedSome) return;
    const unansweredRequestIds = runtimeRequests.flatMap((request) =>
      request.status !== "pending" && request.answers === undefined ? [request.id] : [],
    );
    notifyThreadRequestsResolved({
      environmentId,
      threadId,
      pendingRequestIds,
      unansweredRequestIds,
    });
  };
}

export function derivePendingThreadRequests(
  projection: Pick<ThreadStructure, "runtimeRequests" | "turnItems">,
): PendingThreadRequests {
  const approvals: ThreadPendingApproval[] = [];
  const userInputs: ThreadPendingUserInput[] = [];

  for (const request of projection.runtimeRequests) {
    if (request.status !== "pending") continue;
    const responseCapability = request.responseCapability.type;
    if (request.kind === "user_input") {
      const item = projection.turnItems.findLast(
        (candidate) =>
          candidate.type === "user_input_request" && candidate.requestId === request.id,
      );
      if (item === undefined || item.type !== "user_input_request") continue;
      userInputs.push({
        requestId: request.id,
        createdAt: DateTime.formatIso(request.createdAt),
        questions: item.questions.map((question) => ({
          ...question,
          multiSelect: question.multiSelect ?? false,
        })),
        responseCapability,
        dismissible: item.responseMode === "message" || responseCapability === "message",
        ...(item.responseMode === "message" || responseCapability === "message"
          ? { responseMode: "message" as const }
          : {}),
      });
      continue;
    }

    if (request.kind === "auth_refresh" || request.kind === "dynamic_tool_call") continue;
    const item = projection.turnItems.findLast(
      (candidate) => candidate.type === "approval_request" && candidate.requestId === request.id,
    );
    approvals.push({
      requestId: request.id,
      requestKind: request.kind,
      createdAt: DateTime.formatIso(request.createdAt),
      ...(item?.type === "approval_request" && item.prompt ? { detail: item.prompt } : {}),
      ...(item?.type === "approval_request" && item.reason ? { reason: item.reason } : {}),
      ...(item?.type === "approval_request" && item.fullAccessOverride
        ? { fullAccessOverride: item.fullAccessOverride }
        : {}),
      ...(item?.type === "approval_request" && item.appName ? { appName: item.appName } : {}),
      ...(item?.type === "approval_request" && item.pushHooks ? { pushHooks: item.pushHooks } : {}),
      ...(item?.type === "approval_request" && item.options !== undefined
        ? { options: item.options }
        : {}),
      responseCapability: responseCapability === "live" ? "live" : "not_resumable",
      ...(request.responseCapability.type === "live" && request.responseCapability.supportsFeedback
        ? { supportsFeedback: true }
        : {}),
    });
  }

  return { approvals, userInputs };
}

export function createQuestionHistoryProjector<
  Row extends ThreadStructureVisibleTurnItem =
    OrchestrationV2ThreadProjection["visibleTurnItems"][number],
>() {
  type Rows = ReadonlyArray<Row>;
  type Requests = OrchestrationV2ThreadProjection["runtimeRequests"];
  let previousRows: Rows | undefined;
  let previousRequests: Requests | undefined;
  let previousResult: Rows | undefined;
  let byId = new Map<RuntimeRequestId, Requests[number]>();
  const cache = new WeakMap<Row, { request: Requests[number]; row: Row }>();
  const projectRow = (row: Row): Row => {
    const item = row.item;
    if (item.type !== "user_input_request" || item.questionAnswer) return row;
    const request = byId.get(item.requestId);
    if (request?.status !== "resolved" || request.answers === undefined) return row;
    const cached = cache.get(row);
    const next: Row =
      cached?.request === request
        ? cached.row
        : {
            ...row,
            item: {
              ...item,
              questionAnswer: {
                requestId: request.id,
                answers: request.answers,
                attachmentsByQuestionId: {},
                questionTextById: Object.fromEntries(
                  item.questions.map((question) => [question.id, question.question]),
                ),
              },
            },
          };
    cache.set(row, { request, row: next });
    return next;
  };
  const projectRows = (rows: Rows): Rows => {
    let result: Row[] | undefined;
    for (const [index, row] of rows.entries()) {
      const next = projectRow(row);
      if (next !== row) result ??= rows.slice(0, index);
      result?.push(next);
    }
    return result ?? rows;
  };
  return (projection: {
    readonly visibleTurnItems: Rows;
    readonly runtimeRequests: Requests;
  }): Rows => {
    const { visibleTurnItems: rows, runtimeRequests: requests } = projection;
    const sameRequests = requests === previousRequests;
    if (rows === previousRows && sameRequests && previousResult) return previousResult;
    if (!sameRequests) byId = new Map(requests.map((request) => [request.id, request]));
    // Re-project only the replaced row and pass the hint on, so streaming past an answered
    // question does not rescan the timeline downstream.
    const replacedIndex =
      sameRequests && previousRows !== undefined && previousResult !== undefined
        ? getProjectionArrayReplacementIndex(previousRows, rows)
        : undefined;
    if (replacedIndex !== undefined) {
      const row = rows[replacedIndex]!;
      const nextRow = projectRow(row);
      const result =
        nextRow === previousResult![replacedIndex]
          ? previousResult!
          : previousResult === previousRows && nextRow === row
            ? rows
            : replaceProjectionArrayItem(previousResult!, replacedIndex, nextRow);
      previousRows = rows;
      previousRequests = requests;
      previousResult = result;
      return result;
    }
    previousRows = rows;
    previousRequests = requests;
    previousResult = projectRows(rows);
    return previousResult;
  };
}

export type ChildPendingSource = "delegated" | "mounted";
export type ChildPendingKind = "approval" | "question" | "plan" | "action";

interface ChildPendingSummary {
  readonly key: string;
  readonly kind: ChildPendingKind;
  readonly thread: ScopedThreadRef;
  readonly title: string;
}

export type OpenChildPendingItem<Source extends ChildPendingSource = ChildPendingSource> =
  ChildPendingSummary & {
    readonly source: Source;
    readonly openOnly: true;
    readonly restrictsContent: boolean;
    readonly worktreePath: null;
  };

type InlineChildPendingItem = ChildPendingSummary & {
  readonly source: "delegated";
  readonly openOnly: false;
  readonly worktreePath: string | null;
};

export type MountedChildPendingItem = OpenChildPendingItem<"mounted">;

export type ChildPendingItem =
  | (InlineChildPendingItem & {
      readonly kind: "approval";
      readonly approval: ThreadPendingApproval;
    })
  | (InlineChildPendingItem & {
      readonly kind: "question";
      readonly question: ThreadPendingUserInput;
      readonly modelSelection: ModelSelection;
    })
  | OpenChildPendingItem<"delegated">
  | MountedChildPendingItem;

const refOf = (thread: EnvironmentThreadShell): ScopedThreadRef => ({
  environmentId: thread.environmentId,
  threadId: thread.id,
});

const isLiveVisibleThread = (thread: EnvironmentThreadShell) =>
  thread.archivedAt === null && thread.deletedAt === null;

function shellRequestKind(thread: EnvironmentThreadShell): ChildPendingKind | null {
  const pending = thread.source.pendingRuntimeRequest;
  if (pending === null || pending.kind === "auth_refresh") return null;
  if (pending.userOnly === true) return "action";
  if (pending.kind === "dynamic_tool_call") return null;
  return pending.kind === "user_input" ? "question" : "approval";
}

type RequestConnectionPhaseAtom = (
  environmentId: EnvironmentId,
) => Atom.Atom<EnvironmentConnectionPhase | undefined>;

export function createRequestThreadShellAtom(
  threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>,
  connectionPhaseAtom: RequestConnectionPhaseAtom,
) {
  const family = Atom.family((key: string) =>
    Atom.make((get) => {
      const ref = parseThreadKey(key);
      const shell = get(threadShellAtom(ref));
      if (shell === null) return null;
      const connectionPhase = get(connectionPhaseAtom(ref.environmentId));
      return connectionPhase === shell.connectionPhase ? shell : { ...shell, connectionPhase };
    }),
  );
  return (ref: ScopedThreadRef) => family(threadKey(ref));
}

export function childRequestReadOnly(
  child: EnvironmentThreadShell,
  owner: EnvironmentThreadShell,
  connectionPhase = child.connectionPhase,
): boolean {
  return (
    leaksCompanyData(child, owner) ||
    (connectionPhase !== undefined && connectionPhase !== "connected")
  );
}

export function readOnlyDelegatedPendingItems(
  child: EnvironmentThreadShell,
  owner: EnvironmentThreadShell,
): ReadonlyArray<OpenChildPendingItem<"delegated">> {
  return openChildPendingItems(child, "delegated", leaksCompanyData(child, owner));
}

function openChildPendingItems<Source extends ChildPendingSource>(
  child: EnvironmentThreadShell,
  source: Source,
  restrictsContent: boolean,
  kind = shellRequestKind(child),
): OpenChildPendingItem<Source>[] {
  const thread = refOf(child);
  const item = (kind: ChildPendingKind, slot: string): OpenChildPendingItem<Source> => ({
    key: `${threadKey(thread)}:${slot}`,
    kind,
    source,
    openOnly: true,
    thread,
    title: restrictsContent ? "" : child.title,
    restrictsContent,
    worktreePath: null,
  });
  const items: OpenChildPendingItem<Source>[] = [];
  if (kind !== null) {
    items.push(item(kind, child.source.pendingRuntimeRequest?.id ?? kind));
  } else if (backgroundWorkNeedsUserAction(child.pendingBackgroundTasks)) {
    items.push(item("action", "action"));
  } else if (source === "mounted" && child.pendingSubagentRequest != null) {
    items.push(
      item(child.pendingSubagentRequest === "approval" ? "approval" : "question", "descendant"),
    );
  }
  if (child.hasActionableProposedPlan) items.push(item("plan", "plan"));
  return items;
}

function sameChildPendingItem(left: ChildPendingItem, right: ChildPendingItem): boolean {
  if (left.kind !== right.kind || left.source !== right.source || left.title !== right.title) {
    return false;
  }
  if (left.openOnly || right.openOnly) {
    return left.openOnly && right.openOnly && left.restrictsContent === right.restrictsContent;
  }
  if (left.worktreePath !== right.worktreePath) return false;
  if (left.kind === "approval" && right.kind === "approval") {
    return left.approval === right.approval;
  }
  return (
    left.kind === "question" &&
    right.kind === "question" &&
    left.question === right.question &&
    left.modelSelection === right.modelSelection
  );
}

function stabilizeChildPendingItems<T extends ChildPendingItem>(
  previous: ReadonlyArray<T>,
  next: ReadonlyArray<T>,
): ReadonlyArray<T> {
  const byKey = new Map(next.map((item) => [item.key, item] as const));
  const reused = previous.flatMap((old) => {
    const candidate = byKey.get(old.key);
    byKey.delete(old.key);
    return candidate === undefined ? [] : [sameChildPendingItem(old, candidate) ? old : candidate];
  });
  reused.push(...byKey.values());
  return reused.length === previous.length &&
    reused.every((item, index) => item === previous[index])
    ? previous
    : reused;
}

export function deriveMountedPendingItems(input: {
  readonly ownerRef: ScopedThreadRef;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly visibleThreads: ReadonlyArray<EnvironmentThreadShell>;
}): ReadonlyArray<MountedChildPendingItem> {
  const ownerKey = threadKey(input.ownerRef);
  const owner = input.visibleThreads.find((thread) => threadKey(refOf(thread)) === ownerKey);
  if (owner === undefined || !isLiveVisibleThread(owner)) return [];
  return visibleMountedChildren(input.ownerRef, input.threads, input.visibleThreads).flatMap(
    (child) =>
      isLiveVisibleThread(child)
        ? openChildPendingItems(child, "mounted", leaksCompanyData(child, owner))
        : [],
  );
}

type ThreadShellListAtom = Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
type MountedChildPendingItemsAtom = (
  ref: ScopedThreadRef,
) => Atom.Atom<ReadonlyArray<MountedChildPendingItem>>;

interface VisiblePendingShells {
  readonly visibleThreadShellsAtom: ThreadShellListAtom;
  readonly hiddenThreadKeysAtom?: Atom.Atom<ReadonlySet<string>>;
}

function visiblePendingShells({
  visibleThreadShellsAtom,
  hiddenThreadKeysAtom,
}: VisiblePendingShells) {
  return Atom.make((get) => {
    const visible = get(visibleThreadShellsAtom);
    const hidden = hiddenThreadKeysAtom && get(hiddenThreadKeysAtom);
    return hidden?.size
      ? visible.filter((thread) => !hidden.has(threadKey(refOf(thread))))
      : visible;
  });
}

export function createMountedChildPendingItemsAtom(
  input: VisiblePendingShells & {
    readonly threadShellsAtom: ThreadShellListAtom;
    readonly listedThreadShellsAtom?: ThreadShellListAtom;
  },
): MountedChildPendingItemsAtom {
  const visibleShells = visiblePendingShells(input);
  const family = Atom.family((key: string) => {
    let previous: ReadonlyArray<MountedChildPendingItem> = [];
    return Atom.make((get) => {
      const visible = get(visibleShells);
      const listed = input.listedThreadShellsAtom && get(input.listedThreadShellsAtom);
      const listedKeys = listed && new Set(listed.map((thread) => threadKey(refOf(thread))));
      const next = deriveMountedPendingItems({
        ownerRef: parseThreadKey(key),
        threads: get(input.threadShellsAtom),
        visibleThreads: listedKeys
          ? visible.filter((thread) => listedKeys.has(threadKey(refOf(thread))))
          : visible,
      });
      previous = stabilizeChildPendingItems(previous, next);
      return previous;
    }).pipe(Atom.withLabel(`mounted-child-pending-items:${key}`));
  });
  return (ref) => family(threadKey(ref));
}

function uncoveredSummaries(
  native: ReadonlyArray<{
    readonly key: string;
    readonly kind: ChildPendingKind;
    readonly thread: ScopedThreadRef;
  }>,
  summaries: ReadonlyArray<OpenChildPendingItem>,
) {
  const keys = new Set(native.map(({ key }) => key));
  const coveredKinds = new Set(native.map(({ thread, kind }) => `${threadKey(thread)}:${kind}`));
  return summaries.filter(({ key, thread, kind }) => {
    const slot = `${threadKey(thread)}:${kind}`;
    if (keys.has(key) || coveredKinds.has(slot)) return false;
    keys.add(key);
    coveredKinds.add(slot);
    return true;
  });
}

function delegatedPendingItems(
  child: EnvironmentThreadShell,
  owner: EnvironmentThreadShell,
  readPending: () => PendingThreadRequests | null,
  canShowQuestion: (requestId: RuntimeRequestId, askedAt: DateTime.Utc) => boolean,
  connectionPhase: EnvironmentConnectionPhase | undefined,
): ReadonlyArray<ChildPendingItem> {
  const kind = shellRequestKind(child);
  const request = child.source.pendingRuntimeRequest;
  const summaryKind =
    kind === "question" && request !== null && !canShowQuestion(request.id, request.createdAt)
      ? null
      : kind;
  if (childRequestReadOnly(child, owner, connectionPhase) || kind === "action" || kind === null) {
    return openChildPendingItems(child, "delegated", leaksCompanyData(child, owner), summaryKind);
  }
  const pending = readPending();
  if (pending === null) return openChildPendingItems(child, "delegated", false, summaryKind);

  const thread = refOf(child);
  const childKey = threadKey(thread);
  const inline = {
    source: "delegated",
    openOnly: false,
    thread,
    title: child.title,
    worktreePath: child.worktreePath,
  } as const;
  const requests: ChildPendingItem[] = [
    ...pending.approvals.map((approval) => ({
      ...inline,
      kind: "approval" as const,
      key: `${childKey}:${approval.requestId}`,
      approval,
    })),
    ...pending.userInputs
      .filter((question) =>
        canShowQuestion(question.requestId, DateTime.makeUnsafe(question.createdAt)),
      )
      .map((question) => ({
        ...inline,
        kind: "question" as const,
        key: `${childKey}:${question.requestId}`,
        modelSelection: child.modelSelection,
        question,
      })),
  ];
  const other = openChildPendingItems(child, "delegated", false, null);
  return [...requests, ...other.filter((item) => item.kind === "plan" || requests.length === 0)];
}

export function readUntilPendingDeadline<T>(
  get: Atom.AtomContext,
  read: (now: number) => { readonly value: T; readonly deadline: number },
): T {
  // oxlint-disable-next-line effecttsgo/global-date -- atom read functions are synchronous
  let now = Date.now();
  for (;;) {
    const { value, deadline } = read(now);
    if (!Number.isFinite(deadline)) return value;
    const clock = deadlineStore(deadline);
    const stop = clock.subscribe(() => get.refreshSelf());
    if (!clock.getSnapshot()) {
      get.addFinalizer(stop);
      return value;
    }
    stop();
    now = deadline;
  }
}

export function createChildThreadPendingItemsAtom(
  input: VisiblePendingShells & {
    readonly childPendingThreadsAtom: (ref: ScopedThreadRef) => ThreadShellListAtom;
    readonly connectionPhaseAtom?: RequestConnectionPhaseAtom;
    readonly mountedChildPendingItemsAtom: MountedChildPendingItemsAtom;
    readonly pendingRequestsAtom: (ref: ScopedThreadRef) => Atom.Atom<PendingThreadRequests | null>;
  },
) {
  const visibleShells = visiblePendingShells(input);
  const family = Atom.family((key: string) => {
    let previous: ReadonlyArray<ChildPendingItem> = [];
    return Atom.make((get) => {
      const ownerRef = parseThreadKey(key);
      const candidates = get(input.childPendingThreadsAtom(ownerRef));
      const delegated = readUntilPendingDeadline(get, (now) => {
        const items: ChildPendingItem[] = [];
        let deadline = Number.POSITIVE_INFINITY;
        if (candidates.length === 0) return { value: items, deadline };
        const shownQuestions = new Set(
          previous.filter(({ kind }) => kind === "question").map(({ key }) => key),
        );
        const visibleByKey = new Map(
          get(visibleShells).map((thread) => [threadKey(refOf(thread)), thread]),
        );
        const owner = visibleByKey.get(key);
        if (owner !== undefined && isLiveVisibleThread(owner)) {
          for (const candidate of candidates) {
            // 候选选择器只追踪请求是否存在，权限和展示字段从当前可见摘要读取。
            const ref = refOf(candidate);
            const child = visibleByKey.get(threadKey(ref));
            if (child === undefined || !isLiveVisibleThread(child)) continue;
            const parentId = child.lineage.parentThreadId;
            const parentRef =
              child.delegatedFrom ??
              (parentId === null
                ? ownerRef
                : { environmentId: child.environmentId, threadId: parentId });
            const parent = visibleByKey.get(threadKey(parentRef));
            items.push(
              ...delegatedPendingItems(
                child,
                owner,
                () => get(input.pendingRequestsAtom(ref)),
                (requestId, createdAt) => {
                  if (
                    parent === undefined ||
                    child.lineage.sideChat === true ||
                    shownQuestions.has(`${threadKey(ref)}:${requestId}`)
                  )
                    return true;
                  const answerBy = childQuestionAnswerDeadline(parent.source, {
                    kind: "user_input",
                    id: requestId,
                    createdAt,
                  });
                  if (answerBy === null || answerBy <= now) return true;
                  deadline = Math.min(deadline, answerBy);
                  return false;
                },
                input.connectionPhaseAtom && get(input.connectionPhaseAtom(child.environmentId)),
              ),
            );
          }
        }
        return { value: items, deadline };
      });
      const mounted = get(input.mountedChildPendingItemsAtom(ownerRef));
      previous = stabilizeChildPendingItems(previous, [
        ...delegated,
        ...uncoveredSummaries(delegated, mounted),
      ]);
      return previous;
    }).pipe(Atom.withLabel(`child-thread-pending-items:${key}`));
  });
  const empty = Atom.make<ReadonlyArray<ChildPendingItem>>([]);
  return (ref: ScopedThreadRef | null) => (ref === null ? empty : family(threadKey(ref)));
}

export interface PickedPendingItem {
  readonly key: string;
  readonly folded: boolean;
}

export function selectShownPendingItem(
  items: ReadonlyArray<ChildPendingItem>,
  picked: PickedPendingItem | undefined,
  defaultFolded: boolean,
) {
  if (picked !== undefined) {
    const index = items.findIndex((item) => item.key === picked.key);
    if (index !== -1) return { index, item: items[index], folded: picked.folded };
  }
  return { index: 0, item: items[0], folded: defaultFolded };
}

export function childPendingTitle(item: ChildPendingItem, resolve: M): string {
  return item.openOnly && item.restrictsContent
    ? resolve(msg("Company data protection is on"))
    : item.title;
}

export interface CaptainOverlayRequestLike {
  readonly key: string;
  readonly kind: "approval" | "question" | "secret" | "link" | "action";
  readonly thread: { readonly environmentId: EnvironmentId; readonly id: ThreadId };
}

export type CaptainRequestEntry<Request extends CaptainOverlayRequestLike> =
  | { readonly entryKind: "captain"; readonly key: string; readonly request: Request }
  | { readonly entryKind: "open"; readonly key: string; readonly item: OpenChildPendingItem };

export function mergeCaptainPendingEntries<Request extends CaptainOverlayRequestLike>(
  captainRequests: ReadonlyArray<Request>,
  openItems: ReadonlyArray<OpenChildPendingItem>,
): ReadonlyArray<CaptainRequestEntry<Request>> {
  const covered = captainRequests.map((request) => ({
    key: request.key,
    kind: request.kind === "secret" || request.kind === "link" ? ("action" as const) : request.kind,
    thread: { environmentId: request.thread.environmentId, threadId: request.thread.id },
  }));
  return [
    ...captainRequests.map((request) => ({
      entryKind: "captain" as const,
      key: request.key,
      request,
    })),
    ...uncoveredSummaries(covered, openItems).map((item) => ({
      entryKind: "open" as const,
      key: item.key,
      item,
    })),
  ];
}

export interface CaptainMountedSelection {
  readonly key: string;
  readonly folded: boolean;
  readonly baseCaptainKey: string | undefined;
  readonly baseCaptainFolded: boolean;
}

export function resolveCaptainOverlaySelection<Request extends CaptainOverlayRequestLike>(
  entries: ReadonlyArray<CaptainRequestEntry<Request>>,
  captainShown: {
    readonly request: Request | undefined;
    readonly key?: string | undefined;
    readonly threadKey?: string | undefined;
    readonly folded: boolean;
  },
  mountedSelection: CaptainMountedSelection | null,
): {
  readonly index: number;
  readonly entry: CaptainRequestEntry<Request> | undefined;
  readonly folded: boolean;
} {
  if (entries.length === 0) {
    return { index: 0, entry: undefined, folded: false };
  }
  const captainKey = captainShown.key ?? captainShown.request?.key;
  const honorMounted =
    mountedSelection !== null &&
    captainKey === mountedSelection.baseCaptainKey &&
    captainShown.folded === mountedSelection.baseCaptainFolded;
  if (honorMounted) {
    const index = entries.findIndex((entry) => entry.key === mountedSelection.key);
    if (index !== -1) {
      return { index, entry: entries[index], folded: mountedSelection.folded };
    }
  }
  const index = entries.findIndex((entry) => entry.key === captainKey);
  if (index !== -1) return { index, entry: entries[index], folded: captainShown.folded };
  if (captainShown.threadKey !== undefined) {
    const fallback = entries.findIndex(
      (entry) =>
        entry.entryKind === "open" &&
        entry.item.source === "delegated" &&
        threadKey(entry.item.thread) === captainShown.threadKey,
    );
    if (fallback !== -1)
      return { index: fallback, entry: entries[fallback], folded: captainShown.folded };
  }
  return { index: 0, entry: entries[0], folded: false };
}

export function hasOwnBlockingPending(
  pending: PendingThreadRequests | null,
  ownerShell: Pick<EnvironmentThreadShell, "hasPendingApprovals" | "hasPendingUserInput"> | null,
): boolean {
  if (pending !== null) {
    if (pending.approvals.length > 0) return true;
    return pending.userInputs.some((question) => question.responseMode !== "message");
  }
  return ownerShell !== null && (ownerShell.hasPendingApprovals || ownerShell.hasPendingUserInput);
}

export function childPendingSourceLabel(source: ChildPendingSource, resolve: M): string {
  return source === "mounted"
    ? resolve(msg("Directly attached"))
    : resolve(msg("Delegated agents"));
}

export function childPendingKindLabel(kind: ChildPendingKind, resolve: M): string {
  switch (kind) {
    case "approval":
      return resolve(msg("Waiting for approval"));
    case "question":
      return resolve(msg("Waiting for your input"));
    case "plan":
      return resolve(msg("Plan ready for review"));
    case "action":
      return resolve(
        msg("It waits for something you do outside T3 Code. Open the thread for details."),
      );
  }
}
