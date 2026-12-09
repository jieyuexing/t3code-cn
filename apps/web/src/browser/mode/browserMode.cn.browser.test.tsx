import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { installBrowserModeCommands, toggleBrowserMode } from "./browserMode.cn";

const desktop = vi.hoisted(() => {
  const stub = (): unknown =>
    new Proxy(() => stub(), { get: (_target, key) => (key === "then" ? undefined : stub()) });
  return { bridge: stub() };
});

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));
vi.mock(import("~/components/preview/previewBridge"), async (original) => ({
  ...(await original()),
  previewBridge: desktop.bridge as never,
}));
// Every thread already holds one desktop browser tab, so browser mode only has to maximize it.
vi.mock(import("~/previewStateStore"), async (original) => {
  const actual = await original();
  const withTab = <T extends object>(state: T) => ({ ...state, activeTabId: "tab-1" });
  return {
    ...actual,
    isPreviewSupportedInRuntime: () => true,
    readThreadPreviewState: ((ref: never) => withTab(actual.readThreadPreviewState(ref))) as never,
    useThreadPreviewState: ((ref: never) => withTab(actual.useThreadPreviewState(ref))) as never,
  };
});
vi.mock(import("~/components/preview/usePreviewSession"), async (original) => ({
  ...(await original()),
  usePreviewSession: () => {},
}));

async function openApp(threadIds: ReadonlyArray<string>) {
  await page.viewport(1600, 1000);
  await using stack = new AsyncDisposableStack();
  const threads = threadIds.map((id) => threadWithHistory(id, 1));
  stack.use(installFakeEnvironment(threads, { acceptCommands: true }));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threads[0]!.id}`] }),
  );
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  let uninstall = installBrowserModeCommands(router);
  stack.defer(() => uninstall());
  await expect.element(page.getByText(`Answer 0 for ${threadIds[0]}.`)).toBeVisible();
  // A restart forgets everything in memory; only what was persisted comes back.
  const restart = () => {
    uninstall();
    uninstall = installBrowserModeCommands(router);
  };
  return { app: stack.move(), router, restart };
}

const maximized = (threadId: string) =>
  selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    scopeThreadRef(ENVIRONMENT_ID, threadId as never),
  ).maximized === true;

async function switchThread(threadId: string) {
  await userEvent.click(page.getByText(`Thread ${threadId}`, { exact: true }));
  await expect.element(page.getByText(`Answer 0 for ${threadId}.`)).toBeVisible();
}

it("leaving a thread in browser mode restores its panel, and the next thread keeps its own layout", async () => {
  const { app, router, restart } = await openApp(["mode-a", "mode-b"]);
  await using _app = app;

  await toggleBrowserMode(router);
  expect(maximized("mode-a")).toBe(true);
  restart();

  await switchThread("mode-b");
  expect(maximized("mode-b")).toBe(false);
  expect(maximized("mode-a")).toBe(false);

  await switchThread("mode-a");
  expect(maximized("mode-a")).toBe(false);
});

it("a panel the user maximized by hand stays maximized across thread switches", async () => {
  const { app, router } = await openApp(["hand-a", "hand-b"]);
  await using _app = app;
  await toggleBrowserMode(router);
  await toggleBrowserMode(router);
  expect(maximized("hand-a")).toBe(false);
  useRightPanelStore
    .getState()
    .setMaximized(scopeThreadRef(ENVIRONMENT_ID, "hand-a" as never), true);

  await switchThread("hand-b");
  await switchThread("hand-a");
  expect(maximized("hand-a")).toBe(true);
});
