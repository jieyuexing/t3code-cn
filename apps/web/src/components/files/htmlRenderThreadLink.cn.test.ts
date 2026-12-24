import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  openHtmlRenderThreadLink,
  type HtmlRenderThreadLinkEnv,
  type HtmlRenderThreadShellLike,
} from "./htmlRenderThreadLink.cn";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const LINKED_VM = EnvironmentId.make("linked-vm");
const THREAD_MAIN = ThreadId.make("thread-main");
const THREAD_2 = ThreadId.make("thread-2");
const THREAD_SIDE = ThreadId.make("thread-side");

const makeEnv = (
  overrides: Partial<HtmlRenderThreadLinkEnv> = {},
): HtmlRenderThreadLinkEnv & {
  openThreadInPanel: ReturnType<typeof vi.fn>;
  openLinkedThread: ReturnType<typeof vi.fn>;
  navigateToThread: ReturnType<typeof vi.fn>;
} => {
  const openThreadInPanel = vi.fn();
  const openLinkedThread = vi.fn();
  const navigateToThread = vi.fn();
  return {
    threadRef: scopeThreadRef(ENV_A, THREAD_MAIN),
    primaryEnvironmentId: ENV_A,
    savedEnvironmentIds: new Set([ENV_A]),
    connectedEnvironmentIds: new Set([ENV_A]),
    linkedEnvironments: new Map(),
    readThreadShell: () => null,
    readThreadRefs: () => [],
    openThreadInPanel,
    openLinkedThread,
    navigateToThread,
    ...overrides,
  } as HtmlRenderThreadLinkEnv & {
    openThreadInPanel: ReturnType<typeof vi.fn>;
    openLinkedThread: ReturnType<typeof vi.fn>;
    navigateToThread: ReturnType<typeof vi.fn>;
  };
};

describe("openHtmlRenderThreadLink", () => {
  it("opens same-environment thread links in the right panel on plain click", () => {
    const env = makeEnv();
    const handled = openHtmlRenderThreadLink(
      `t3-thread://v2/${ENV_A}/${THREAD_2}`,
      { metaKey: false, ctrlKey: false },
      env,
    );
    expect(handled).toBe(true);
    expect(env.openThreadInPanel).toHaveBeenCalledWith(
      scopeThreadRef(ENV_A, THREAD_MAIN),
      THREAD_2,
    );
    expect(env.navigateToThread).not.toHaveBeenCalled();
    expect(env.openLinkedThread).not.toHaveBeenCalled();
  });

  it("resolves v1 thread links using threadLinkCandidates against the current environment", () => {
    const decodedId = ThreadId.make("thread-decoded");
    const shell: HtmlRenderThreadShellLike = {
      title: "Decoded",
      lineage: { rootThreadId: decodedId, parentThreadId: null, relationshipToParent: null },
    };
    const env = makeEnv({
      readThreadShell: (ref) =>
        ref.environmentId === ENV_A && ref.threadId === decodedId ? shell : null,
    });
    const handled = openHtmlRenderThreadLink(
      "t3-thread://v1/thread%2Ddecoded",
      { metaKey: false, ctrlKey: false },
      env,
    );
    expect(handled).toBe(true);
    expect(env.openThreadInPanel).toHaveBeenCalledWith(
      scopeThreadRef(ENV_A, THREAD_MAIN),
      decodedId,
    );
  });

  it("navigates the main window on Cmd or Ctrl click", () => {
    const sideShell: HtmlRenderThreadShellLike = {
      title: "Side",
      lineage: {
        rootThreadId: THREAD_MAIN,
        parentThreadId: THREAD_MAIN,
        relationshipToParent: "fork",
        sideChat: true,
      },
    };
    const env = makeEnv({
      readThreadShell: (ref) => (ref.threadId === THREAD_SIDE ? sideShell : null),
    });

    expect(
      openHtmlRenderThreadLink(
        `t3-thread://v2/${ENV_A}/${THREAD_SIDE}`,
        { metaKey: true, ctrlKey: false },
        env,
      ),
    ).toBe(true);
    expect(env.openThreadInPanel).not.toHaveBeenCalled();
    expect(env.navigateToThread).toHaveBeenCalledWith(
      scopeThreadRef(ENV_A, THREAD_SIDE),
      sideShell,
    );

    env.navigateToThread.mockClear();
    expect(
      openHtmlRenderThreadLink(
        `t3-thread://v2/${ENV_A}/${THREAD_2}`,
        { metaKey: false, ctrlKey: true },
        env,
      ),
    ).toBe(true);
    expect(env.navigateToThread).toHaveBeenCalledWith(scopeThreadRef(ENV_A, THREAD_2), null);
  });

  it("is a no-op when clicking the current main thread (or its panel host)", () => {
    const env = makeEnv();
    expect(
      openHtmlRenderThreadLink(
        `t3-thread://v2/${ENV_A}/${THREAD_MAIN}`,
        { metaKey: false, ctrlKey: false },
        env,
      ),
    ).toBe(true);
    expect(env.openThreadInPanel).not.toHaveBeenCalled();
    expect(env.navigateToThread).not.toHaveBeenCalled();

    const sideEnv = makeEnv({
      threadRef: scopeThreadRef(ENV_A, THREAD_SIDE),
      resolveHostRef: () => scopeThreadRef(ENV_A, THREAD_MAIN),
    });
    expect(
      openHtmlRenderThreadLink(
        `t3-thread://v2/${ENV_A}/${THREAD_MAIN}`,
        { metaKey: false, ctrlKey: false },
        sideEnv,
      ),
    ).toBe(true);
    expect(sideEnv.openThreadInPanel).not.toHaveBeenCalled();
    expect(sideEnv.navigateToThread).not.toHaveBeenCalled();
  });

  it("opens linked remote environment threads via openLinkedThreadRead with panel or main intent", () => {
    const linkedShell: HtmlRenderThreadShellLike = {
      title: "Remote Task",
      lineage: { rootThreadId: THREAD_2, parentThreadId: null, relationshipToParent: null },
    };
    const env = makeEnv({
      linkedEnvironments: new Map([[LINKED_VM, "fs-17"]]),
      readThreadShell: (ref) => (ref.environmentId === LINKED_VM ? linkedShell : null),
    });

    expect(
      openHtmlRenderThreadLink(
        `t3-thread://v2/${LINKED_VM}/${THREAD_2}`,
        { metaKey: false, ctrlKey: false },
        env,
      ),
    ).toBe(true);
    expect(env.openLinkedThread).toHaveBeenCalledWith({
      panelRef: scopeThreadRef(ENV_A, THREAD_MAIN),
      target: {
        viaEnvironmentId: ENV_A,
        environmentId: LINKED_VM,
        threadId: THREAD_2,
        label: "fs-17",
        title: "Remote Task",
      },
      intent: "panel",
    });

    env.openLinkedThread.mockClear();
    expect(
      openHtmlRenderThreadLink(
        `t3-thread://v2/${LINKED_VM}/${THREAD_2}`,
        { metaKey: true, ctrlKey: false },
        env,
      ),
    ).toBe(true);
    expect(env.openLinkedThread).toHaveBeenCalledWith({
      panelRef: scopeThreadRef(ENV_A, THREAD_MAIN),
      target: {
        viaEnvironmentId: ENV_A,
        environmentId: LINKED_VM,
        threadId: THREAD_2,
        label: "fs-17",
        title: "Remote Task",
      },
      intent: "main",
    });
  });

  it("falls back to main window navigation for directly connected other environments or when threadRef is absent", () => {
    const otherEnv = makeEnv({
      savedEnvironmentIds: new Set([ENV_A, ENV_B]),
      connectedEnvironmentIds: new Set([ENV_A, ENV_B]),
    });
    expect(
      openHtmlRenderThreadLink(
        `t3-thread://v2/${ENV_B}/${THREAD_2}`,
        { metaKey: false, ctrlKey: false },
        otherEnv,
      ),
    ).toBe(true);
    expect(otherEnv.openThreadInPanel).not.toHaveBeenCalled();
    expect(otherEnv.navigateToThread).toHaveBeenCalledWith(scopeThreadRef(ENV_B, THREAD_2), null);

    const noHostEnv = makeEnv({ threadRef: undefined });
    expect(
      openHtmlRenderThreadLink(
        `t3-thread://v2/${ENV_A}/${THREAD_2}`,
        { metaKey: false, ctrlKey: false },
        noHostEnv,
      ),
    ).toBe(true);
    expect(noHostEnv.navigateToThread).toHaveBeenCalledWith(scopeThreadRef(ENV_A, THREAD_2), null);
  });

  it("blocks malformed t3-thread:// URLs and lets external https:// URLs fall through", () => {
    const env = makeEnv();
    expect(
      openHtmlRenderThreadLink("t3-thread://v2//", { metaKey: true, ctrlKey: false }, env),
    ).toBe(true);
    expect(env.openThreadInPanel).not.toHaveBeenCalled();
    expect(env.navigateToThread).not.toHaveBeenCalled();

    expect(
      openHtmlRenderThreadLink("https://example.com/docs", { metaKey: false, ctrlKey: false }, env),
    ).toBe(false);
    expect(
      openHtmlRenderThreadLink("https://example.com/docs", { metaKey: true, ctrlKey: false }, env),
    ).toBe(false);
  });
});
