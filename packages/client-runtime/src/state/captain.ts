import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  awaitsCaptainReply,
  isListedThreadLineage,
  isProviderNativeSubagentThread,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadShell,
  type ThreadCaptain,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import { resolveT3McpToolDefinition } from "@t3tools/shared/t3McpToolPresentation";
import { CAPTAIN_ROLE_ITEM_PREFIX, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg, part, plural, type M } from "gt-i18n";

import { COMPANY_MARKER_TAG } from "@t3tools/contracts/threadTags";
import type { LinkRequestItem } from "../linkRequest.ts";
import type { SecretRequestItem } from "../secretRequest.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import {
  type EnvironmentThreadShell,
  type EnvironmentThreadStructure,
  presentThreadShell,
  resolveThreadWorkingStartedAt,
} from "./models.ts";
import {
  childRequestReadOnly,
  readOnlyDelegatedPendingItems,
  readUntilPendingDeadline,
  type OpenChildPendingItem,
  type PendingThreadRequests,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "./threadRequests.ts";
import { resolveSubagentMetadata } from "./subagentDisplay.ts";
import { childQuestionAnswerDeadline } from "./childThreads.cn.ts";
import { leaksCompanyData } from "./researchThreads.cn.ts";
import type { ThreadListStatus } from "./threadStatus.ts";
import type { ThreadSubagentOverviewRow } from "./threadSubagents.ts";

/**
 * What a thread's menus offer: true to end the role, false to take it, undefined for neither. A
 * captain can always go back, also after Labs turns the feature off.
 */
export const captainMenuState = (
  thread: Pick<EnvironmentThreadShell, "captain" | "lineage" | "delegatedFrom">,
  captainsEnabled: boolean,
): boolean | undefined =>
  thread.captain
    ? true
    : captainsEnabled && isListedThreadLineage(thread.lineage) && thread.delegatedFrom == null
      ? false
      : undefined;

export type ListedCaptain = Pick<EnvironmentThreadShell, "environmentId" | "id" | "title">;

type MovableThread = Pick<
  EnvironmentThreadShell,
  | "id"
  | "environmentId"
  | "captain"
  | "lineage"
  | "delegatedFrom"
  | "workflowRun"
  | "handoff"
  | "archivedAt"
>;

/**
 * The captains that can take over all of these threads. The server checks the same rules. Captains
 * among the threads stay where they are: the open thread joins a selection, and it can be one.
 */
export function captainsFor(
  threads: ReadonlyArray<MovableThread>,
  captains: ReadonlyArray<ListedCaptain>,
): ReadonlyArray<ListedCaptain> {
  const moving = threads.filter((thread) => thread.captain == null);
  const [first] = moving;
  const movable = moving.every(
    (thread) =>
      thread.environmentId === first?.environmentId &&
      isListedThreadLineage(thread.lineage) &&
      thread.delegatedFrom == null &&
      thread.workflowRun == null &&
      thread.handoff == null &&
      thread.archivedAt === null,
  );
  return first !== undefined && movable
    ? captains.filter((captain) => captain.environmentId === first.environmentId)
    : [];
}

/**
 * The menu entry that moves threads to a captain, null with none to move to. With one captain the
 * entry names it and is the move.
 */
export function captainMoveMenu(captains: ReadonlyArray<ListedCaptain>, resolve: M) {
  const choices = captains.map(({ id, title }) => ({ id: `captain:${id}` as const, title }));
  const [first] = choices;
  if (first === undefined) return null;
  const single = choices.length === 1;
  return {
    id: single ? first.id : ("captains" as const),
    title: single
      ? resolve(msg`Move to ${{ captain: captains[0]!.title }}`)
      : resolve(msg("Move to captain")),
    choices: single ? [] : choices,
  };
}

/** The captain a menu entry of `captainMoveMenu` names. It can be gone since the menu opened. */
export const captainOfMenu = (action: string, captains: ReadonlyArray<ListedCaptain>) =>
  captains.find(({ id }) => action === `captain:${id}`);

/** Whether this captain can give the thread back: one it runs itself, not one of a thread it runs. */
export const canRemoveFromCaptain = (
  thread: Pick<OrchestrationV2ThreadShell, "lineage" | "creationSource">,
  captainThreadId: ThreadId,
): boolean =>
  thread.lineage.relationshipToParent === "subagent" &&
  thread.lineage.parentThreadId === captainThreadId &&
  thread.lineage.workflowStep !== true &&
  !isProviderNativeSubagentThread(thread);

type Row = OrchestrationV2ProjectedTurnItem;

/** Cards only the user can answer, failures, and the user's own Stop: T3 shows these, not the captain. */
const SHOWN_TYPES: ReadonlySet<Row["item"]["type"]> = new Set([
  "error",
  "feedback_request",
  "handoff_request",
  "link_request",
  "run_interrupt_request",
  "secret_request",
]);

function isShownByCaptain({ item }: Row, promotedAtMs: number): boolean {
  if (DateTime.toEpochMillis(item.startedAt ?? item.updatedAt) < promotedAtMs) return true;
  switch (item.type) {
    case "user_message":
      return item.createdBy === "user";
    case "dynamic_tool":
      return item.status === "completed" && sentMessageFromToolItem(item) !== undefined;
    case "system_notice":
      // A move that was undone before the captain heard of it leaves a cancelled marker.
      return item.id.startsWith(CAPTAIN_ROLE_ITEM_PREFIX) && item.status !== "cancelled";
    // A lost session is handed to the same model again, which changes nothing for the user.
    case "handoff":
      return (
        item.fromProviderInstanceIds.some((id) => id !== item.toProviderInstanceId) ||
        item.fromModelSelections?.some(({ model }) => model !== item.toModel) === true
      );
    default:
      return SHOWN_TYPES.has(item.type);
  }
}

// Feeds reuse their last build while they get the same array, so the same rows give the same one.
const selected = new WeakMap<
  ReadonlyArray<Row>,
  { readonly promotedAt: string; readonly shown: ReadonlyArray<Row> }
>();

/**
 * The conversation a captain's user sees: everything from before the promotion, then only what the
 * user wrote and what the captain sent with `message_user`.
 */
export function selectCaptainConversation(
  rows: ReadonlyArray<Row>,
  captain: ThreadCaptain | null | undefined,
): ReadonlyArray<Row> {
  if (captain == null) return rows;
  const previous = selected.get(rows);
  if (previous?.promotedAt === captain.promotedAt) return previous.shown;
  const promotedAtMs = Date.parse(captain.promotedAt);
  const shown = rows.filter((row) => isShownByCaptain(row, promotedAtMs));
  selected.set(rows, { promotedAt: captain.promotedAt, shown });
  return shown;
}

/**
 * Whether the user's last message still has no answer below it. One from before the promotion
 * was not the captain's to answer, so the marker of a role change ends the search too. Schedules
 * and commands such as /compact want no answer.
 */
function awaitsReply(shown: ReadonlyArray<Row>): boolean {
  const last = shown.findLast(
    ({ item }) =>
      (item.type === "user_message" && awaitsCaptainReply(item)) ||
      item.type === "dynamic_tool" ||
      (item.type === "system_notice" && item.captainThread === undefined),
  );
  return last?.item.type === "user_message";
}

/** What the captain is doing to its threads: its last step since anyone spoke. Null for other work. */
function captainActivity(rows: ReadonlyArray<Row>, resolve: M): string | null {
  // Markers of what happened to its threads belong to no turn and can land in the middle of one.
  const runId = rows.findLast(({ item }) => item.type !== "system_notice")?.item.runId;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const { item } = rows[index]!;
    if (item.type === "system_notice") continue;
    if (item.runId !== runId) return null;
    switch (item.type) {
      case "user_message":
      case "notification":
        return null;
      case "command_execution":
      case "file_change":
      case "file_search":
      case "web_search":
        return null;
      case "dynamic_tool":
        if (sentMessageFromToolItem(item) !== undefined) return null;
        switch (resolveT3McpToolDefinition(item.toolName, item.input)?.summaryAction) {
          case "delegate":
            return resolve(msg("Starting a thread"));
          case "thread-send":
            return resolve(msg("Messaging a thread"));
          case "task-status":
          case "thread-read":
          case "thread-wait":
            return resolve(msg("Checking on a thread"));
          case "task-cancel":
          case "thread-interrupt":
            return resolve(msg("Stopping a thread"));
          default:
            return null;
        }
    }
  }
  return null;
}

export type CaptainStatus =
  /** In a turn. No label while it only writes its reply. */
  | { readonly kind: "working"; readonly label: string | null }
  /** Its turn is over, but threads it started are at work or need the user. */
  | { readonly kind: "threads"; readonly label: string; readonly needsYou: boolean }
  /** Its turn ended without an answer to the user. */
  | { readonly kind: "unanswered" };

/**
 * What stands below a captain's conversation. Its work is hidden, so this is all that says it is
 * still busy, from the user's message until the last thread is done.
 */
export function captainStatus(
  input: {
    readonly rows: ReadonlyArray<Row>;
    readonly shown: ReadonlyArray<Row>;
    /** The user's message is on its way and not in `rows` yet. */
    readonly sending: boolean;
    readonly working: boolean;
    readonly counts: CaptainCounts;
  },
  resolve: M,
): CaptainStatus | null {
  const awaiting = input.sending || awaitsReply(input.shown);
  if (input.working) {
    const activity = input.sending ? null : captainActivity(input.rows, resolve);
    return { kind: "working", label: activity ?? (awaiting ? null : resolve(msg("Working"))) };
  }
  if (awaiting) return { kind: "unanswered" };
  const label = captainCountsText(input.counts, resolve);
  return label === null
    ? null
    : { kind: "threads", label, needsYou: input.counts.asks || input.counts.needsYou > 0 };
}

/** The status in words, for clients that show a line of text and for screen readers. */
export function captainStatusText(status: CaptainStatus, resolve: M): string {
  if (status.kind === "unanswered") {
    return resolve(msg("The captain stopped without answering."));
  }
  return status.label ?? resolve(msg("Writing a reply"));
}

type RequestOf<Kind extends string, Detail> = {
  readonly kind: Kind;
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
} & Detail;

/** Something only the user can settle, asked by a thread the captain runs. */
export type CaptainRequest =
  | RequestOf<"approval", { readonly approval: ThreadPendingApproval }>
  | RequestOf<"question", { readonly question: ThreadPendingUserInput }>
  | RequestOf<"secret", { readonly item: SecretRequestItem }>
  | RequestOf<"link", { readonly item: LinkRequestItem }>
  /** The thread waits for the user to do something elsewhere, such as finish a sign-in. */
  | RequestOf<"action", { readonly text: string | null }>;

/** A question the captain asked without waiting has its card among its threads' requests. */
const isOwnQuestion = (question: ThreadPendingUserInput) => question.responseMode === "message";

/** The questions of a captain that take its composer's place: those its turn waits for. */
export const composerQuestions = <Question extends ThreadPendingUserInput>(
  questions: ReadonlyArray<Question>,
): Question[] => questions.filter((question) => !isOwnQuestion(question));

/** Whether the captain itself, not one of its threads, asks this. */
export const isCaptainsOwn = (request: CaptainRequest, captain: ScopedThreadRef) =>
  request.thread.id === captain.threadId && request.thread.environmentId === captain.environmentId;

const isSameThread = (left: EnvironmentThreadShell, right: EnvironmentThreadShell) =>
  left.id === right.id && left.environmentId === right.environmentId;

const sameItems = <T>(left: ReadonlyArray<T>, right: ReadonlyArray<T>) =>
  left.length === right.length && left.every((item, index) => item === right[index]);

const protectedSummaries = new WeakMap<EnvironmentThreadShell, EnvironmentThreadShell>();

function protectedRequestSummary(thread: EnvironmentThreadShell): EnvironmentThreadShell {
  const cached = protectedSummaries.get(thread);
  if (cached !== undefined) return cached;
  const { source } = thread;
  const summary = presentThreadShell(thread.environmentId, {
    id: thread.id,
    projectId: thread.projectId,
    title: "",
    providerInstanceId: source.providerInstanceId,
    modelSelection: { instanceId: source.modelSelection.instanceId, model: "" },
    runtimeMode: source.runtimeMode,
    interactionMode: source.interactionMode,
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: source.lineage,
    forkedFrom: null,
    ...(source.delegatedFrom && { delegatedFrom: { ...source.delegatedFrom, title: "" } }),
    createdBy: source.createdBy,
    creationSource: source.creationSource,
    latestRunId: null,
    activeRunId: null,
    activityRunStatus: source.activityRunStatus ?? null,
    status: source.status,
    pendingRuntimeRequest: source.pendingRuntimeRequest,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks:
      source.pendingBackgroundTasks?.flatMap((task) =>
        task.needsUserAction
          ? [{ taskId: task.taskId, kind: task.kind, needsUserAction: true }]
          : [],
      ) ?? [],
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    tags: [COMPANY_MARKER_TAG],
  });
  protectedSummaries.set(thread, summary);
  return summary;
}

/**
 * What a captain's threads need from the user, for its chat, its list and its sidebar card alike.
 * The captain gets the first go at a thread's question. A thread that reached the user stays with
 * them until it needs nothing, so a card never leaves while they answer it.
 */
export function createCaptainRequestAtoms(input: {
  readonly captainThreadInputsAtom: (
    ref: ScopedThreadRef,
  ) => Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  readonly pendingRequestsAtom: (ref: ScopedThreadRef) => Atom.Atom<PendingThreadRequests | null>;
  readonly quietThreadAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadStructure | null>;
  readonly assistantMessageTextAtom: (
    ref: ScopedThreadRef,
    itemId: string,
  ) => Atom.Atom<string | null>;
}) {
  const threadsFamily = Atom.family((key: string) => {
    let previous: ReadonlyArray<EnvironmentThreadShell> = [];
    return Atom.make((get) => {
      const candidates = get(input.captainThreadInputsAtom(parseThreadKey(key)));
      const asking = readUntilPendingDeadline(get, (now) => {
        let nextDeadline = Number.POSITIVE_INFINITY;
        const value = candidates.flatMap((candidate) => {
          const child = get(
            input.threadShellAtom({
              environmentId: candidate.environmentId,
              threadId: candidate.id,
            }),
          );
          if (child === null || child.archivedAt !== null || child.deletedAt !== null) return [];
          const { environmentId, delegatedFrom } = child;
          const request = child.source.pendingRuntimeRequest;
          if (request?.kind !== "user_input" || request.userOnly === true) return [child];
          // Its summary names one request. A newer one must not hide what the user already sees.
          if (previous.some((old) => isSameThread(old, child))) return [child];
          const threadId = child.lineage.parentThreadId;
          const parentRef =
            delegatedFrom ?? (threadId === null ? null : { environmentId, threadId });
          const parent = parentRef === null ? null : get(input.threadShellAtom(parentRef));
          const deadline =
            parent === null ? null : childQuestionAnswerDeadline(parent.source, request);
          if (deadline === null || deadline <= now) return [child];
          nextDeadline = Math.min(nextDeadline, deadline);
          return [];
        });
        return { value, deadline: nextDeadline };
      });
      // One that joins goes last, so the card the user looks at stays in front.
      const known = previous.flatMap(
        (old) => asking.find((thread) => isSameThread(thread, old)) ?? [],
      );
      const next = [...known, ...asking.filter((thread) => !known.includes(thread))];
      if (sameItems(previous, next)) return previous;
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`captain-request-threads:${key}`));
  });

  const summaryThreadsFamily = Atom.family((key: string) =>
    Atom.make((get) => {
      const owner = get(input.threadShellAtom(parseThreadKey(key)));
      return owner === null
        ? []
        : get(threadsFamily(key)).map((child) =>
            leaksCompanyData(child, owner) ? protectedRequestSummary(child) : child,
          );
    }).pipe(
      Atom.withEquality(sameItems<EnvironmentThreadShell>),
      Atom.withLabel(`captain-request-thread-summaries:${key}`),
    ),
  );
  const requestEntriesFamily = Atom.family((key: string) => {
    let previous: ReadonlyArray<CaptainRequest> = [];
    return Atom.make((get) => {
      const captainRef = parseThreadKey(key);
      const captain = get(input.threadShellAtom(captainRef));
      if (captain === null) {
        previous = [];
        return { requests: previous, summaries: [], ownUnavailable: false };
      }
      const captainCanRespond = !childRequestReadOnly(captain, captain);
      const captainRequests = captainCanRespond ? get(input.pendingRequestsAtom(captainRef)) : null;
      const own = !captainCanRespond
        ? []
        : captainRequests === null
          ? previous.filter((request) => isCaptainsOwn(request, captainRef))
          : captainRequests.userInputs.filter(isOwnQuestion).map((question) => ({
              kind: "question" as const,
              key: `${key}:${question.requestId}`,
              thread: captain,
              question,
            }));
      const summaries: OpenChildPendingItem<"delegated">[] = [];
      // Publish editable requests and their read-only fallbacks together.
      const asked = get(threadsFamily(key)).flatMap((thread): ReadonlyArray<CaptainRequest> => {
        const readOnly = childRequestReadOnly(thread, captain);
        const ref = { environmentId: thread.environmentId, threadId: thread.id };
        const of = (id: string) => ({ key: `${threadKey(ref)}:${id}`, thread });
        const pending = readOnly ? null : get(input.pendingRequestsAtom(ref));
        if (pending === null) summaries.push(...readOnlyDelegatedPendingItems(thread, captain));
        if (readOnly) return [];

        const userOnly = thread.source.pendingRuntimeRequest?.userOnly === true;
        const structure = userOnly ? get(input.quietThreadAtom(ref))?.projection : undefined;
        const requests: ReadonlyArray<CaptainRequest> = [
          ...(pending?.approvals ?? []).map((approval) => ({
            kind: "approval" as const,
            ...of(approval.requestId),
            approval,
          })),
          ...(pending?.userInputs ?? []).map((question) => ({
            kind: "question" as const,
            ...of(question.requestId),
            question,
          })),
          ...(!userOnly
            ? []
            : (structure?.turnItems ?? []).flatMap((item): ReadonlyArray<CaptainRequest> =>
                item.status !== "waiting"
                  ? []
                  : item.type === "secret_request"
                    ? [{ kind: "secret", ...of(item.id), item }]
                    : item.type === "link_request"
                      ? [{ kind: "link", ...of(item.id), item }]
                      : [],
              )),
        ];
        // A detail that reloads must not take the card away.
        if (pending === null && requests.length === 0) {
          return previous.filter(
            (request) =>
              isSameThread(request.thread, thread) &&
              (request.thread.source.pendingRuntimeRequest?.userOnly === true) === userOnly,
          );
        }
        const wait = thread.source.pendingBackgroundTasks?.find((task) => task.needsUserAction);
        if (requests.length > 0 || wait === undefined) return requests;
        // The agent's last words say what it waits for; its shell leaves them out.
        const projection = structure ?? get(input.quietThreadAtom(ref))?.projection;
        const said = projection?.turnItems.findLast((item) => item.type === "assistant_message");
        const text = said === undefined ? null : get(input.assistantMessageTextAtom(ref, said.id));
        return [
          {
            kind: "action",
            ...of("action"),
            text: text?.trim() || (wait.description ?? null),
          },
        ];
      });
      // A request keeps its place, so one that loads or arrives later cannot replace the card
      // somebody is answering.
      const byKey = new Map([...own, ...asked].map((request) => [request.key, request] as const));
      const reused = previous.flatMap((old) => {
        const request = byKey.get(old.key);
        byKey.delete(old.key);
        return request === undefined ? [] : [sameRequest(old, request) ? old : request];
      });
      reused.push(...byKey.values());
      if (!sameItems(previous, reused)) previous = reused;
      return { requests: previous, summaries, ownUnavailable: captainRequests === null };
    }).pipe(Atom.withLabel(`captain-request-entries:${key}`));
  });
  const requestsFamily = Atom.family((key: string) =>
    requestEntriesFamily(key).pipe(
      Atom.map(({ requests }) => requests),
      Atom.withLabel(`captain-requests:${key}`),
    ),
  );
  const readOnlyFamily = Atom.family((key: string) =>
    requestEntriesFamily(key).pipe(
      Atom.map(({ summaries }) => summaries),
      Atom.withLabel(`captain-read-only-requests:${key}`),
    ),
  );

  const shownFamily = Atom.family((key: string) => {
    let applied: PickedCaptainRequest | undefined;
    let selection: Omit<ShownCaptainRequest, "request"> = {
      index: 0,
      key: undefined,
      threadKey: undefined,
      folded: false,
    };
    return Atom.make((get): ShownCaptainRequest => {
      const { requests, summaries, ownUnavailable } = get(requestEntriesFamily(key));
      const picked = get(pickedCaptainRequestsAtom)[key];
      if (picked !== undefined && picked !== applied) {
        const index = requests.findIndex(
          (request) => request.key === picked.key || requestThreadKey(request) === picked.key,
        );
        const request = requests[index];
        if (request !== undefined) {
          selection = {
            index,
            key: request.key,
            threadKey: requestThreadKey(request),
            folded: picked.folded,
          };
          applied = picked;
        } else {
          const summary = summaries.find(
            (item) =>
              item.key === picked.key ||
              threadKey(item.thread) === picked.key ||
              (picked.key === selection.key && threadKey(item.thread) === selection.threadKey),
          );
          if (summary !== undefined) {
            selection = {
              index: selection.index,
              key: picked.key === selection.key ? selection.key : summary.key,
              threadKey: threadKey(summary.thread),
              folded: picked.folded,
            };
            applied = picked;
          } else if (
            !get(threadsFamily(key)).some(
              ({ environmentId, id }) => threadKey({ environmentId, threadId: id }) === picked.key,
            )
          ) {
            applied = picked;
          }
        }
      }

      const selected = requests.findIndex((request) => request.key === selection.key);
      if (selected !== -1) {
        selection = { ...selection, index: selected };
        return { ...selection, request: requests[selected] };
      }
      if (
        (selection.threadKey === key && ownUnavailable) ||
        summaries.some((item) => threadKey(item.thread) === selection.threadKey)
      ) {
        return { ...selection, request: undefined };
      }

      const index = Math.max(0, Math.min(selection.index, requests.length - 1));
      const request = requests[index];
      selection = {
        index,
        key: request?.key,
        threadKey: request === undefined ? undefined : requestThreadKey(request),
        folded: false,
      };
      return { ...selection, request };
    }).pipe(Atom.withLabel(`captain-shown-request:${key}`));
  });

  return {
    /** The request the card shows. It stays until it is settled or the user picks another. */
    shownCaptainRequestAtom: (ref: ScopedThreadRef) => shownFamily(threadKey(ref)),
    /** The threads that need the user now. Reads only their summaries. */
    captainRequestThreadsAtom: (ref: ScopedThreadRef) => summaryThreadsFamily(threadKey(ref)),
    readOnlyCaptainPendingItemsAtom: (ref: ScopedThreadRef) => readOnlyFamily(threadKey(ref)),
    /** Everything those threads ask, in full. */
    captainRequestsAtom: (ref: ScopedThreadRef) => requestsFamily(threadKey(ref)),
  };
}

interface PickedCaptainRequest {
  readonly key: string;
  readonly folded: boolean;
}

interface ShownCaptainRequest {
  readonly index: number;
  readonly request: CaptainRequest | undefined;
  readonly key: string | undefined;
  readonly threadKey: string | undefined;
  readonly folded: boolean;
}

const requestThreadKey = ({ thread }: CaptainRequest) =>
  threadKey({ environmentId: thread.environmentId, threadId: thread.id });

/** What the user last did with each captain's card: its first request shows until they pick one. */
const pickedCaptainRequestsAtom = Atom.make<Readonly<Record<string, PickedCaptainRequest>>>(
  {},
).pipe(Atom.keepAlive, Atom.withLabel("captain-picked-requests"));

export const pickCaptainRequest = (
  registry: Pick<AtomRegistry.AtomRegistry, "update">,
  captain: ScopedThreadRef,
  /** The key of a request, or of a thread for the first thing it asks. */
  key: string,
  folded = false,
) =>
  registry.update(pickedCaptainRequestsAtom, (picked) => ({
    ...picked,
    [threadKey(captain)]: { key, folded },
  }));

/** A secret or link request as the timeline item its card is drawn from. */
export const captainRequestRow = (
  request: Extract<CaptainRequest, { readonly kind: "secret" | "link" }>,
): Row => ({
  position: 0,
  visibility: "local",
  sourceThreadId: request.thread.id,
  sourceItemId: request.item.id,
  item: request.item,
});

/** The captain that runs a thread, directly or through one of its threads. Null for other threads. */
export function createRunningCaptainAtom(input: {
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
}) {
  const family = Atom.family((key: string) =>
    Atom.make((get) => {
      const seen = new Set<string>();
      let ref = parseThreadKey(key);
      while (!seen.has(threadKey(ref))) {
        seen.add(threadKey(ref));
        const thread = get(input.threadShellAtom(ref));
        if (thread === null) return null;
        const { lineage, delegatedFrom, environmentId } = thread;
        const threadId = lineage.parentThreadId;
        const parent =
          delegatedFrom ??
          (lineage.relationshipToParent === "subagent" && threadId !== null
            ? { environmentId, threadId }
            : null);
        if (parent === null) return null;
        // The top of the tree still answers when a thread between it and this one is gone.
        for (const up of [parent, { environmentId, threadId: lineage.rootThreadId }]) {
          const shell = get(input.threadShellAtom(up));
          if (shell?.captain) return shell;
        }
        ref = parent;
      }
      return null;
    }).pipe(Atom.withLabel(`running-captain:${key}`)),
  );
  return (ref: ScopedThreadRef) => family(threadKey(ref));
}

/** The request a thread's row stands for: the first one it has. */
export function captainRequestsByThread(
  requests: ReadonlyArray<CaptainRequest>,
): ReadonlyMap<string, CaptainRequest> {
  const byThread = new Map<string, CaptainRequest>();
  for (const request of requests) {
    const key = requestThreadKey(request);
    if (!byThread.has(key)) byThread.set(key, request);
  }
  return byThread;
}

/** The key of the thread a row stands for, which may run in a linked environment. */
export function captainRowThreadKey(
  row: Pick<ThreadSubagentOverviewRow, "childThreadId" | "subagent" | "rawSubagent">,
  environmentId: EnvironmentId,
): string | null {
  if (row.childThreadId !== null) {
    return threadKey({ environmentId, threadId: row.childThreadId });
  }
  const remote = (row.rawSubagent ?? row.subagent)?.remoteChild;
  return remote === undefined
    ? null
    : threadKey({ environmentId: remote.environmentId, threadId: remote.threadId });
}

/** What a request asks, for the one line its thread has in the captain's list. */
export function captainRequestText(request: CaptainRequest, resolve: M): string {
  switch (request.kind) {
    case "approval":
      return request.approval.detail || request.approval.reason || request.approval.requestKind;
    case "question":
      return request.question.questions[0]?.question ?? "";
    case "action":
      return (
        request.text ??
        resolve(msg("It waits for something you do outside T3 Code. Open the thread for details."))
      );
    case "secret":
      return request.item.label;
    case "link":
      return request.item.reason;
  }
}

function sameRequest(left: CaptainRequest, right: CaptainRequest): boolean {
  if (
    left.key !== right.key ||
    left.thread.title !== right.thread.title ||
    // An answer names the provider only when it differs from the thread's.
    left.thread.modelSelection.instanceId !== right.thread.modelSelection.instanceId
  ) {
    return false;
  }
  switch (left.kind) {
    case "approval":
      return right.kind === "approval" && left.approval === right.approval;
    case "question":
      return right.kind === "question" && left.question === right.question;
    case "action":
      return right.kind === "action" && left.text === right.text;
    default:
      return right.kind === left.kind && left.item === right.item;
  }
}

export interface CaptainCounts {
  /** The captain itself asks something. */
  readonly asks: boolean;
  /** Threads that need the user. */
  readonly needsYou: number;
  readonly working: number;
}

/** A thread that waits for the user is still running, so it is taken out of the working ones. */
export function captainCounts(
  captain: Pick<EnvironmentThreadShell, "id" | "runningSubagentCount" | "hasPendingUserInput">,
  needsYou: ReadonlyArray<EnvironmentThreadShell>,
): CaptainCounts {
  const held = needsYou.filter(
    (thread) =>
      (thread.lineage.parentThreadId === captain.id ||
        thread.delegatedFrom?.threadId === captain.id) &&
      thread.source.activityRunStatus != null,
  ).length;
  return {
    asks: captain.hasPendingUserInput,
    needsYou: needsYou.length,
    working: Math.max(0, (captain.runningSubagentCount ?? 0) - held),
  };
}

/** The same words in the sidebar and the chat: "Needs your answer · 1 thread needs you · 2 working". */
export function captainCountsText(counts: CaptainCounts, resolve: M): string | null {
  const needs: string[] = [];
  if (counts.asks) needs.push(resolve(msg("Needs your answer")));
  if (counts.needsYou > 0) {
    needs.push(
      resolve(
        msg`${plural(
          { count: counts.needsYou },
          {
            one: part`${{ count: counts.needsYou }} thread needs you`,
            other: part`${{ count: counts.needsYou }} threads need you`,
          },
        )}`,
      ),
    );
  }
  if (counts.working === 0) return needs.length === 0 ? null : needs.join(" · ");
  if (counts.needsYou > 0) {
    needs.push(
      resolve(
        msg({ context: "a number of threads" })`${{ count: String(counts.working) }} working`,
      ),
    );
  } else {
    needs.push(
      resolve(
        msg`${plural(
          { count: counts.working },
          {
            one: part`${{ count: counts.working }} thread working`,
            other: part`${{ count: counts.working }} threads working`,
          },
        )}`,
      ),
    );
  }
  return needs.join(" · ");
}

/** A thread a captain has at work. */
export interface CaptainWorker extends ScopedThreadRef {
  readonly since: string | null;
}

export interface CaptainWork {
  /** When the oldest of its threads at work started. */
  readonly since: string | null;
  readonly any: boolean;
}

/** What a captain's row says of its threads at work. One that waits for the user is not. */
export function captainWork(
  workers: ReadonlyArray<CaptainWorker>,
  needsYou: ReadonlyArray<EnvironmentThreadShell>,
): CaptainWork {
  const waiting = threadKeys(needsYou);
  const working = workers.filter((worker) => !waiting.has(threadKey(worker)));
  const starts = working.flatMap(({ since }) => (since === null ? [] : [since])).sort();
  return { since: starts[0] ?? null, any: working.length > 0 };
}

/**
 * A captain between turns still works through its threads, so its row reads Working. Its next turn
 * counts from the user's request, so the time between turns does too.
 */
export function captainRowStatus(
  status: ThreadListStatus,
  captain: Pick<EnvironmentThreadShell, "latestRun" | "latestUserMessageAt" | "runtime">,
  work: CaptainWork,
): { readonly status: ThreadListStatus; readonly workingSince: string | null } {
  const own = status === "working" || status === "preparing";
  if (!own && !(work.any && (status === "waiting" || status === "ready"))) {
    return { status, workingSince: null };
  }
  const turnEnd = captain.latestRun?.completedAt;
  // Work that began after the captain's last turn is not from that request.
  const requested =
    turnEnd != null && work.since !== null && work.since <= turnEnd
      ? captain.latestUserMessageAt
      : null;
  const starts = [own ? resolveThreadWorkingStartedAt(captain) : requested, work.since];
  const [workingSince = null] = starts.filter((start) => start !== null).sort();
  return { status: own ? status : "working", workingSince };
}

export const CAPTAIN_THREAD_GROUPS = [
  "needsYou",
  "working",
  "waiting",
  "failed",
  "done",
  "stopped",
] as const;
export type CaptainThreadGroup = (typeof CAPTAIN_THREAD_GROUPS)[number];

const threadKeys = (threads: ReadonlyArray<EnvironmentThreadShell>): ReadonlySet<string> =>
  new Set(threads.map(({ environmentId, id }) => threadKey({ environmentId, threadId: id })));

function captainThreadGroup(
  row: ThreadSubagentOverviewRow,
  needsYou: ReadonlySet<string>,
  environmentId: EnvironmentId,
): CaptainThreadGroup {
  const key = captainRowThreadKey(row, environmentId);
  if (key !== null && needsYou.has(key)) return "needsYou";
  // The captain recovers from a failure, so it is not the user's to settle.
  if (row.status === "failed") return "failed";
  if (row.status === "pending" || row.status === "waiting") return "waiting";
  if (row.active) return "working";
  return row.status === "completed" ? "done" : "stopped";
}

/** Sorts a captain's threads by what the user should know about them first. */
export function groupCaptainThreads(
  rows: ReadonlyArray<ThreadSubagentOverviewRow>,
  requestThreads: ReadonlyArray<EnvironmentThreadShell>,
  environmentId: EnvironmentId,
): ReadonlyMap<CaptainThreadGroup, ReadonlyArray<ThreadSubagentOverviewRow>> {
  const needsYou = threadKeys(requestThreads);
  const groups = new Map<CaptainThreadGroup, ThreadSubagentOverviewRow[]>();
  for (const group of CAPTAIN_THREAD_GROUPS) groups.set(group, []);
  for (const row of rows) groups.get(captainThreadGroup(row, needsYou, environmentId))!.push(row);
  // The order their cards have.
  const order = [...needsYou];
  const place = (row: ThreadSubagentOverviewRow) =>
    order.indexOf(captainRowThreadKey(row, environmentId)!);
  groups.get("needsYou")!.sort((a, b) => place(a) - place(b));
  return groups;
}

/** The same rows in the order of the groups, each still above the rows of its own threads. */
export function orderCaptainRows(
  rows: ReadonlyArray<ThreadSubagentOverviewRow>,
  requestThreads: ReadonlyArray<EnvironmentThreadShell>,
  environmentId: EnvironmentId,
): ReadonlyArray<ThreadSubagentOverviewRow> {
  const needsYou = threadKeys(requestThreads);
  const trees: { readonly rows: ThreadSubagentOverviewRow[]; rank: number }[] = [];
  for (const row of rows) {
    const rank = CAPTAIN_THREAD_GROUPS.indexOf(captainThreadGroup(row, needsYou, environmentId));
    const tree = trees.at(-1);
    if (row.depth === 0 || tree === undefined) {
      trees.push({ rows: [row], rank });
      continue;
    }
    tree.rows.push(row);
    tree.rank = Math.min(tree.rank, rank);
  }
  return trees.sort((a, b) => a.rank - b.rank).flatMap((tree) => tree.rows);
}

export interface CaptainThreadModel {
  readonly label: string;
  /** Undefined while its machine's providers are unknown. */
  readonly provider: ServerProvider | undefined;
}

/** The model a captain's thread runs on, by the name its picker has. */
export function captainThreadModel(
  row: Pick<ThreadSubagentOverviewRow, "childShell" | "subagent" | "rawSubagent">,
  providersOf: (
    remoteEnvironmentId: EnvironmentId | undefined,
  ) => ReadonlyArray<ServerProvider> | undefined,
  resolve: M,
): CaptainThreadModel | null {
  const { childShell, subagent } = row;
  const selection = childShell?.modelSelection ?? subagent?.modelSelection;
  const instanceId = selection?.instanceId ?? subagent?.providerInstanceId;
  const provider = providersOf((row.rawSubagent ?? subagent)?.remoteChild?.environmentId)?.find(
    (candidate) => candidate.instanceId === instanceId,
  );
  const { modelLabel, modelSlug } = resolveSubagentMetadata(
    { model: selection?.model ?? subagent?.model ?? null, provider },
    resolve,
  );
  return modelSlug === null ? null : { label: modelLabel, provider };
}

/** The model all of a captain's threads run on, to name once instead of on every row. */
export function sharedCaptainModel(
  models: ReadonlyArray<CaptainThreadModel | null>,
): CaptainThreadModel | null {
  const [first = null] = models;
  if (first === null) return null;
  return models.every(
    (model) => model?.label === first.label && model.provider?.driver === first.provider?.driver,
  )
    ? first
    : null;
}

/**
 * A captain as its row should be read: what its threads need from the user outranks its own work,
 * also after it went back to work.
 */
export function withCaptainRequests<
  Thread extends Pick<EnvironmentThreadShell, "pendingSubagentRequest">,
>(captain: Thread, requestThreads: ReadonlyArray<EnvironmentThreadShell>): Thread {
  if (requestThreads.length === 0 || captain.pendingSubagentRequest != null) return captain;
  const approval = requestThreads.some((thread) => thread.hasPendingApprovals);
  return { ...captain, pendingSubagentRequest: approval ? "approval" : "user_input" };
}
