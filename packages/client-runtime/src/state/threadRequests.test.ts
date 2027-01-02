import { presentThreadShell } from "./models.ts";
import { threadKey } from "./entities.ts";
import {
  EnvironmentId,
  EventId,
  MessageId,
  ThreadId,
  NodeId,
  ProviderSessionId,
  RuntimeRequestId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  ORCHESTRATION_V2_BACKGROUND_WORK_RUNNING_CODE,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { COMPANY_MARKER_TAG, researchTagFor } from "@t3tools/contracts/threadTags";
import { describe, expect, it, vi } from "vite-plus/test";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Cause from "effect/Cause";
import { togglePendingUserInputOptionSelection } from "./pendingUserInput.ts";
import {
  applyOrchestrationV2ProjectionEvent,
  getProjectionArrayReplacementIndex,
} from "./orchestrationV2Projection.ts";
import { v2Now, v2Projection, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  createQuestionHistoryProjector,
  createChildThreadPendingItemsAtom,
  createMountedChildPendingItemsAtom,
  deriveMountedPendingItems,
  hasOwnBlockingPending,
  mergeCaptainPendingEntries,
  resolveCaptainOverlaySelection,
  selectShownPendingItem,
  type ChildPendingItem,
  type PendingThreadRequests,
  derivePendingThreadRequests,
  approvalTextParts,
  declinePendingApprovals,
  sendApprovalFeedback,
  makeThreadRequestsResolvedAnnouncer,
  onThreadRequestsResolved,
  appendUnsentAnswers,
  displacedCustomAnswer,
  pruneResolvedUserInputDrafts,
  seedUserInputDraftAnswers,
  unsentCustomAnswers,
  userInputDraftKey,
  type ApprovalResponder,
  type ThreadRequestsResolved,
  type ThreadPendingApproval,
} from "./threadRequests.ts";
import type { CaptainRequest } from "./captain.ts";

const requestId = RuntimeRequestId.make("async-question");
const nodeId = NodeId.make("async-question-node");

describe("declining approvals before sending", () => {
  const approval: ThreadPendingApproval = {
    requestId,
    requestKind: "command",
    createdAt: "2026-10-19T00:00:00Z",
    responseCapability: "live",
  };
  const second: ThreadPendingApproval = {
    ...approval,
    requestId: RuntimeRequestId.make("second-approval"),
  };

  it("declines every pending approval before the send continues", async () => {
    let resolve!: (value: Awaited<ReturnType<ApprovalResponder>>) => void;
    const firstResponse = new Promise<Awaited<ReturnType<ApprovalResponder>>>((done) => {
      resolve = done;
    });
    const respond = vi.fn<ApprovalResponder>(async (id) =>
      id === requestId ? firstResponse : AsyncResult.success(undefined),
    );
    const submission = declinePendingApprovals([approval, second], respond);
    expect(respond.mock.calls).toEqual([[requestId, "decline"]]);
    resolve(AsyncResult.success(undefined));
    await expect(submission).resolves.toBe(true);
    expect(respond).toHaveBeenNthCalledWith(2, second.requestId, "decline");
  });

  it("blocks submission when a decline fails", async () => {
    const failure = AsyncResult.failure(Cause.fail("decline failed"));
    expect(await declinePendingApprovals([approval], async () => failure)).toBe(false);
  });

  it("skips approvals the provider can no longer answer", async () => {
    const respond = vi.fn(async () => AsyncResult.success(undefined));
    expect(
      await declinePendingApprovals(
        [{ ...approval, responseCapability: "not_resumable" }],
        respond,
      ),
    ).toBe(true);
    expect(respond).not.toHaveBeenCalled();
  });

  it("sends feedback only to the displayed request, leaving other approvals pending", async () => {
    const respond = vi.fn<ApprovalResponder>(async () => AsyncResult.success(undefined));
    const pending = derivePendingThreadRequests({
      runtimeRequests: [
        {
          ...projection.runtimeRequests[0]!,
          kind: "command",
          responseCapability: {
            type: "live",
            providerSessionId: ProviderSessionId.make("claude-session"),
            supportsFeedback: true,
          },
        },
        { ...projection.runtimeRequests[0]!, id: second.requestId, kind: "command" },
      ],
      turnItems: [],
    });
    expect(await sendApprovalFeedback(pending.approvals[0]!, "  Safer please.  ", respond)).toBe(
      true,
    );
    expect(respond.mock.calls).toEqual([[approval.requestId, "decline", "Safer please."]]);
  });
});

describe("pruning resolved user input drafts", () => {
  const answered = userInputDraftKey("env", "thread", "answered");
  const pending = userInputDraftKey("env", "thread", "pending");
  const otherThread = userInputDraftKey("env", "thread-2", "answered");
  const otherEnvironment = userInputDraftKey("env-2", "thread", "answered");
  const drafts = {
    [answered]: 1,
    [pending]: 2,
    [otherThread]: 3,
    [otherEnvironment]: 4,
  };

  it("drops only the thread's requests that are no longer pending", () => {
    expect(pruneResolvedUserInputDrafts(drafts, "env", "thread", ["pending"])).toEqual({
      [pending]: 2,
      [otherThread]: 3,
      [otherEnvironment]: 4,
    });
  });
});

describe("returning unsent answers", () => {
  it("takes only the typed answers of the unanswered requests on that thread", () => {
    const drafts = {
      [userInputDraftKey("env", "thread", "stopped")]: {
        color: { customAnswer: "  Deep teal " },
        size: { selectedOptionValues: ["Large"] },
      },
      [userInputDraftKey("env", "thread", "answered")]: { color: { customAnswer: "Red" } },
      [userInputDraftKey("env", "thread-2", "stopped")]: { color: { customAnswer: "Blue" } },
    };
    expect(unsentCustomAnswers(drafts, "env", "thread", ["stopped"])).toEqual(["Deep teal"]);
  });

  it("puts them after the composer's own text", () => {
    expect(appendUnsentAnswers("", ["Deep teal"])).toBe("Deep teal");
    expect(appendUnsentAnswers("my draft\n", ["Deep teal", "Large"])).toBe(
      "my draft\n\nDeep teal\n\nLarge",
    );
  });
});

describe("displacedCustomAnswer", () => {
  const question = { id: "color", options: [{ label: "Red" }, { label: "Green" }] };

  it("hands back typed text an option replaced", () => {
    const draft = { customAnswer: "Neither. Use a deep teal gradient. " };
    const next = togglePendingUserInputOptionSelection(question, draft, "Green");
    expect(displacedCustomAnswer(draft, next)).toBe("Neither. Use a deep teal gradient.");
  });

  it("hands back nothing when the option was not taken or nothing was typed", () => {
    const draft = { customAnswer: "teal" };
    expect(
      displacedCustomAnswer(draft, togglePendingUserInputOptionSelection(question, draft, "Blue")),
    ).toBe("");
    const blank = { customAnswer: "  " };
    expect(
      displacedCustomAnswer(blank, togglePendingUserInputOptionSelection(question, blank, "Red")),
    ).toBe("");
  });
});

describe("announcing resolved thread requests", () => {
  const environmentId = EnvironmentId.make("env");
  const threadId = v2Projection.thread.id;
  const first = RuntimeRequestId.make("first");
  const second = RuntimeRequestId.make("second");

  function record() {
    const events: ThreadRequestsResolved[] = [];
    const unsubscribe = onThreadRequestsResolved((event) => events.push(event));
    return { events, [Symbol.dispose]: unsubscribe };
  }

  it("announces the first projection, then only when a request leaves pending", () => {
    using recorder = record();
    const announce = makeThreadRequestsResolvedAnnouncer(environmentId, threadId);

    const pending = (id: RuntimeRequestId) => ({ id, status: "pending" as const });
    announce([pending(first)]);
    announce([pending(first), pending(second)]);
    announce([pending(first), pending(second)]);
    announce([{ id: first, status: "cancelled" }, pending(second)]);
    announce([
      { id: first, status: "cancelled" },
      { id: second, status: "resolved", answers: { color: "Red" } },
    ]);

    expect(recorder.events).toEqual([
      { environmentId, threadId, pendingRequestIds: [first], unansweredRequestIds: [] },
      { environmentId, threadId, pendingRequestIds: [second], unansweredRequestIds: [first] },
      { environmentId, threadId, pendingRequestIds: [], unansweredRequestIds: [first] },
    ]);
  });

  it("counts a question that settles without answers as unanswered", () => {
    using recorder = record();
    const announce = makeThreadRequestsResolvedAnnouncer(environmentId, threadId);
    const answered = { id: second, status: "resolved" as const, answers: { color: "Red" } };

    announce([
      { id: first, status: "pending" },
      { id: second, status: "pending" },
    ]);
    announce([{ id: first, status: "resolved" }, answered]);

    expect(recorder.events.at(-1)).toEqual({
      environmentId,
      threadId,
      pendingRequestIds: [],
      unansweredRequestIds: [first],
    });
  });
});

describe("initial user input drafts", () => {
  const questions = [
    { id: "editor", initialAnswer: "  Proposed commit\n\n" },
    { id: "empty", initialAnswer: "" },
    { id: "ordinary" },
    { id: "choices", initialAnswer: "Ignore this", allowCustomAnswer: false },
  ];

  it("seeds editable answers and preserves edits and selections on later snapshots", () => {
    const seeded = seedUserInputDraftAnswers(questions, {});
    expect(seeded).toEqual({
      editor: { customAnswer: "  Proposed commit\n\n" },
      empty: { customAnswer: "" },
    });
    const edits = {
      ...seeded,
      editor: { customAnswer: "" },
      empty: { selectedOptionValues: ["empty"], customAnswer: "" },
    };
    expect(seedUserInputDraftAnswers(questions, edits)).toEqual(edits);
    expect(
      seedUserInputDraftAnswers(questions, { editor: { customAnswer: "Edited commit" } }).editor,
    ).toEqual({ customAnswer: "Edited commit" });
    expect(seedUserInputDraftAnswers(questions, {}).editor).toEqual({
      customAnswer: "  Proposed commit\n\n",
    });
  });
});
const projection: OrchestrationV2ThreadProjection = {
  ...v2Projection,
  runtimeRequests: [
    {
      id: requestId,
      nodeId,
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      status: "pending",
      responseCapability: { type: "message" },
      createdAt: v2Now,
      resolvedAt: null,
    },
  ],
  turnItems: [
    {
      id: TurnItemId.make("async-question-item"),
      threadId: v2Projection.thread.id,
      runId: null,
      nodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: v2Now,
      completedAt: v2Now,
      updatedAt: v2Now,
      type: "user_input_request",
      requestId,
      responseMode: "message",
      questions: [
        {
          id: "next",
          header: "Next",
          question: "What should happen next?",
          required: true,
          allowCustomAnswer: false,
          options: [{ label: "Continue", value: "  continue  ", description: "Resume work" }],
        },
      ],
    },
  ],
};

describe("pending v2 questions", () => {
  it("keeps message responses available after the originating runtime exits", () => {
    expect(projection.providerSessions).toEqual([]);
    expect(derivePendingThreadRequests(projection).userInputs).toEqual([
      {
        requestId,
        createdAt: "2026-06-20T00:00:00.000Z",
        responseCapability: "message",
        responseMode: "message",
        dismissible: true,
        questions: [
          {
            id: "next",
            header: "Next",
            question: "What should happen next?",
            required: true,
            allowCustomAnswer: false,
            multiSelect: false,
            options: [{ label: "Continue", value: "  continue  ", description: "Resume work" }],
          },
        ],
      },
    ]);
  });
});

type QuestionItem = Extract<
  OrchestrationV2ThreadProjection["turnItems"][number],
  { readonly type: "user_input_request" }
>;

describe("question history through exact row replacements", () => {
  const baseItem = {
    threadId: v2Projection.thread.id,
    runId: null,
    nodeId,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    status: "running" as const,
    title: null,
    startedAt: v2Now,
    completedAt: null,
    updatedAt: v2Now,
  };
  const assistantItem = (ordinal: number, text = "Hel") => ({
    ...baseItem,
    id: TurnItemId.make(`assistant-${ordinal}`),
    ordinal,
    type: "assistant_message" as const,
    messageId: MessageId.make(`message-${ordinal}`),
    text,
    streaming: true,
  });
  const localRow = (
    item: OrchestrationV2ThreadProjection["turnItems"][number],
    position: number,
  ) => ({
    item,
    position,
    sourceItemId: item.id,
    sourceThreadId: item.threadId,
    visibility: "local" as const,
  });
  const updated = (
    current: OrchestrationV2ThreadProjection,
    item: OrchestrationV2ThreadProjection["turnItems"][number],
  ) =>
    applyOrchestrationV2ProjectionEvent(current, {
      id: EventId.make(`event-${item.id}`),
      type: "turn-item.updated",
      threadId: current.thread.id,
      occurredAt: v2Now,
      payload: item,
    })!;

  it("matches a full projection through streamed rows, request changes and answers", () => {
    const question = projection.turnItems[0] as QuestionItem;
    const resolved = (answers: Record<string, string>) => ({
      ...projection.runtimeRequests[0]!,
      status: "resolved" as const,
      answers,
    });
    const explicitRequestId = RuntimeRequestId.make("explicit-question");
    const explicitAnswer = {
      requestId: explicitRequestId,
      answers: { next: "Explicit" },
      attachmentsByQuestionId: {},
      questionTextById: { next: "What should happen next?" },
    };
    const unanswered: QuestionItem = {
      ...question,
      id: TurnItemId.make("explicit-question-item"),
      ordinal: 1,
      requestId: explicitRequestId,
    };
    const explicit: QuestionItem = { ...unanswered, questionAnswer: explicitAnswer };
    const explicitRequest = {
      ...resolved({ next: "From request" }),
      id: explicitRequestId,
    };
    const stream = assistantItem(2);
    const inherited = {
      ...localRow({ ...question, id: TurnItemId.make("inherited-question-item") }, 3),
      visibility: "inherited" as const,
      sourceThreadId: ThreadId.make("parent-thread"),
    };
    const turnItems = [question, explicit, stream];
    let current: OrchestrationV2ThreadProjection = {
      ...v2Projection,
      turnItems,
      visibleTurnItems: [...turnItems.map(localRow), inherited],
      runtimeRequests: [projection.runtimeRequests[0]!, explicitRequest],
    };
    const project = createQuestionHistoryProjector();
    const step = (next: OrchestrationV2ThreadProjection) => {
      current = next;
      const result = project(next);
      expect(result).toEqual(createQuestionHistoryProjector()(next));
      return result;
    };
    const answerOf = (rows: ReadonlyArray<{ readonly item: unknown }>, index: number) =>
      (rows[index]!.item as { readonly questionAnswer?: { readonly answers: unknown } })
        .questionAnswer?.answers;

    expect(step(current)).toBe(current.visibleTurnItems);
    expect(step(updated(current, assistantItem(2, "Hello")))).toBe(current.visibleTurnItems);

    // The last duplicate request wins, and every row asking it gets the answer.
    const answered = step({
      ...current,
      runtimeRequests: [
        projection.runtimeRequests[0]!,
        resolved({ next: "Continue" }),
        explicitRequest,
      ],
    });
    expect(answerOf(answered, 0)).toEqual({ next: "Continue" });
    expect(answerOf(answered, 1)).toEqual({ next: "Explicit" });
    expect(answerOf(answered, 3)).toEqual({ next: "Continue" });

    const whileOverlaid = step(updated(current, assistantItem(2, "Hello there")));
    expect(whileOverlaid[0]).toBe(answered[0]);
    expect(whileOverlaid[3]).toBe(answered[3]);
    expect(getProjectionArrayReplacementIndex(answered, whileOverlaid)).toBe(2);

    const changedAnswer = step({
      ...current,
      runtimeRequests: [resolved({ next: "Stop" }), explicitRequest],
    });
    expect(answerOf(changedAnswer, 0)).toEqual({ next: "Stop" });

    const reopened = step({
      ...current,
      runtimeRequests: [projection.runtimeRequests[0]!, explicitRequest],
    });
    expect(reopened).toBe(current.visibleTurnItems);

    // Dropping an explicit answer falls back to its resolved request.
    const restored = step(updated(current, unanswered));
    expect(answerOf(restored, 1)).toEqual({ next: "From request" });

    const retitled: QuestionItem = {
      ...unanswered,
      questions: [{ ...question.questions[0]!, question: "Now what?" }],
    };
    const retitledRows = step(updated(current, retitled));
    expect(retitledRows[1]!.item).toMatchObject({
      questionAnswer: { questionTextById: { next: "Now what?" } },
    });
  });
});

it("names the characters of an approval that a screen would not draw", () => {
  const named = (text: string) =>
    approvalTextParts(text)
      .parts.map((part) => (part.named ? `<${part.text}>` : part.text))
      .join("");
  expect(named("echo one\rtwo\r\n\tthree")).toBe("echo one<\\r>two<\\r>\n\tthree");
  expect(named("a\b\u001B[2K\u0000\u007F\u0085\u000B\u000C")).toBe(
    "a<\\b\\e>[2K<U+0000U+007FU+0085U+000BU+000C>",
  );
  expect(named("a b c‮d⁧e​f‍g\u{E0072}")).toBe(
    "a<U+2028>b<U+2029>c<U+202E>d<U+2067>e<U+200B>f<U+200D>g<U+E0072>",
  );
  expect(named("a︀ a\u{E0100} é͏ ㅤ a᠋ ᠎ ؜")).toBe(
    "a<U+FE00> a<U+E0100> é<U+034F> <U+3164> a<U+180B> <U+180E> <U+061C>",
  );
  // Every drawn character stays: plain text, accents, a line feed and a tab.
  const drawn = "git commit -m 'café é 漢字 نمی'\n\tgit push";
  expect(approvalTextParts(drawn).parts).toEqual([{ text: drawn }]);
  expect(approvalTextParts("")).toEqual({
    parts: [],
    tail: [],
    shownLength: 0,
    hiddenLength: 0,
    length: 0,
  });
});

it("shows the beginning and the end of approval text that passes its limit", () => {
  const limit = { length: 8, namedRuns: 2, tailLength: 3, tailNamedRuns: 1 };
  const read = (parts: ReadonlyArray<{ text: string; named?: true }>) =>
    parts.map((part) => (part.named ? `<${part.text}>` : part.text)).join("");
  const scan = (text: string) => {
    const { parts, tail, hiddenLength } = approvalTextParts(text, limit);
    return [read(parts), hiddenLength, read(tail)];
  };
  // Under the limit or at it, all of the text.
  expect(scan("abcdefg")).toEqual(["abcdefg", 0, ""]);
  expect(scan("abcdefgh")).toEqual(["abcdefgh", 0, ""]);
  expect(scan("a\r\rb\rc")).toEqual(["a<\\r\\r>b<\\r>c", 0, ""]);
  // Over it, the beginning and the end, which together are as long as the limit.
  expect(scan("abcdefghi")).toEqual(["abcde", 1, "ghi"]);
  expect(scan("abcdefghijklmnop sh x")).toEqual(["abcde", 13, "h x"]);
  // Neither cut falls inside a code point.
  expect(scan("abcd\u{1F469}fgh")).toEqual(["abcd", 2, "fgh"]);
  expect(scan("abcdefg\u{1F469}h")).toEqual(["abcde", 2, "\u{1F469}h"]);
  expect(scan("abcdef\u{1F469}hi")).toEqual(["abcde", 3, "hi"]);
  // Characters in the end are named like those in the beginning, and its runs are the last ones.
  expect(scan("abcdefg\r‮")).toEqual(["abcde", 1, "g<\\rU+202E>"]);
  expect(scan("abcdefg\ra\r")).toEqual(["abcde", 3, "a<\\r>"]);
  // Past the runs of the beginning, the text up to the next run and then the end.
  expect(scan("\ra\rb\rcde")).toEqual(["<\\r>a<\\r>b", 1, "cde"]);
  // An end that starts where the beginning stopped leaves nothing out, so the text is whole.
  expect(scan("a\rb\rc\rd")).toEqual(["a<\\r>b<\\r>c<\\r>d", 0, ""]);

  // Whatever the length, the two parts are the two ends of the text and no code point is split.
  const unit = "a\u{1F469}bc\u{1F4BB}";
  for (let length = 0; length <= 3 * unit.length; length += 1) {
    const text = unit
      .repeat(3)
      .slice(0, length)
      .replace(/[\uD800-\uDBFF]$/, "");
    const { parts, tail, shownLength, hiddenLength } = approvalTextParts(text, limit);
    expect(read(parts)).toBe(text.slice(0, shownLength));
    expect(read(tail)).toBe(hiddenLength > 0 ? text.slice(shownLength + hiddenLength) : "");
    expect(hiddenLength > 0).toBe(text.length > limit.length);
    expect(`${read(parts)}|${read(tail)}`).not.toMatch(/\p{Cs}/u);
  }
});

describe("unified child and mounted pending items", () => {
  const envA = EnvironmentId.make("env-a");
  const envB = EnvironmentId.make("env-b");
  const ownerId = ThreadId.make("owner");
  const ownerRef = { environmentId: envA, threadId: ownerId };
  const makeShell = (
    environmentId: EnvironmentId,
    id: ThreadId,
    overrides: Partial<typeof v2ThreadShell> = {},
  ) =>
    presentThreadShell(environmentId, {
      ...v2ThreadShell,
      id,
      title: `${environmentId}:${id}`,
      lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
      ...overrides,
    });
  const makeApproval = (id: string): ThreadPendingApproval => ({
    requestId: RuntimeRequestId.make(id),
    requestKind: "command",
    detail: `secret-cmd-${id}`,
    createdAt: "2026-10-19T00:00:00Z",
    responseCapability: "live",
  });
  const makeQuestion = (id: string) => ({
    requestId: RuntimeRequestId.make(id),
    createdAt: "2026-10-19T00:00:00Z",
    responseCapability: "live" as const,
    dismissible: true,
    questions: [
      {
        id: "q1",
        header: "Choice",
        question: `secret-question-${id}`,
        required: true,
        allowCustomAnswer: true,
        multiSelect: false,
        options: [{ label: "Yes", value: "yes", description: "Confirm" }],
      },
    ],
  });

  it("summarizes directly mounted children as open-only and ignores ordinary background waits", () => {
    const owner = makeShell(envA, ownerId);
    const mountTag = researchTagFor(ownerId);
    const mountedApproval = makeShell(envA, ThreadId.make("m-approval"), {
      tags: [mountTag],
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-m-1"),
        kind: "command",
        createdAt: v2Now,
      },
    });
    const mountedPlan = makeShell(envA, ThreadId.make("m-plan"), {
      tags: [mountTag],
      hasActionableProposedPlan: true,
    });
    const mountedUserOnly = makeShell(envA, ThreadId.make("m-user-only"), {
      tags: [mountTag],
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-m-secret"),
        kind: "user_input",
        createdAt: v2Now,
        userOnly: true,
      },
    });
    const mountedAction = makeShell(envA, ThreadId.make("m-action"), {
      tags: [mountTag],
      pendingBackgroundTasks: [
        {
          taskId: "bg-user",
          kind: "background_task",
          needsUserAction: true,
        },
      ],
    });
    const mountedBgWait = makeShell(envA, ThreadId.make("m-bg-wait"), {
      tags: [mountTag],
      blockedOnThreadWait: true,
      pendingBackgroundTasks: [{ taskId: "bg-cmd", kind: "command" }],
    });
    const mountedBgErrWait = makeShell(envA, ThreadId.make("m-bg-err"), {
      tags: [mountTag],
      status: "waiting",
      lastErrorCode: ORCHESTRATION_V2_BACKGROUND_WORK_RUNNING_CODE,
    });
    const mountedAuthRefresh = makeShell(envA, ThreadId.make("m-auth"), {
      tags: [mountTag],
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-auth"),
        kind: "auth_refresh",
        createdAt: v2Now,
      },
    });
    const mountedHidden = makeShell(envA, ThreadId.make("m-hidden"), {
      tags: [mountTag, COMPANY_MARKER_TAG],
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-hidden"),
        kind: "command",
        createdAt: v2Now,
      },
    });
    const mountedCompanyVisible = makeShell(envA, ThreadId.make("m-company"), {
      tags: [mountTag, COMPANY_MARKER_TAG],
      hasActionableProposedPlan: true,
    });
    const crossEnvMount = makeShell(envB, ThreadId.make("m-cross"), {
      tags: [mountTag],
      hasActionableProposedPlan: true,
    });
    const all = [
      owner,
      mountedApproval,
      mountedPlan,
      mountedUserOnly,
      mountedAction,
      mountedBgWait,
      mountedBgErrWait,
      mountedAuthRefresh,
      mountedHidden,
      mountedCompanyVisible,
      crossEnvMount,
    ];
    // Hidden child omitted from visible list; company-visible remains visible but restricted.
    const visible = all.filter((thread) => thread.id !== mountedHidden.id);
    const items = deriveMountedPendingItems({ ownerRef, threads: all, visibleThreads: visible });
    expect(items.every((item) => item.source === "mounted" && item.openOnly)).toBe(true);
    expect(items.map((item) => [item.thread.threadId, item.kind, item.restrictsContent])).toEqual([
      [mountedApproval.id, "approval", false],
      [mountedPlan.id, "plan", false],
      [mountedUserOnly.id, "action", false],
      [mountedAction.id, "action", false],
      [mountedCompanyVisible.id, "plan", true],
    ]);
  });

  it("summarizes a mounted thread's descendant wait and targets only the mount", () => {
    const owner = makeShell(envA, ownerId);
    const mount = makeShell(envA, ThreadId.make("mounted-parent"), {
      tags: [researchTagFor(owner.id)],
      hasActionableProposedPlan: true,
    });
    const sensitiveChild = makeShell(envA, ThreadId.make("private-descendant"), {
      title: "Private request details",
      lineage: {
        rootThreadId: mount.id,
        parentThreadId: mount.id,
        relationshipToParent: "subagent",
      },
    });
    for (const [rollup, kind] of [
      ["approval", "approval"],
      ["user_input", "question"],
    ] as const) {
      const threads = [owner, { ...mount, pendingSubagentRequest: rollup }, sensitiveChild];
      const items = deriveMountedPendingItems({ ownerRef, threads, visibleThreads: threads });
      expect(items).toMatchObject([
        {
          source: "mounted",
          openOnly: true,
          kind,
          thread: { environmentId: envA, threadId: mount.id },
          title: mount.title,
        },
        { kind: "plan", openOnly: true, thread: { environmentId: envA, threadId: mount.id } },
      ]);
      expect(JSON.stringify(items)).not.toContain(sensitiveChild.title);
      expect(JSON.stringify(items)).not.toContain(sensitiveChild.id);
    }
  });

  it("combines delegated and mounted items, deduplicates, guards company leaks and unloaded state", () => {
    const owner = makeShell(envA, ownerId);
    const mountTag = researchTagFor(ownerId);
    const sharedId = ThreadId.make("shared-child");
    const delegatedLocal = makeShell(envA, sharedId, {
      tags: [mountTag],
      delegatedFrom: { ...ownerRef, title: "Owner" },
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-shared"),
        kind: "command",
        createdAt: v2Now,
      },
    });
    const delegatedRemoteSameId = makeShell(envB, sharedId, {
      delegatedFrom: { ...ownerRef, title: "Owner" },
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-remote"),
        kind: "user_input",
        createdAt: v2Now,
      },
    });
    const delegatedRestricted = makeShell(envA, ThreadId.make("d-company"), {
      tags: [COMPANY_MARKER_TAG],
      lineage: { rootThreadId: ownerId, parentThreadId: ownerId, relationshipToParent: "subagent" },
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-secret-company"),
        kind: "command",
        createdAt: v2Now,
      },
    });
    const delegatedUnloaded = makeShell(envA, ThreadId.make("d-loading"), {
      lineage: { rootThreadId: ownerId, parentThreadId: ownerId, relationshipToParent: "subagent" },
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-loading"),
        kind: "command",
        createdAt: v2Now,
      },
    });
    const mountedOnly = makeShell(envA, ThreadId.make("m-only"), {
      tags: [mountTag],
      hasActionableProposedPlan: true,
    });
    const hiddenDelegated = makeShell(envA, ThreadId.make("d-hidden"), {
      lineage: { rootThreadId: ownerId, parentThreadId: ownerId, relationshipToParent: "subagent" },
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-hidden"),
        kind: "command",
        createdAt: v2Now,
      },
    });

    const allThreads = [
      owner,
      delegatedLocal,
      delegatedRemoteSameId,
      delegatedRestricted,
      delegatedUnloaded,
      mountedOnly,
      hiddenDelegated,
    ];
    const visibleThreadsAtom = Atom.make(
      allThreads.filter((thread) => thread.id !== hiddenDelegated.id),
    );
    const allThreadsAtom = Atom.make(allThreads);
    const childInputsAtom = Atom.make([
      delegatedLocal,
      delegatedRemoteSameId,
      delegatedRestricted,
      delegatedUnloaded,
      hiddenDelegated,
    ]);
    const detailMap = Atom.family((key: string) => {
      if (key === threadKey({ environmentId: envA, threadId: sharedId })) {
        return Atom.make<PendingThreadRequests | null>({
          approvals: [makeApproval("req-shared")],
          userInputs: [],
        });
      }
      if (key === threadKey({ environmentId: envB, threadId: sharedId })) {
        return Atom.make<PendingThreadRequests | null>({
          approvals: [],
          userInputs: [makeQuestion("req-remote")],
        });
      }
      return Atom.make<PendingThreadRequests | null>(null);
    });
    const readDetails = vi.fn((ref: ScopedThreadRef): Atom.Atom<PendingThreadRequests | null> =>
      detailMap(threadKey(ref)),
    );
    const itemsAtom = createChildThreadPendingItemsAtom({
      childPendingThreadsAtom: () => childInputsAtom,
      mountedChildPendingItemsAtom: createMountedChildPendingItemsAtom({
        threadShellsAtom: allThreadsAtom,
        visibleThreadShellsAtom: visibleThreadsAtom,
      }),
      visibleThreadShellsAtom: visibleThreadsAtom,
      pendingRequestsAtom: readDetails,
    });

    const registry = AtomRegistry.make();
    const unmount = registry.mount(itemsAtom(ownerRef));
    const items = registry.get(itemsAtom(ownerRef));
    expect(
      items.map((item) => [
        item.thread.environmentId,
        item.thread.threadId,
        item.source,
        item.kind,
        item.openOnly,
        item.openOnly && item.restrictsContent,
      ]),
    ).toEqual([
      [envA, sharedId, "delegated", "approval", false, false],
      [envB, sharedId, "delegated", "question", false, false],
      [envA, delegatedRestricted.id, "delegated", "approval", true, true],
      [envA, delegatedUnloaded.id, "delegated", "approval", true, false],
      [envA, mountedOnly.id, "mounted", "plan", true, false],
    ]);
    // Never read details for mounted-only, hidden, or company-restricted children.
    const queriedKeys = readDetails.mock.calls.map(([ref]) => threadKey(ref));
    expect(queriedKeys).not.toContain(threadKey({ environmentId: envA, threadId: mountedOnly.id }));
    expect(queriedKeys).not.toContain(
      threadKey({ environmentId: envA, threadId: hiddenDelegated.id }),
    );
    expect(queriedKeys).not.toContain(
      threadKey({ environmentId: envA, threadId: delegatedRestricted.id }),
    );

    // Owner hidden -> everything disappears.
    registry.set(
      visibleThreadsAtom,
      registry.get(visibleThreadsAtom).filter((thread) => thread.id !== ownerId),
    );
    expect(registry.get(itemsAtom(ownerRef))).toEqual([]);
    unmount();
    registry.dispose();
  });

  it("drops hidden, archived and detached mounts despite an unchanged navigation list", () => {
    const owner = makeShell(envA, ownerId);
    const mounted = makeShell(envA, ThreadId.make("m-1"), {
      tags: [researchTagFor(ownerId)],
      hasActionableProposedPlan: true,
    });
    const allAtom = Atom.make([owner, mounted]);
    const visibleAtom = Atom.make([owner, mounted]);
    const mountedAtom = createMountedChildPendingItemsAtom({
      threadShellsAtom: allAtom,
      visibleThreadShellsAtom: visibleAtom,
      listedThreadShellsAtom: Atom.make([owner, mounted]),
    })(ownerRef);
    const registry = AtomRegistry.make();
    const unmount = registry.mount(mountedAtom);
    try {
      expect(registry.get(mountedAtom)).toMatchObject([{ openOnly: true, kind: "plan" }]);
      registry.set(visibleAtom, [owner]);
      expect(registry.get(mountedAtom)).toEqual([]);

      registry.set(visibleAtom, [owner, mounted]);
      const archived = makeShell(envA, mounted.id, {
        tags: [researchTagFor(ownerId)],
        hasActionableProposedPlan: true,
        archivedAt: v2Now,
      });
      registry.set(visibleAtom, [owner, archived]);
      expect(registry.get(mountedAtom)).toEqual([]);
      registry.set(visibleAtom, [owner, mounted]);
      expect(registry.get(mountedAtom)).toHaveLength(1);

      const detached = makeShell(envA, mounted.id, { hasActionableProposedPlan: true });
      registry.set(allAtom, [owner, detached]);
      registry.set(visibleAtom, [owner, detached]);
      expect(registry.get(mountedAtom)).toEqual([]);
    } finally {
      unmount();
      registry.dispose();
    }
  });

  it("merges native captain requests with mounted items without duplicating or altering captain", () => {
    const worker = makeShell(envA, ThreadId.make("worker"), {
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-w"),
        kind: "command",
        createdAt: v2Now,
      },
    });
    const mountedOnly = makeShell(envA, ThreadId.make("m-only"), {
      tags: [researchTagFor(ownerId)],
      hasActionableProposedPlan: true,
    });
    const captainRequests: CaptainRequest[] = [
      {
        kind: "approval",
        key: `${threadKey({ environmentId: envA, threadId: worker.id })}:req-w`,
        thread: worker,
        approval: makeApproval("req-w"),
      },
    ];
    const mountedDup = deriveMountedPendingItems({
      ownerRef,
      threads: [
        makeShell(envA, ownerId),
        makeShell(envA, worker.id, {
          tags: [researchTagFor(ownerId)],
          pendingRuntimeRequest: worker.source.pendingRuntimeRequest,
        }),
        mountedOnly,
      ],
      visibleThreads: [
        makeShell(envA, ownerId),
        makeShell(envA, worker.id, {
          tags: [researchTagFor(ownerId)],
          pendingRuntimeRequest: worker.source.pendingRuntimeRequest,
        }),
        mountedOnly,
      ],
    });
    const plan = mountedDup.find((item) => item.kind === "plan")!;
    const protectedDelegation = {
      ...plan,
      source: "delegated",
      restrictsContent: true,
      title: "",
    } as const;
    const merged = mergeCaptainPendingEntries(captainRequests, [
      protectedDelegation,
      ...mountedDup,
    ]);
    expect(merged.map((entry) => [entry.entryKind, entry.key])).toEqual([
      ["captain", captainRequests[0]!.key],
      ["open", `${threadKey({ environmentId: envA, threadId: mountedOnly.id })}:plan`],
    ]);

    expect(merged[1]).toMatchObject({ entryKind: "open", item: protectedDelegation });

    const pickedMounted = resolveCaptainOverlaySelection(
      merged,
      { request: captainRequests[0], folded: false },
      {
        key: merged[1]!.key,
        folded: true,
        baseCaptainKey: captainRequests[0]!.key,
        baseCaptainFolded: false,
      },
    );
    expect(pickedMounted).toEqual({ index: 1, entry: merged[1], folded: true });

    // External captain pick overrides local mounted selection immediately.
    const externalPick = resolveCaptainOverlaySelection(
      merged,
      { request: captainRequests[0], folded: true },
      {
        key: merged[1]!.key,
        folded: false,
        baseCaptainKey: captainRequests[0]!.key,
        baseCaptainFolded: false,
      },
    );
    expect(externalPick).toEqual({ index: 0, entry: merged[0], folded: true });
  });

  it("uses fresh visible shell when cached child lags on company tag or userOnly", () => {
    const owner = makeShell(envA, ownerId);
    const childId = ThreadId.make("stale-child");
    const staleChild = makeShell(envA, childId, {
      title: "Sensitive client repo",
      worktreePath: "/secret/client/repo",
      lineage: { rootThreadId: ownerId, parentThreadId: ownerId, relationshipToParent: "subagent" },
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-same"),
        kind: "command",
        createdAt: v2Now,
      },
    });
    const staleCachedAtom = Atom.make([staleChild]);
    const allAtom = Atom.make([owner, staleChild]);
    const visibleAtom = Atom.make([owner, staleChild]);
    const detailAtom = Atom.make<PendingThreadRequests | null>({
      approvals: [makeApproval("req-same")],
      userInputs: [],
    });
    const readDetails = vi.fn((): Atom.Atom<PendingThreadRequests | null> => detailAtom);
    const itemsAtom = createChildThreadPendingItemsAtom({
      childPendingThreadsAtom: () => staleCachedAtom,
      mountedChildPendingItemsAtom: createMountedChildPendingItemsAtom({
        threadShellsAtom: allAtom,
        visibleThreadShellsAtom: visibleAtom,
      }),
      visibleThreadShellsAtom: visibleAtom,
      pendingRequestsAtom: readDetails,
    });
    const registry = AtomRegistry.make();
    const unmount = registry.mount(itemsAtom(ownerRef));
    expect(registry.get(itemsAtom(ownerRef))[0]?.openOnly).toBe(false);
    readDetails.mockClear();

    // Same request id in stale cache, but fresh visible shell now carries company tag.
    const freshCompanyChild = makeShell(envA, childId, {
      title: "Sensitive client repo",
      worktreePath: "/secret/client/repo",
      tags: [COMPANY_MARKER_TAG],
      lineage: { rootThreadId: ownerId, parentThreadId: ownerId, relationshipToParent: "subagent" },
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-same"),
        kind: "command",
        createdAt: v2Now,
      },
    });
    registry.set(allAtom, [owner, freshCompanyChild]);
    registry.set(visibleAtom, [owner, freshCompanyChild]);
    const restrictedItems = registry.get(itemsAtom(ownerRef));
    expect(restrictedItems).toHaveLength(1);
    expect(restrictedItems[0]).toMatchObject({
      openOnly: true,
      restrictsContent: true,
      title: "",
      worktreePath: null,
    });
    expect(readDetails).not.toHaveBeenCalled();

    // Same request id in stale cache, but fresh visible shell now marks userOnly.
    const freshUserOnlyChild = makeShell(envA, childId, {
      title: "Link prompt",
      lineage: { rootThreadId: ownerId, parentThreadId: ownerId, relationshipToParent: "subagent" },
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-same"),
        kind: "user_input",
        createdAt: v2Now,
        userOnly: true,
      },
    });
    registry.set(allAtom, [owner, freshUserOnlyChild]);
    registry.set(visibleAtom, [owner, freshUserOnlyChild]);
    const userOnlyItems = registry.get(itemsAtom(ownerRef));
    expect(userOnlyItems[0]).toMatchObject({
      openOnly: true,
      kind: "action",
      restrictsContent: false,
    });
    expect(readDetails).not.toHaveBeenCalled();
    unmount();
    registry.dispose();
  });

  it("clamps selection and prioritizes owner blocking pending requests", () => {
    const owner = makeShell(envA, ownerId);
    const items: ChildPendingItem[] = [
      {
        key: "a",
        source: "mounted",
        kind: "plan",
        openOnly: true,
        thread: { environmentId: envA, threadId: ThreadId.make("a") },
        title: "A",
        worktreePath: null,
        restrictsContent: false,
      },
      {
        key: "b",
        source: "mounted",
        kind: "action",
        openOnly: true,
        thread: { environmentId: envA, threadId: ThreadId.make("b") },
        title: "B",
        worktreePath: null,
        restrictsContent: false,
      },
    ];
    expect(selectShownPendingItem(items, { key: "b", folded: true }, false)).toEqual({
      index: 1,
      item: items[1],
      folded: true,
    });
    expect(selectShownPendingItem([items[0]!], { key: "b", folded: true }, false)).toEqual({
      index: 0,
      item: items[0],
      folded: false,
    });
    expect(
      hasOwnBlockingPending(
        { approvals: [], userInputs: [{ ...makeQuestion("m"), responseMode: "message" }] },
        owner,
      ),
    ).toBe(false);
    expect(hasOwnBlockingPending({ approvals: [makeApproval("own")], userInputs: [] }, owner)).toBe(
      true,
    );
    expect(
      hasOwnBlockingPending(null, { hasPendingApprovals: false, hasPendingUserInput: true }),
    ).toBe(true);
  });
});
