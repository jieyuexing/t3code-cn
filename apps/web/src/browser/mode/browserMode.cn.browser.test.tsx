await vi.hoisted(() => import("../../../test/connectedEnvironment.cn"));

import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import { applyPreviewServerSnapshot, clearThreadPreviewState } from "~/previewStateStore";
import { render, stubGlobal } from "../../../test/render";
import { installBrowserModeCommands, toggleBrowserMode } from "./browserMode.cn";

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

  for (const thread of threads) {
    const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
    applyPreviewServerSnapshot(ref, {
      threadId: thread.id,
      tabId: "tab-1",
      runtime: "desktop",
      navStatus: { _tag: "Success", url: "https://example.com/", title: "Example" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-07-13T00:00:00.000Z",
    });
    stack.defer(() => clearThreadPreviewState(ref));
  }
  // A restart forgets everything in memory; only what was persisted comes back.
  const restart = () => {
    uninstall();
    uninstall = installBrowserModeCommands(router);
  };
  return { app: stack.move(), router, restart };
}

async function toggleDesktopBrowser(router: ReturnType<typeof getRouter>) {
  using _desktop = stubGlobal("desktopBridge", {
    preview: {},
    getWindowZoomFactor: () => 1,
    onMenuAction: () => () => {},
    getLocalEnvironmentBootstraps: () => [],
    getLocalEnvironmentEnabled: () => true,
  });
  await toggleBrowserMode(router);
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

  await toggleDesktopBrowser(router);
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
  await toggleDesktopBrowser(router);
  await toggleDesktopBrowser(router);
  expect(maximized("hand-a")).toBe(false);
  useRightPanelStore
    .getState()
    .setMaximized(scopeThreadRef(ENVIRONMENT_ID, "hand-a" as never), true);

  await switchThread("hand-b");
  await switchThread("hand-a");
  expect(maximized("hand-a")).toBe(true);
});
