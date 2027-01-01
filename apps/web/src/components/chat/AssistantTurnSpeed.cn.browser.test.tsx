// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { Profiler, createRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  threadState: null as unknown as Atom.Writable<AsyncResult.AsyncResult<EnvironmentThreadState>>,
}));

vi.mock(import("../../state/threads"), async (importOriginal) => {
  const { createEnvironmentThreadDetailAtoms, EMPTY_ENVIRONMENT_THREAD_STATE } =
    await import("@t3tools/client-runtime/state/threads");
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const Option = await import("effect/Option");
  const { makeThreadProjectionFixture } = await import("../../test-fixtures");
  state.threadState = Atom.make<AsyncResult.AsyncResult<EnvironmentThreadState>>(
    AsyncResult.success({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some(makeThreadProjectionFixture()),
    }),
  ).pipe(Atom.keepAlive);
  return {
    ...(await importOriginal()),
    environmentThreadDetails: createEnvironmentThreadDetailAtoms(() => state.threadState),
  };
});

import "~/index.css";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";
import { render } from "../../../test/render";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { turnSpeedPref } from "../../cn/settings/displayPrefs.cn";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { AssistantTurnSpeed } from "./AssistantTurnSpeed.cn";
import { TimelineRowCtx, type TimelineRowSharedState } from "./timelineRowContext";

const ENVIRONMENT_ID = EnvironmentId.make("environment-test");
const THREAD_ID = ThreadId.make("thread-test");
const TURN_ID = ProviderTurnId.make("turn-1");
const RUN_ID = RunId.make("run-1");
const BASE_MS = Date.parse("2026-12-03T08:00:00.000Z");

function makeTimelineCtx(threadRef: TimelineRowSharedState["threadRef"]): TimelineRowSharedState {
  return {
    stale: false,
    pendingApprovals: new Map(),
    respondingRequestIds: [],
    canOperateThread: true,
    onRespondToApproval: undefined,
    citationRequest: null,
    onReplyToResponse: undefined,
    onCiteAssistantText: undefined,
    onAskAssistantTextInSideChat: undefined,
    listRef: createRef(),
    timestampFormat: "locale",
    readAloudEnabled: false,
    routeThreadKey: `${ENVIRONMENT_ID}:${THREAD_ID}`,
    threadRef,
    markdownCwd: undefined,
    resolvedTheme: "light",
    workspaceRoot: undefined,
    skills: [],
    runs: [],
    activeThreadEnvironmentId: ENVIRONMENT_ID,
    onRevertToTurnCount: () => {},
    onUseArtifactTemplate: () => {},
    onSendAppMessage: undefined,
    onAppFullscreenChange: () => {},
    onRunShellCommand: undefined,
    findActive: false,
    onImageExpand: () => {},
    onOpenToolDiff: undefined,
    renderHtmlRender: undefined,
    turnItemSource: undefined,
    onOpenThread: () => {},
    workflowOpening: null,
    onForkFromRun: undefined,
    onToggleTurnFold: () => {},
    onToggleAttemptFold: () => {},
    onFileOpen: () => {},
    onFileDownload: () => {},
    openPullRequest: () => {},
    onToggleWorkGroup: () => {},
    onToggleWorkEntry: () => {},
    onCancelWorktreeSetup: null,
    retryableWorkspacePreparationRunIds: new Set(),
    onRetryWorkspacePreparation: null,
    onWorktreeSetupWorkLocally: null,
    onOpenWorktreeSetupTerminal: null,
    workGroupViewState: { scrollPositions: new Map(), expandedEntries: new Set() },
  };
}

function makeAssistantProjectedItem(): OrchestrationV2ProjectedTurnItem {
  const now = DateTime.makeUnsafe(BASE_MS + 10_000);
  const itemId = TurnItemId.make("item-assistant-1");
  return {
    position: 0,
    visibility: "local",
    sourceThreadId: THREAD_ID,
    sourceItemId: itemId,
    item: {
      id: itemId,
      threadId: THREAD_ID,
      runId: RUN_ID,
      nodeId: NodeId.make("node-1"),
      providerThreadId: ProviderThreadId.make("provider-thread-1"),
      providerTurnId: TURN_ID,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: DateTime.makeUnsafe(BASE_MS),
      completedAt: now,
      updatedAt: now,
      type: "assistant_message",
      messageId: MessageId.make("msg-1"),
      text: "Done",
      streaming: false,
    },
  };
}

function makeCompletedProjection(
  overrides: Partial<OrchestrationV2ThreadProjection> = {},
): OrchestrationV2ThreadProjection {
  return {
    ...makeThreadProjectionFixture(),
    providerTurns: [
      {
        id: TURN_ID,
        providerThreadId: ProviderThreadId.make("provider-thread-1"),
        nodeId: NodeId.make("node-1"),
        runAttemptId: RunAttemptId.make("attempt-1"),
        nativeTurnRef: null,
        ordinal: 1,
        status: "completed",
        startedAt: DateTime.makeUnsafe(BASE_MS),
        completedAt: DateTime.makeUnsafe(BASE_MS + 10_000),
        model: "claude-opus-5-5",
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          inputTokens: 1_000,
          outputTokens: 651,
          reasoningTokens: 120,
          hasSubagents: false,
          models: ["claude-opus-5-5"],
        },
      },
    ],
    ...overrides,
  };
}

function setup(projection: OrchestrationV2ThreadProjection = makeCompletedProjection()) {
  const registry = AtomRegistry.make();
  registry.set(
    state.threadState,
    AsyncResult.success({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some(projection),
    }),
  );
  return {
    registry,
    [Symbol.dispose]: () => registry.dispose(),
  };
}

describe("AssistantTurnSpeed", () => {
  it("renders nothing while streaming and shows real speed with detailed tooltip after completion", async () => {
    using fixture = setup();
    const projectedItem = makeAssistantProjectedItem();
    const ctx = makeTimelineCtx({ environmentId: ENVIRONMENT_ID, threadId: THREAD_ID });

    await using screen = await render(
      <RegistryContext value={fixture.registry}>
        <SharedTooltipProvider>
          <TimelineRowCtx value={ctx}>
            <AssistantTurnSpeed projectedItem={projectedItem} streaming />
          </TimelineRowCtx>
        </SharedTooltipProvider>
      </RegistryContext>,
    );

    expect(screen.container.textContent).toBe("");

    await screen.rerender(
      <RegistryContext value={fixture.registry}>
        <SharedTooltipProvider>
          <TimelineRowCtx value={ctx}>
            <AssistantTurnSpeed projectedItem={projectedItem} streaming={false} />
          </TimelineRowCtx>
        </SharedTooltipProvider>
      </RegistryContext>,
    );

    const badge = screen.getByText("· 65.1 tok/s");
    await expect.element(badge).toBeVisible();

    await userEvent.hover(badge);
    await expect.element(page.getByText(/651 output tokens \(incl\. 120 thinking\)/)).toBeVisible();
    await expect.element(page.getByText("Model: claude-opus-5-5")).toBeVisible();
    await expect
      .element(page.getByText("Measured across the full turn (including thinking and tool waits)"))
      .toBeVisible();
  });

  it("hides the speed once the Display setting turns it off, and shows it again when back on", async () => {
    using fixture = setup();
    const projectedItem = makeAssistantProjectedItem();
    const ctx = makeTimelineCtx({ environmentId: ENVIRONMENT_ID, threadId: THREAD_ID });
    expect(turnSpeedPref.get()).toBe(true);

    await using screen = await render(
      <RegistryContext value={fixture.registry}>
        <SharedTooltipProvider>
          <TimelineRowCtx value={ctx}>
            <AssistantTurnSpeed projectedItem={projectedItem} streaming={false} />
          </TimelineRowCtx>
        </SharedTooltipProvider>
      </RegistryContext>,
    );
    await expect.element(screen.getByText("· 65.1 tok/s")).toBeVisible();

    try {
      turnSpeedPref.set(false);
      await expect.element(screen.getByText("· 65.1 tok/s")).not.toBeInTheDocument();
      turnSpeedPref.set(true);
      await expect.element(screen.getByText("· 65.1 tok/s")).toBeVisible();
    } finally {
      turnSpeedPref.set(true);
    }
  });

  it("does not re-render completed rows when streamed text or another turn updates", async () => {
    const initial = makeCompletedProjection();
    using fixture = setup(initial);
    const projectedItem = makeAssistantProjectedItem();
    const ctx = makeTimelineCtx({ environmentId: ENVIRONMENT_ID, threadId: THREAD_ID });
    let renderCount = 0;

    await using _screen = await render(
      <RegistryContext value={fixture.registry}>
        <SharedTooltipProvider>
          <TimelineRowCtx value={ctx}>
            <Profiler
              id="assistant-turn-speed"
              onRender={() => {
                renderCount += 1;
              }}
            >
              <AssistantTurnSpeed projectedItem={projectedItem} streaming={false} />
            </Profiler>
          </TimelineRowCtx>
        </SharedTooltipProvider>
      </RegistryContext>,
    );

    expect(renderCount).toBe(1);

    const streamingMsgId = MessageId.make("msg-2");
    const now2 = DateTime.makeUnsafe(BASE_MS + 12_000);
    const nextProjection: OrchestrationV2ThreadProjection = {
      ...initial,
      updatedAt: now2,
      messages: [
        {
          id: streamingMsgId,
          threadId: THREAD_ID,
          runId: RunId.make("run-2"),
          nodeId: null,
          role: "assistant",
          createdBy: "agent",
          creationSource: "provider",
          text: "Streaming chunk 1",
          attachments: [],
          streaming: true,
          createdAt: now2,
          updatedAt: now2,
        },
      ],
      providerTurns: [
        ...initial.providerTurns,
        {
          id: ProviderTurnId.make("turn-2"),
          providerThreadId: ProviderThreadId.make("provider-thread-1"),
          nodeId: NodeId.make("node-2"),
          runAttemptId: RunAttemptId.make("attempt-2"),
          nativeTurnRef: null,
          ordinal: 2,
          status: "running",
          startedAt: now2,
          completedAt: null,
        },
      ],
    };
    // Simulate rapid streamed text chunks on a subsequent message.
    fixture.registry.set(
      state.threadState,
      AsyncResult.success({
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        data: Option.some(nextProjection),
      }),
    );

    // Allow microtasks to flush and confirm the settled row never re-rendered.
    await Promise.resolve();
    expect(renderCount).toBe(1);
  });
});
