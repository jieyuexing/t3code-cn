// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import SideThreadPane from "./SideThreadPane";

const ENV_ID = EnvironmentId.make("env-1");
const PARENT_ID = ThreadId.make("parent-1");
const NORMAL_ID = ThreadId.make("normal-1");
const SIDE_CHAT_ID = ThreadId.make("side-1");

const state = vi.hoisted(() => ({
  shell: null as Record<string, unknown> | null,
  chatViewProps: [] as Array<Record<string, unknown>>,
}));

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: (() => state.shell) as never,
  useQuietThreadProjection: (() => null) as never,
}));
vi.mock(import("../../state/shell"), async (original) => ({
  ...(await original()),
  useEnvironmentShellStatus: (() => "live") as never,
}));
vi.mock(import("../../state/threads"), async (original) => ({
  ...(await original()),
  useEnvironmentThread: (() => ({
    status: "live",
    data: { _tag: "None" },
    error: { _tag: "None" },
  })) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => true) as never,
}));
vi.mock("../ThreadRouteView", () => ({
  useOpenThreadFamily: () => undefined,
  useThreadLoadFailure: () => null,
}));
vi.mock("../ChatView", () => ({
  default: (props: Record<string, unknown>) => {
    state.chatViewProps.push(props);
    return <div data-testid="mock-chat-view" data-thread-id={String(props.threadId)} />;
  },
}));

function resetState(shell: Record<string, unknown> | null): Disposable {
  state.shell = shell;
  state.chatViewProps = [];
  return {
    [Symbol.dispose]() {
      state.shell = null;
      state.chatViewProps = [];
    },
  };
}

describe("SideThreadPane", () => {
  it("renders a normal top-level thread without side-chat header or delete button", async () => {
    using _state = resetState({
      id: NORMAL_ID,
      environmentId: ENV_ID,
      title: "Subagent: Keep full top-level title",
      latestUserMessageAt: null,
      deletedAt: null,
      modelSelection: { instanceId: "codex", model: "gpt-5.5" },
      lineage: {
        rootThreadId: NORMAL_ID,
        parentThreadId: null,
        relationshipToParent: null,
      },
    });
    const parentRef = scopeThreadRef(ENV_ID, PARENT_ID);
    await using screen = await render(
      <SideThreadPane
        parentRef={parentRef}
        surface={{ id: `thread:${NORMAL_ID}`, kind: "thread", threadId: NORMAL_ID }}
        parentPanel={{
          hostRef: parentRef,
          openToolDiff: () => {},
          runShellCommand: () => {},
          focusComposer: () => {},
        }}
        onClose={() => {}}
      />,
    );

    await expect.element(screen.getByTestId("mock-chat-view")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete side chat" }).query()).toBeNull();
    expect(screen.getByRole("button", { name: "Add to chat" }).query()).toBeNull();
    expect(state.chatViewProps.at(-1)?.threadId).toBe(NORMAL_ID);
  });

  it("renders the side-chat header and actions when the thread is a side chat", async () => {
    using _state = resetState({
      id: SIDE_CHAT_ID,
      environmentId: ENV_ID,
      title: "Subagent: Side discussion",
      latestUserMessageAt: null,
      deletedAt: null,
      modelSelection: { instanceId: "codex", model: "gpt-5.5" },
      lineage: {
        rootThreadId: PARENT_ID,
        parentThreadId: PARENT_ID,
        relationshipToParent: "fork",
        sideChat: true,
      },
    });
    const parentRef = scopeThreadRef(ENV_ID, PARENT_ID);
    await using screen = await render(
      <SideThreadPane
        parentRef={parentRef}
        surface={{ id: `thread:${SIDE_CHAT_ID}`, kind: "thread", threadId: SIDE_CHAT_ID }}
        parentPanel={{
          hostRef: parentRef,
          openToolDiff: () => {},
          runShellCommand: () => {},
          focusComposer: () => {},
        }}
        onClose={() => {}}
      />,
    );

    await expect
      .element(screen.getByRole("heading", { name: "Subagent: Side discussion" }))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Delete side chat" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Add to chat" })).toBeVisible();
  });
});
