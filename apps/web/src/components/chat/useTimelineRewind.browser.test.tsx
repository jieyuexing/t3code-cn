import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { learningForkPreset } from "@t3tools/client-runtime/state/thread-workflows";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRouterState } from "@tanstack/react-router";
import * as Exit from "effect/Exit";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { makeThreadFixture } from "../../test-fixtures";
import { useTimelineRewind } from "./useTimelineRewind";

const mocks = vi.hoisted(() => ({
  waitForThreadShell: vi.fn<(threadRef: ScopedThreadRef) => Promise<boolean>>(),
  forkFromRun: vi.fn<(args: unknown) => Promise<unknown>>(),
}));

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  waitForThreadShell: mocks.waitForThreadShell,
}));

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => mocks.forkFromRun,
}));

const environmentId = EnvironmentId.make("fork-environment");
const sourceThreadId = ThreadId.make("source");
const nestedSourceThreadId = ThreadId.make("nested-source");
const otherThreadId = ThreadId.make("other");
const sourcePath = `/${environmentId}/${sourceThreadId}`;
const otherPath = `/${environmentId}/${otherThreadId}`;

function ForkButton({
  onFinished,
  mode,
  forkSourceThreadId = sourceThreadId,
  onError = () => {},
}: {
  onFinished: () => void;
  mode?: "default" | "learn";
  forkSourceThreadId?: ThreadId;
  onError?: (message: string | null) => void;
}) {
  // Like ChatView, the rendered thread follows the committed match, not a pending navigation.
  const pathname = useRouterState({
    select: (state) => (state.resolvedLocation ?? state.location).pathname,
  });
  const routeThreadRef = {
    environmentId,
    threadId: pathname === sourcePath ? sourceThreadId : otherThreadId,
  };
  const routeThreadKey = scopedThreadKey(routeThreadRef);
  const currentRouteThreadKeyRef = useRef<string | null>(routeThreadKey);
  const { onForkFromRunStable } = useTimelineRewind({
    environmentId,
    routeThreadRef,
    routeThreadKey,
    currentRouteThreadKeyRef,
    activeThread: makeThreadFixture({ ...routeThreadRef, title: "Source chat" }),
    serverProjection: null,
    timelineMessages: [],
    phase: "ready",
    isSendBusy: false,
    isRevertingCheckpoint: false,
    supportsConversationRollback: true,
    activeEnvironmentUnavailable: false,
    activeEnvironmentUnavailableLabel: null,
    promptRef: { current: "" },
    composerRef: { current: null },
    composerDraftTarget: routeThreadRef,
    setThreadError: (_threadId, message) => onError(message),
  });
  return (
    <button
      type="button"
      onClick={() =>
        void onForkFromRunStable({
          sourceThreadId: forkSourceThreadId,
          runId: RunId.make("reply"),
          ...(mode !== undefined ? { mode } : {}),
        }).then(onFinished)
      }
    >
      {mode === "learn" ? "Learn from here" : "Fork from this response"}
    </button>
  );
}

function resetForkTestState() {
  mocks.waitForThreadShell.mockReset();
  mocks.forkFromRun.mockReset();
  mocks.waitForThreadShell.mockResolvedValue(true);
  mocks.forkFromRun.mockResolvedValue({ _tag: "Success" });
  useComposerDraftStore.setState({ draftsByThreadKey: {} });
}

it("opens the response fork when the user stays in its source chat", async () => {
  resetForkTestState();
  const finished = Promise.withResolvers<void>();
  await using screen = await render(<ForkButton onFinished={finished.resolve} />, {
    router: sourcePath,
  });
  await screen.getByRole("button", { name: "Fork from this response" }).click();
  await finished.promise;

  const [forkRef] = mocks.waitForThreadShell.mock.lastCall!;
  expect(screen.router!.state.location.pathname).toBe(
    `/${forkRef.environmentId}/${forkRef.threadId}`,
  );
  expect(useComposerDraftStore.getState().getComposerDraft(forkRef)).toBeNull();
  expect(mocks.forkFromRun).toHaveBeenCalledWith({
    environmentId,
    input: {
      sourceThreadId,
      targetThreadId: forkRef.threadId,
      runId: RunId.make("reply"),
      title: "Source chat fork",
    },
  });
});

it("prefills only the target draft when learning from a response", async () => {
  resetForkTestState();
  const sourceRef = { environmentId, threadId: sourceThreadId };
  useComposerDraftStore.getState().setPrompt(sourceRef, "mother draft");
  const finished = Promise.withResolvers<void>();
  await using screen = await render(
    <ForkButton
      onFinished={finished.resolve}
      mode="learn"
      forkSourceThreadId={nestedSourceThreadId}
    />,
    { router: sourcePath },
  );
  await screen.getByRole("button", { name: "Learn from here" }).click();
  await finished.promise;

  const [forkRef] = mocks.waitForThreadShell.mock.lastCall!;
  const preset = learningForkPreset("Source chat");
  expect(mocks.forkFromRun).toHaveBeenCalledWith({
    environmentId,
    input: {
      sourceThreadId: nestedSourceThreadId,
      targetThreadId: forkRef.threadId,
      runId: RunId.make("reply"),
      title: preset.title,
    },
  });
  expect(useComposerDraftStore.getState().getComposerDraft(forkRef)?.prompt).toBe(preset.prompt);
  expect(useComposerDraftStore.getState().getComposerDraft(sourceRef)?.prompt).toBe("mother draft");
  expect(screen.router!.state.location.pathname).toBe(
    `/${forkRef.environmentId}/${forkRef.threadId}`,
  );
});

it("does not overwrite an existing target draft when learning from a response", async () => {
  resetForkTestState();
  const finished = Promise.withResolvers<void>();
  mocks.waitForThreadShell.mockImplementation(async (targetRef) => {
    useComposerDraftStore.getState().setPrompt(targetRef, "existing target draft");
    return true;
  });
  await using screen = await render(<ForkButton onFinished={finished.resolve} mode="learn" />, {
    router: sourcePath,
  });
  await screen.getByRole("button", { name: "Learn from here" }).click();
  await finished.promise;

  const [forkRef] = mocks.waitForThreadShell.mock.lastCall!;
  expect(useComposerDraftStore.getState().getComposerDraft(forkRef)?.prompt).toBe(
    "existing target draft",
  );
});

it("does not write any draft when fork creation fails", async () => {
  resetForkTestState();
  const sourceRef = { environmentId, threadId: sourceThreadId };
  useComposerDraftStore.getState().setPrompt(sourceRef, "mother draft");
  mocks.forkFromRun.mockResolvedValue(Exit.die(new Error("fork boom")));
  const onError = vi.fn();
  const finished = Promise.withResolvers<void>();
  await using screen = await render(
    <ForkButton onFinished={finished.resolve} mode="learn" onError={onError} />,
    { router: sourcePath },
  );
  await screen.getByRole("button", { name: "Learn from here" }).click();
  await finished.promise;

  expect(mocks.waitForThreadShell).not.toHaveBeenCalled();
  expect(onError).toHaveBeenCalledWith("fork boom");
  expect(Object.keys(useComposerDraftStore.getState().draftsByThreadKey)).toEqual([
    scopedThreadKey(sourceRef),
  ]);
  expect(useComposerDraftStore.getState().getComposerDraft(sourceRef)?.prompt).toBe("mother draft");
  expect(screen.router!.state.location.pathname).toBe(sourcePath);
});

it("does not write any draft when the forked thread shell never arrives", async () => {
  resetForkTestState();
  mocks.waitForThreadShell.mockResolvedValue(false);
  const onError = vi.fn();
  const finished = Promise.withResolvers<void>();
  await using screen = await render(
    <ForkButton onFinished={finished.resolve} mode="learn" onError={onError} />,
    { router: sourcePath },
  );
  await screen.getByRole("button", { name: "Learn from here" }).click();
  await finished.promise;

  const [forkRef] = mocks.waitForThreadShell.mock.lastCall!;
  expect(onError).toHaveBeenCalledTimes(1);
  expect(useComposerDraftStore.getState().getComposerDraft(forkRef)).toBeNull();
  expect(screen.router!.state.location.pathname).toBe(sourcePath);
});

it("does not steal navigation when the user leaves while the learning fork loads", async () => {
  resetForkTestState();
  const shellReady = Promise.withResolvers<boolean>();
  mocks.waitForThreadShell.mockReturnValue(shellReady.promise);
  const finished = Promise.withResolvers<void>();
  await using screen = await render(<ForkButton onFinished={finished.resolve} mode="learn" />, {
    router: sourcePath,
  });
  await screen.getByRole("button", { name: "Learn from here" }).click();
  await screen.router!.navigate({ to: otherPath });
  shellReady.resolve(true);
  await finished.promise;

  const [forkRef] = mocks.waitForThreadShell.mock.lastCall!;
  expect(screen.router!.state.location.pathname).toBe(otherPath);
  expect(useComposerDraftStore.getState().getComposerDraft(forkRef)?.prompt).toBe(
    learningForkPreset("Source chat").prompt,
  );
});
