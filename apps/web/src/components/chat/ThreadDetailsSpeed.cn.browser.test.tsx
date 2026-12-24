// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  hasShell: true,
  threadState: null as unknown as Atom.Writable<AsyncResult.AsyncResult<EnvironmentThreadState>>,
}));

vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useQuietThreadShell: ((ref: ScopedThreadRef | null) =>
    ref !== null && state.hasShell
      ? {
          id: ref.threadId,
          environmentId: ref.environmentId,
          projectId: "project-test",
        }
      : null) as never,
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
import { ThreadDetailsSpeed } from "./ThreadDetailsSpeed.cn";

const THREAD_REF: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment-test"),
  threadId: ThreadId.make("thread-test"),
};
const BASE_MS = Date.parse("2026-12-03T08:00:00.000Z");

function setup(
  options: {
    readonly hasShell?: boolean;
    readonly providerTurns?: OrchestrationV2ThreadProjection["providerTurns"];
  } = {},
) {
  state.hasShell = options.hasShell ?? true;
  const registry = AtomRegistry.make();
  registry.set(
    state.threadState,
    AsyncResult.success({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some({
        ...makeThreadProjectionFixture(),
        providerTurns: options.providerTurns ?? [],
      }),
    }),
  );
  return {
    registry,
    [Symbol.dispose]: () => registry.dispose(),
  };
}

describe("ThreadDetailsSpeed", () => {
  it("renders nothing when the thread has no shell or no valid completed turns", async () => {
    using noShell = setup({ hasShell: false });
    await using emptyShellScreen = await render(
      <RegistryContext value={noShell.registry}>
        <ThreadDetailsSpeed threadRef={THREAD_REF} />
      </RegistryContext>,
    );
    expect(emptyShellScreen.container.textContent).toBe("");
    expect(emptyShellScreen.container.querySelector("[data-thread-details-block]")).toBeNull();

    using noTurns = setup({ hasShell: true, providerTurns: [] });
    await using emptyTurnsScreen = await render(
      <RegistryContext value={noTurns.registry}>
        <ThreadDetailsSpeed threadRef={THREAD_REF} />
      </RegistryContext>,
    );
    expect(emptyTurnsScreen.container.textContent).toBe("");
    expect(emptyTurnsScreen.container.querySelector("[data-thread-details-block]")).toBeNull();
  });

  it("renders the latest turn speed, links to /usage, and summarizes multi-turn weighted average in tooltip", async () => {
    using fixture = setup({
      providerTurns: [
        {
          id: ProviderTurnId.make("turn-1"),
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
            hasSubagents: false,
          },
        },
        {
          id: ProviderTurnId.make("turn-2"),
          providerThreadId: ProviderThreadId.make("provider-thread-1"),
          nodeId: NodeId.make("node-2"),
          runAttemptId: RunAttemptId.make("attempt-2"),
          nativeTurnRef: null,
          ordinal: 2,
          status: "completed",
          startedAt: DateTime.makeUnsafe(BASE_MS + 20_000),
          completedAt: DateTime.makeUnsafe(BASE_MS + 25_000),
          model: "claude-opus-5-5",
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            inputTokens: 800,
            outputTokens: 590,
            reasoningTokens: 90,
            hasSubagents: false,
          },
        },
      ],
    });

    await using screen = await render(
      <RegistryContext value={fixture.registry}>
        <ThreadDetailsSpeed threadRef={THREAD_REF} />
      </RegistryContext>,
    );

    const link = screen.getByRole("link", { name: /Output speed/ });
    await expect.element(link).toBeVisible();
    await expect.element(link).toHaveAttribute("href", "/usage");
    expect(screen.container.textContent).toContain("118 tok/s");

    await userEvent.hover(link);
    await expect.element(page.getByText("Latest turn: 118 tok/s", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("590 output tokens (incl. 90 thinking) · 5s", { exact: true }))
      .toBeVisible();
    await expect
      .element(
        page.getByText("Thread average: 82.7 tok/s (2 turns, 1,241 tokens / 15s)", { exact: true }),
      )
      .toBeVisible();
    await expect
      .element(
        page.getByText("Measured across each full turn (including thinking and tool waits)", {
          exact: true,
        }),
      )
      .toBeVisible();
  });
});
