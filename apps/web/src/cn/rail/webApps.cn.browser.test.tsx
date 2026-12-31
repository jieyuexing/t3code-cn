// A desktop app, so the primary environment's server tabs are drawn natively, as installed.
const desktop = await vi.hoisted(async () => {
  await import("../../../test/connectedEnvironment.cn");
  const stateListeners = new Set<(tabId: string, state: DesktopPreviewTabState) => void>();
  const calls = {
    emitState: (tabId: string, state: DesktopPreviewTabState) => {
      for (const listener of stateListeners) listener(tabId, state);
    },
    canSleep: vi.fn<(tabId: string, url: string, webContentsId: number) => Promise<boolean>>(),
    navigate: [] as Array<[string, string]>,
    external: [] as string[],
    /** The setting that turns this computer's own environment off, leaving only remote ones. */
    localEnabled: true,
    serverBrowserOnly: false,
  };
  /** Answers every bridge call the test does not care about. */
  const quiet = (known: Record<string, unknown>) =>
    new Proxy(known, {
      get: (target, name) => {
        if (name in target || name === "then") return target[name as string];
        return String(name).startsWith("on") ? () => () => {} : () => Promise.resolve(null);
      },
    });
  // The app spreads the preview bridge into its own, so its members have to be real properties.
  const previewMembers = (
    "setForwardedShortcuts createTab closeTab registerWebview goBack goForward refresh " +
    "stopLoading zoomIn zoomOut resetZoom setZoomFactor hardReload setColorScheme " +
    "setAudioMuted findInPage stopFindInPage setShown setCaptureDrawn getPreviewConfig " +
    "onTunnelAccessRequest onPortForwards listPortForwards setAnnotationTheme " +
    "setAnnotationSendEnabled cancelPickElement onStateChange onPointerEvent onOpenLink " +
    "onFindResult"
  ).split(" ");
  window.desktopBridge = quiet({
    preview: {
      ...Object.fromEntries(
        previewMembers.map((name) => [
          name,
          name.startsWith("on") ? () => () => {} : () => Promise.resolve(null),
        ]),
      ),
      onStateChange: (listener: (tabId: string, state: DesktopPreviewTabState) => void) => {
        stateListeners.add(listener);
        return () => {
          stateListeners.delete(listener);
        };
      },
      canSleepWorkspaceTab: calls.canSleep,
      getPreviewConfig: async (_environmentId: string, profileId: string) => ({
        partition: `persist:fixture-${profileId}`,
        webPreferences: "contextIsolation=yes",
        preloadUrl: null,
      }),
      annotationVoice: quiet({}),
      pictureInPicture: quiet({}),
      recording: quiet({}),
      navigate: async (tabId: string, url: string) => void calls.navigate.push([tabId, url]),
    },
    cliCommand: quiet({}),
    webLinks: quiet({}),
    appActivation: quiet({}),
    // Optional macOS features the app skips when the bridge has none.
    appleSpeech: undefined,
    haken: undefined,
    probeRemoteEditors: () => Promise.resolve([]),
    getWindowZoomFactor: () => 1,
    getSystemLocale: () => "en-US",
    setConnectionCatalog: () => Promise.resolve(true),
    getLocalEnvironmentEnabled: () => calls.localEnabled,
    getLocalEnvironmentBootstraps: () => [
      {
        id: "primary",
        label: "Local",
        httpBaseUrl: window.location.origin,
        wsBaseUrl: window.location.origin.replace("http", "ws"),
      },
    ],
    openExternal: async (url: string) => {
      calls.external.push(url);
      return true;
    },
  }) as unknown as NonNullable<typeof window.desktopBridge>;
  return calls;
});

import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DesktopPreviewTabState } from "@t3tools/contracts/ipc";
import type { DesktopHakenBridge } from "@t3tools/contracts/hakenDesktop.cn";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import { setLocale } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// The streamed fixtures have no eligible local workspace owner. Keep the existing
// primary-server stream harness and its access/control assertions.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- 覆盖渲染原生工作区和服务端页面的两条客户端入口，不启动第二个环境
vi.mock(import("~/state/primaryEnvironment"), async (original) => {
  const actual = await original();
  const Atom = await import("effect/reactivity/Atom");
  return {
    ...actual,
    localEnvironmentIdAtom: Atom.make((get) =>
      desktop.serverBrowserOnly ? null : get(actual.localEnvironmentIdAtom),
    ),
  };
});

import { acquireBrowserSurfaceActivity } from "~/browser/browserSurfaceStore";
import { startBrowserWorkspace } from "~/browser/workspace/browserWorkspace.cn";
import { browserWorkspaceRef } from "~/browser/workspace/browserWorkspaceOwner.cn";
import {
  BROWSER_WORKSPACE_STORAGE,
  restoreBrowserWorkspaces,
  useBrowserWorkspaceStore,
} from "~/browser/workspace/browserWorkspaceStore.cn";
import { useBrowserBookmarksStore } from "~/browser/bookmarks/bookmarksStore.cn";
import type { BrowserBookmark } from "~/browser/bookmarks/bookmarkLogic.cn";
import { useCompanionStore } from "~/browser/companion/companionStore.cn";
import { usePinnedBrowserStore } from "~/browser/pin/pinnedBrowserStore.cn";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import "~/index.css";
import { environmentCatalog } from "~/connection/catalog";
import {
  applyPreviewServerSnapshot,
  clearThreadPreviewState,
  readThreadPreviewState,
  previewThreadRefsAtom,
} from "~/previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  environmentSession,
  readEnvironmentScope,
  readEnvironmentScopeDenied,
} from "~/state/session";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
import { act, stubGlobal } from "../../../test/render";
import { useWebAppStore } from "./webAppStore.cn";

const JIRA_HOST = "jira.example.test";

const issue = (key: string, title: string) => ({
  tracker: "jira",
  host: JIRA_HOST,
  scope: "DEMO",
  key,
  displayKey: key,
  title,
  url: `https://${JIRA_HOST}/browse/${key}`,
  state: { category: "open", name: "In progress" },
  author: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  commentCount: 0,
  assignees: [],
  labels: [],
  projectId: PROJECT_ID,
  projectTitle: "render",
});

const site = (id: string, title: string, url: string, profileId?: string): BrowserBookmark => ({
  id,
  title,
  url,
  hosts: [new URL(url).hostname],
  pinToSidebar: true,
  ...(profileId === undefined ? {} : { profileId }),
});

/** The app on fictional data: a bookmarks endpoint, an issue list and a tab opener. */
async function openWorkspace(
  threadIds: ReadonlyArray<string>,
  saved: Array<BrowserBookmark>,
  /** Headless tabs stream from the server instead of being drawn by this desktop. */
  {
    headless = false,
    holding = false,
    serverBrowser = true,
    legacy,
  }: {
    headless?: boolean;
    holding?: boolean;
    serverBrowser?: boolean;
    legacy?: boolean;
  } = {},
) {
  await page.viewport(1500, 900);
  await using stack = new AsyncDisposableStack();
  desktop.serverBrowserOnly = legacy ?? headless;
  appAtomRegistry.refresh(localEnvironmentIdAtom);
  stack.defer(() => {
    desktop.serverBrowserOnly = false;
    appAtomRegistry.refresh(localEnvironmentIdAtom);
  });
  stack.defer(startBrowserWorkspace());
  stack.defer(() => {
    clearThreadPreviewState(workspaceRef);
    useRightPanelStore.getState().removeThread(workspaceRef);
    useBrowserWorkspaceStore.setState({ environments: {} });
  });
  // One linked issue is what makes the fake server say it can read issues.
  const linked = {
    tracker: IssueTrackerKind.make("jira"),
    host: JIRA_HOST,
    scope: "DEMO",
    key: "DEMO-1",
    projectId: PROJECT_ID,
    url: `https://${JIRA_HOST}/browse/DEMO-1`,
    source: "manual" as const,
    linkedAt: "2026-01-01T00:00:00.000Z",
    displayKey: "DEMO-1",
    title: "Fictional ticket one",
  };
  stack.use(
    installFakeEnvironment(
      threadIds.map((id, index) => ({
        ...threadWithHistory(id, 1),
        ...(index === 0 ? { issues: [linked] } : {}),
      })),
      { acceptCommands: true, serverBrowser },
    ),
  );
  let bookmarks = saved;
  /** While `holding`, bookmark requests wait here for the test to answer them, oldest first. */
  const server = {
    holding,
    held: [] as Array<{ readonly method: string; readonly reply: (status?: number) => void }>,
    replaceItems: (items: Array<BrowserBookmark>) => void (bookmarks = items),
  };
  const environmentFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if (!url.pathname.endsWith("/browser/bookmarks")) return environmentFetch(input, init);
    const status = server.holding
      ? await new Promise<number>((resolve) =>
          server.held.push({
            method: init?.method ?? "GET",
            reply: (answer = 200) => resolve(answer),
          }),
        )
      : 200;
    if (status !== 200) return new Response("{}", { status });
    if (init?.method === "PUT") {
      bookmarks = (JSON.parse(String(init.body)) as { items: BrowserBookmark[] }).items;
    }
    return new Response(JSON.stringify({ version: 1, items: bookmarks }), {
      headers: { "content-type": "application/json" },
    });
  };
  stack.defer(() => {
    globalThis.fetch = environmentFetch;
  });
  let issueReads = 0;
  stack.use(
    answerRpc(WS_METHODS.issuesList, () => {
      issueReads += 1;
      return Effect.succeed({
        viewers: {},
        trackers: [
          {
            tracker: "jira",
            host: JIRA_HOST,
            projectCount: 1,
            capabilities: null,
            configured: true,
            detail: null,
          },
        ],
        entries: [issue("DEMO-1", "Fictional ticket one"), issue("DEMO-2", "Fictional ticket two")],
        errors: [],
        nextCursors: {},
      });
    }),
  );
  const opened: Array<{
    environmentId: string;
    threadId: string;
    url: string | undefined;
    profileId: string | undefined;
  }> = [];
  stack.use(
    answerRpc(WS_METHODS.previewOpen, (input: never, environmentId) => {
      const request = input as { threadId: string; url?: string; profileId?: string };
      opened.push({
        environmentId,
        threadId: request.threadId,
        url: request.url,
        profileId: request.profileId,
      });
      return Effect.succeed({
        threadId: request.threadId,
        tabId: `tab-${opened.length}`,
        runtime: "server",
        ...(headless ? { headless: true } : {}),
        ...(request.profileId === undefined ? {} : { profileId: request.profileId }),
        navStatus:
          request.url === undefined
            ? { _tag: "Idle" }
            : { _tag: "Success", url: request.url, title: new URL(request.url).hostname },
        canGoBack: false,
        canGoForward: false,
        updatedAt: "2026-07-13T00:00:00.000Z",
      });
    }),
  );
  stack.defer(() => {
    for (const id of threadIds) {
      const ref = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(id));
      clearThreadPreviewState(ref);
      useRightPanelStore.getState().removeThread(ref);
    }
    useBrowserBookmarksStore.getState().resetForTest();
    useWebAppStore.getState().resetForTest();
    useCompanionStore.getState().resetForTest();
  });
  const { router } = stack.use(await openApp(`/${ENVIRONMENT_ID}/${threadIds[0]}`));
  await expect.element(page.getByText(`Answer 0 for ${threadIds[0]}.`)).toBeVisible();
  return {
    app: stack.move(),
    router,
    opened,
    server,
    bookmarks: () => bookmarks,
    issueReads: () => issueReads,
  };
}

const refOf = (threadId: string) => scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(threadId));

const panelOf = (threadId: string) =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refOf(threadId));

const workspaceRef = browserWorkspaceRef(ENVIRONMENT_ID);
const workspacePanel = () =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, workspaceRef);
const workspaceTabs = () => Object.values(readThreadPreviewState(workspaceRef).sessions);
const workspaceActive = () => workspacePanel().activeSurfaceId?.slice("browser:".length);
const workspaceGuest = (tabId: string) =>
  document.querySelector(
    `[data-electron-browser-host] webview[data-preview-server-tab="${tabId}"]`,
  );

const railApps = () =>
  [...document.querySelectorAll("[data-rail-web-apps] button")].map((button) =>
    button.getAttribute("aria-label"),
  );

const appButton = async (label: string) => {
  const selector = `[data-rail-web-apps] button[aria-label="${label}"]`;
  await vi.waitFor(() => expect(document.querySelector(selector)).not.toBeNull());
  return page.elementLocator(document.querySelector(selector)!);
};

function enableHaken({ desktopPreview = true } = {}) {
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  const bridge = window.desktopBridge!;
  const haken: DesktopHakenBridge = {
    getMeetingStatus: async () => ({ ok: true, active: false }),
    listMeetings: async () => ({ ok: true, items: [], limit: 20, offset: 0, hasMore: false }),
    getMeeting: async () => ({ ok: false, code: "not_found", message: "none" }),
    translate: async () => ({ ok: false, code: "study_no_result", message: "none" }),
    openNative: async () => ({ ok: false, code: "open_failed", message: "failed" }),
  };
  window.desktopBridge = Object.assign(Object.create(bridge) as typeof bridge, {
    haken,
    preview: desktopPreview ? bridge.preview : undefined,
  });
  return {
    [Symbol.dispose]: () => {
      window.desktopBridge = bridge;
      platform.mockRestore();
    },
  };
}

it("keeps Meetings after sortable apps and opens it from More apps", async () => {
  using _haken = enableHaken();
  const workspace = await openWorkspace(
    ["meetings-a"],
    [
      site("a", "Mail", "https://mail.example.test/"),
      site("b", "Docs", "https://docs.example.test/"),
    ],
  );
  await using _app = workspace.app;
  await vi.waitFor(() => expect(railApps()).toEqual(["Mail", "Docs", "Jira", "Meetings"]));
  expect(page.getByRole("button", { name: "Meetings", exact: true }).elements()).toHaveLength(1);
  await userEvent.dragAndDrop(await appButton("Jira"), await appButton("Docs"), { steps: 8 });
  await vi.waitFor(() => expect(railApps()).toEqual(["Mail", "Jira", "Docs", "Meetings"]));
  await userEvent.dragAndDrop(await appButton("Docs"), await appButton("Mail"), { steps: 8 });
  await vi.waitFor(() => expect(railApps()).toEqual(["Docs", "Mail", "Jira", "Meetings"]));
  expect(workspace.bookmarks().map((bookmark) => bookmark.id)).toEqual(["b", "a"]);

  await page.viewport(1500, 460);
  const more = page.getByRole("button", { name: "More apps" });
  await expect.element(more).toBeVisible();
  expect(railApps()).not.toContain("Meetings");
  await userEvent.click(more);
  await userEvent.click(page.getByRole("button", { name: "Meetings", exact: true }));
  await expect.element(page.getByRole("heading", { name: "Meetings", level: 1 })).toBeVisible();
  expect(workspace.router.state.location.pathname).toBe("/meetings");
  expect(workspace.opened).toEqual([]);
});

it("remembers the Meetings pin and opens it without a browser or loaded bookmarks", async () => {
  using _haken = enableHaken({ desktopPreview: false });
  const storageKey = "t3code-cn:web-apps:v1";
  const store = useWebAppStore;
  const reloadFromStorage = async (stored: string) => {
    store.getState().resetForTest();
    localStorage.setItem(storageKey, stored);
    await store.persist.rehydrate();
  };
  await reloadFromStorage(JSON.stringify({ state: { jiraPinned: true }, version: 1 }));
  const workspace = await openWorkspace(["meetings-no-browser"], [], {
    serverBrowser: false,
    holding: true,
  });
  await using _app = workspace.app;
  const meetings = page.getByRole("button", { name: "Meetings", exact: true });
  const add = page.getByRole("button", { name: "Add apps" });
  await expect.element(await appButton("Jira")).toHaveAttribute("aria-disabled", "true");
  const pinned = await appButton("Meetings");
  await expect.element(pinned).not.toHaveAttribute("aria-disabled");
  await userEvent.click(pinned, { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "Unpin" }));
  await expect.element(meetings).not.toBeInTheDocument();
  await reloadFromStorage(localStorage.getItem(storageKey)!);

  await userEvent.click(add);
  const pin = page.getByRole("checkbox", { name: "Meetings" });
  await expect.element(pin).not.toBeChecked();
  await userEvent.click(pin);
  await reloadFromStorage(localStorage.getItem(storageKey)!);
  await expect.element(pin).toBeChecked();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(await appButton("Meetings"));
  await expect.element(page.getByRole("heading", { name: "Meetings", level: 1 })).toBeVisible();
  expect(workspace.router.state.location.pathname).toBe("/meetings");
  expect(workspace.opened).toEqual([]);
});

async function captureWorkspace(name: string) {
  const dir = import.meta.env.VITE_BROWSER_WORKSPACE_EVIDENCE;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png` });
}

it("keeps fixed web apps and ordinary tabs across chats, collapse and restore", async () => {
  const mailUrl = "https://mail.example.com/inbox";
  const docsUrl = "https://docs.example.com/docs";
  const workspace = await openWorkspace(
    ["apps-a", "apps-b"],
    [site("mail", "Mail", mailUrl), site("docs", "Docs", docsUrl)],
  );
  await using _app = workspace.app;
  const mail = (await appButton("Mail")).element() as HTMLButtonElement;
  mail.click();
  mail.click();
  await vi.waitFor(() => expect(workspaceTabs()).toHaveLength(1));
  const mailTab = workspaceTabs()[0]!.tabId;
  await vi.waitFor(() => expect(workspaceGuest(mailTab)).not.toBeNull());
  const guest = workspaceGuest(mailTab);
  const subpage = `${mailUrl}/messages`;
  const guestState = {
    tabId: previewRuntimeTabId(workspaceRef, null, mailTab),
    webContentsId: 42,
    navStatus: { kind: "Success", url: subpage, title: "Messages" },
    canGoBack: true,
    canGoForward: false,
    audioMuted: false,
    audible: false,
    capturing: false,
    controller: "none",
    pictureInPicture: false,
    colorScheme: "system",
    zoomFactor: 1,
    viewerSize: null,
    updatedAt: "2099-01-01T00:00:00.000Z",
  } satisfies DesktopPreviewTabState;
  desktop.emitState(guestState.tabId, guestState);
  await userEvent.click(await appButton("Jira"));
  await expect.element(page.getByText("Fictional ticket one")).toBeVisible();
  const jiraTab = workspaceActive();
  expect(jiraTab).not.toBe(mailTab);
  await userEvent.click(await appButton("Mail"));
  expect(workspaceActive()).toBe(mailTab);
  await userEvent.click(await appButton("Mail"));
  expect(workspacePanel().isOpen).toBe(false);
  await userEvent.click(page.getByText("Thread apps-b", { exact: true }));
  await expect.element(page.getByText("Answer 0 for apps-b.")).toBeVisible();
  await userEvent.click(await appButton("Mail"));
  expect(workspaceActive()).toBe(mailTab);
  expect(workspaceGuest(mailTab)).toBe(guest);
  await captureWorkspace("01-workspace-in-second-chat");

  const addSurface = page.getByRole("button", { name: "Add panel surface" });
  await userEvent.click(addSurface);
  await userEvent.click(page.getByRole("menuitem", { name: "New browser tab for this chat" }));
  await vi.waitFor(() => expect(panelOf("apps-b").activeSurfaceId).toBe("browser:tab-1"));
  expect(workspacePanel().isOpen).toBe(false);
  expect(workspaceGuest(mailTab)).toBe(guest);
  expect(workspace.opened.map((tab) => tab.threadId)).toEqual(["apps-b"]);
  await userEvent.click(await appButton("Mail"));
  expect(workspaceActive()).toBe(mailTab);
  expect(workspaceGuest(mailTab)).toBe(guest);
  useRightPanelStore.getState().removeThread(refOf("apps-a"));
  clearThreadPreviewState(refOf("apps-a"));
  expect(workspaceGuest(mailTab)).toBe(guest);

  const add = document.querySelector<HTMLButtonElement>("[data-browser-new-tab]")!;
  add.click();
  await vi.waitFor(() => expect(workspaceTabs()).toHaveLength(3));
  const ordinaryTab = workspaceActive()!;
  expect(ordinaryTab).not.toBe(mailTab);
  const ordinaryButton = page.elementLocator(
    document.querySelector("[data-right-panel-tab-list] [data-active-tab=true]")!,
  );
  await userEvent.click(ordinaryButton, { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "Pin browser tab", exact: true }));
  const pinned = page.elementLocator(document.querySelector("[data-pinned-browser-tab] button")!);
  await expect.element(pinned).toHaveAttribute("aria-label", "Browser");
  await captureWorkspace("02-pinned-tab");
  await userEvent.click(pinned, { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "Unpin browser tab", exact: true }));

  await userEvent.click(await appButton("Mail"), { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "Keep tab running" }));
  expect(workspace.opened.map((tab) => tab.threadId)).toEqual(["apps-b"]);
  expect(panelOf("apps-a").surfaces).toEqual([]);
  expect(panelOf("apps-b").surfaces.map((surface) => surface.id)).toEqual(["browser:tab-1"]);
  expect([...appAtomRegistry.get(previewThreadRefsAtom).values()]).not.toContainEqual(workspaceRef);

  desktop.emitState(guestState.tabId, {
    ...guestState,
    navStatus: { kind: "Success", url: `${mailUrl}/login?token=fixture`, title: "Sign in" },
  });
  guest!.dispatchEvent(new Event("render-process-gone"));
  await vi.waitFor(() => expect(workspaceGuest(mailTab)?.getAttribute("src")).toBe(subpage));
  expect(workspaceGuest(mailTab)).not.toBe(guest);

  await userEvent.click(await appButton("Docs"));
  await vi.waitFor(() => expect(workspaceTabs()).toHaveLength(4));
  const docTab = workspaceActive();
  await userEvent.click(page.getByRole("button", { name: "Close docs.example.com", exact: true }));
  await vi.waitFor(() => expect(workspaceTabs().some((tab) => tab.tabId === docTab)).toBe(false));
  const restored = restoreBrowserWorkspaces(localStorage.getItem(BROWSER_WORKSPACE_STORAGE));
  expect(
    restored[ENVIRONMENT_ID]?.tabs.map((tab) => [tab.id, tab.url, tab.loaded, tab.keepRunning]),
  ).toEqual([
    [mailTab, subpage, false, true],
    [jiraTab, null, false, false],
  ]);
  useRightPanelStore.getState().removeThread(workspaceRef);
  clearThreadPreviewState(workspaceRef);
  useBrowserWorkspaceStore.setState({ environments: restored });
  await vi.waitFor(() => expect(workspaceGuest(mailTab)).toBeNull());
  await userEvent.click(await appButton("Mail"));
  await vi.waitFor(() => expect(workspaceGuest(mailTab)).not.toBeNull());
  expect(workspaceActive()).toBe(mailTab);
  expect(workspaceGuest(mailTab)?.getAttribute("src")).toBe(subpage);
  expect(workspaceTabs().map((tab) => tab.tabId)).toEqual([mailTab, jiraTab]);
  expect(workspaceGuest(jiraTab!)).toBeNull();
  await captureWorkspace("03-restored-subpage");
});

it("ignores obsolete sleep confirmations and still sleeps an unchanged hidden guest", async () => {
  const safeUrl = "https://mail.example.com/inbox/messages";
  const sensitiveUrl = "https://mail.example.com/auth/callback?state=fixture";
  const workspace = await openWorkspace(["idle-a"], [site("mail", "Mail", safeUrl)]);
  await using _app = workspace.app;
  const clocks: Pick<Window, "setInterval" | "clearInterval"> = window;
  const startInterval = clocks.setInterval.bind(clocks);
  const stopInterval = clocks.clearInterval.bind(clocks);
  let idleTimer: { id: number; tick: () => void } | undefined;
  const start = vi.spyOn(clocks, "setInterval").mockImplementation((handler, delay, ...args) => {
    if (delay !== 15 * 60_000 || typeof handler !== "function")
      return startInterval(handler, delay, ...args);
    const id = startInterval(handler, delay);
    idleTimer = {
      id,
      tick: () => {
        handler(...args);
      },
    };
    return id;
  });
  const stop = vi.spyOn(clocks, "clearInterval").mockImplementation((id) => {
    if (idleTimer?.id === id) idleTimer = undefined;
    stopInterval(id);
  });
  using _timer = {
    [Symbol.dispose]() {
      start.mockRestore();
      stop.mockRestore();
    },
  };
  const mail = (await appButton("Mail")).element() as HTMLButtonElement;
  await userEvent.click(mail);
  const tabId = workspaceActive()!;
  await vi.waitFor(() => expect(workspaceGuest(tabId)).not.toBeNull());
  const guest = workspaceGuest(tabId)!;
  const runtimeTabId = previewRuntimeTabId(workspaceRef, null, tabId);
  let webContentsId = 42;
  let actualUrl = safeUrl;
  let loading = false;
  Object.assign(guest, {
    getWebContentsId: () => webContentsId,
    getURL: () => actualUrl,
    isLoading: () => loading,
  });
  const report = (url = actualUrl) =>
    desktop.emitState(runtimeTabId, {
      tabId: runtimeTabId,
      webContentsId,
      navStatus: { kind: "Success", url, title: "Mail" },
      canGoBack: false,
      canGoForward: false,
      audioMuted: false,
      audible: false,
      capturing: false,
      controller: "none",
      pictureInPicture: false,
      colorScheme: "system",
      zoomFactor: 1,
      viewerSize: null,
      updatedAt: "2099-01-01T00:00:00.000Z",
    });
  await act(() => report());
  using _bridge = { [Symbol.dispose]: () => desktop.canSleep.mockReset() };
  desktop.canSleep.mockReset();
  async function collapse() {
    await act(() => mail.click());
    expect(workspacePanel().isOpen).toBe(false);
    await vi.waitFor(() => expect(idleTimer).toBeDefined());
  }
  await collapse();

  async function permission() {
    const result = Promise.withResolvers<boolean>();
    desktop.canSleep.mockReturnValueOnce(result.promise);
    const calls = desktop.canSleep.mock.calls.length;
    await act(() => idleTimer?.tick());
    expect(desktop.canSleep).toHaveBeenCalledTimes(calls + 1);
    expect(desktop.canSleep).toHaveBeenLastCalledWith(runtimeTabId, safeUrl, webContentsId);
    return () => act(() => result.resolve(true));
  }

  const beforeAuth = await permission();
  actualUrl = sensitiveUrl;
  await act(() => report());
  await beforeAuth();
  expect(workspaceGuest(tabId)).toBe(guest);
  const nav = readThreadPreviewState(workspaceRef).desktopByTabId[tabId]?.navStatus;
  expect(nav).toMatchObject({ url: sensitiveUrl });
  expect(localStorage.getItem(BROWSER_WORKSPACE_STORAGE)).not.toContain(sensitiveUrl);
  actualUrl = safeUrl;
  await act(() => report());

  const beforeReload = await permission();
  await act(() => guest.dispatchEvent(new Event("did-start-navigation")));
  await beforeReload();
  expect(workspaceGuest(tabId)).toBe(guest);

  const beforeRoundTrip = await permission();
  await act(() => {
    report(sensitiveUrl);
    report(safeUrl);
  });
  await beforeRoundTrip();
  expect(workspaceGuest(tabId)).toBe(guest);

  const beforeLoad = await permission();
  loading = true;
  await beforeLoad();
  loading = false;
  expect(workspaceGuest(tabId)).toBe(guest);

  const beforeUnreportedNavigation = await permission();
  actualUrl = sensitiveUrl;
  await beforeUnreportedNavigation();
  actualUrl = safeUrl;
  expect(workspaceGuest(tabId)).toBe(guest);

  const beforeReplacement = await permission();
  webContentsId = 43;
  await beforeReplacement();
  await act(() => report());
  expect(workspaceGuest(tabId)).toBe(guest);

  const beforeCapture = await permission();
  await act(() => acquireBrowserSurfaceActivity(runtimeTabId)());
  await beforeCapture();
  expect(workspaceGuest(tabId)).toBe(guest);

  const beforeShowing = await permission();
  await act(() => idleTimer?.tick());
  expect(desktop.canSleep.mock.calls).toHaveLength(8);
  await act(() => mail.click());
  expect(workspacePanel().isOpen).toBe(true);
  await collapse();
  const afterShowing = await permission();
  await beforeShowing();
  expect(workspaceGuest(tabId)).toBe(guest);
  await afterShowing();
  expect(workspaceGuest(tabId)).toBeNull();
  expect(workspaceTabs().map((tab) => tab.tabId)).toEqual([tabId]);

  await act(() => mail.click());
  await vi.waitFor(() => expect(workspaceGuest(tabId)).not.toBeNull());
  expect(workspaceGuest(tabId)).not.toBe(guest);
  expect(workspaceGuest(tabId)?.getAttribute("src")).toBe(safeUrl);
  const close = page.getByRole("button", { name: "Close mail.example.com" }).element();
  await act(() => (close as HTMLButtonElement).click());
  expect(
    restoreBrowserWorkspaces(localStorage.getItem(BROWSER_WORKSPACE_STORAGE))[ENVIRONMENT_ID],
  ).toBeUndefined();
});

it("discards a workspace after authorization is revoked", async () => {
  const workspace = await openWorkspace(
    ["revocation"],
    [site("mail", "Mail", "https://mail.example.com/inbox")],
  );
  await using _app = workspace.app;
  await userEvent.click(await appButton("Mail"));
  await vi.waitFor(() => expect(workspaceGuest(workspaceActive()!)).not.toBeNull());
  const originalTab = workspaceActive()!;
  const environmentFetch = globalThis.fetch;
  let revoked = true;
  globalThis.fetch = async (input, init) => {
    const response = await environmentFetch(input, init);
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if (!revoked || !url.pathname.endsWith("/api/auth/session")) return response;
    const session = (await response.json()) as { scopes: ReadonlyArray<string> };
    const scopes = session.scopes.filter((scope) => scope !== AuthPreviewOperateScope);
    return Response.json({ ...session, scopes, permissions: scopes });
  };
  using _fetch = { [Symbol.dispose]: () => (globalThis.fetch = environmentFetch) };
  appAtomRegistry.refresh(environmentSession.sessionStateAtom(ENVIRONMENT_ID));
  await vi.waitFor(() =>
    expect(readEnvironmentScopeDenied(ENVIRONMENT_ID, AuthPreviewOperateScope)).toBe(true),
  );
  await vi.waitFor(() => expect(workspaceGuest(originalTab)).toBeNull());
  expect(
    restoreBrowserWorkspaces(localStorage.getItem(BROWSER_WORKSPACE_STORAGE))[ENVIRONMENT_ID],
  ).toBeUndefined();
  expect(readThreadPreviewState(workspaceRef).sessions[originalTab]).toBeUndefined();

  revoked = false;
  appAtomRegistry.refresh(environmentSession.sessionStateAtom(ENVIRONMENT_ID));
  await vi.waitFor(() =>
    expect(readEnvironmentScope(ENVIRONMENT_ID, AuthPreviewOperateScope)).toBe(true),
  );
  expect(workspaceGuest(originalTab)).toBeNull();
  await userEvent.click(await appButton("Mail"));
  await vi.waitFor(() => expect(workspaceTabs()).toHaveLength(1));
  expect(workspaceActive()).not.toBe(originalTab);
});

it("localizes app rail unpin separately from keeping the tab running", async () => {
  const workspace = await openWorkspace(
    ["rail-unpin"],
    [site("mail", "Mail", "https://mail.example.test/")],
  );
  await using _app = workspace.app;
  await using _locale = { [Symbol.asyncDispose]: () => act(() => setLocale("en")) };

  const mail = page.getByRole("button", { name: "Mail", exact: true });
  await userEvent.click(mail);
  const tabId = workspaceActive();
  expect(tabId).toBeTruthy();
  await userEvent.click(mail, { button: "right" });
  await expect.element(page.getByRole("menuitem", { name: "Unpin", exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("menuitem", { name: "Keep tab running", exact: true }))
    .toBeVisible();
  await captureWorkspace("rail-unpin-en");
  await userEvent.keyboard("{Escape}");

  await act(() => setLocale("zh"));
  await userEvent.click(mail, { button: "right" });
  const unpin = page.getByRole("menuitem", { name: "从应用栏取消固定", exact: true });
  await expect.element(unpin).toBeVisible();
  await captureWorkspace("rail-unpin-zh");
  await userEvent.click(page.getByRole("menuitem", { name: "保持标签页运行", exact: true }));
  expect(railApps()).toContain("Mail");

  await userEvent.click(mail, { button: "right" });
  await expect
    .element(page.getByRole("menuitem", { name: "允许标签页休眠", exact: true }))
    .toBeVisible();
  await userEvent.click(unpin);
  await vi.waitFor(() => expect(railApps()).not.toContain("Mail"));
  expect(workspace.bookmarks().find((bookmark) => bookmark.id === "mail")?.pinToSidebar).toBe(
    false,
  );
  expect(useBrowserWorkspaceStore.getState().environments[ENVIRONMENT_ID]?.tabs).toContainEqual(
    expect.objectContaining({ id: tabId, keepRunning: true }),
  );
});

it("adds, unpins and reorders web apps from the rail", async () => {
  const workspace = await openWorkspace(
    ["apps-c"],
    [
      site("work", "Work mail", "https://mail.example.test/", "work"),
      site("home", "Home mail", "https://mail.example.test/", "default"),
    ],
  );
  await using _app = workspace.app;
  await vi.waitFor(() => expect(railApps()).toHaveLength(3));

  // One address, two accounts: two tabs.
  const [work, home] = [
    ...document.querySelectorAll<HTMLButtonElement>("[data-rail-web-apps] button"),
  ];
  work!.click();
  await vi.waitFor(() => expect(workspaceTabs()).toHaveLength(1));
  home!.click();
  await vi.waitFor(() => expect(workspaceTabs()).toHaveLength(2));
  expect(workspaceTabs().map((tab) => tab.profileId)).toEqual(["work", "default"]);

  await userEvent.click(page.getByRole("button", { name: "Add apps" }));
  await userEvent.click(page.getByRole("button", { name: "Add website…" }));
  await userEvent.fill(page.getByRole("textbox", { name: "URL" }), "https://wiki.example.test/");
  await userEvent.fill(page.getByRole("textbox", { name: "Title" }), "Wiki");
  await userEvent.click(page.getByRole("button", { name: "Add", exact: true }));
  await vi.waitFor(() => expect(railApps()).toContain("Wiki"));
  expect(workspace.bookmarks().at(-1)).toMatchObject({ title: "Wiki", pinToSidebar: true });

  await userEvent.click(page.getByRole("button", { name: "Add apps" }));
  await expect.element(page.getByRole("checkbox", { name: "Jira" })).toBeVisible();
  expect(page.getByRole("checkbox", { name: "Meetings" }).elements()).toHaveLength(0);
  await userEvent.click(page.getByRole("checkbox", { name: "Jira" }));
  await vi.waitFor(() => expect(railApps()).not.toContain("Jira"));
  await userEvent.click(page.getByRole("checkbox", { name: "Jira" }));
  await userEvent.click(page.getByRole("checkbox", { name: "Wiki" }));
  await vi.waitFor(() => expect(railApps()).not.toContain("Wiki"));
  await userEvent.keyboard("{Escape}");
  expect(workspace.bookmarks().at(-1)).toMatchObject({ title: "Wiki", pinToSidebar: false });

  const before = railApps();
  const items = () => [...document.querySelectorAll("[data-rail-web-apps] button")];
  await userEvent.dragAndDrop(page.elementLocator(items()[1]!), page.elementLocator(items()[0]!), {
    steps: 8,
  });
  await vi.waitFor(() => expect(railApps()).toEqual([before[1], before[0], before[2]]));
  expect(
    workspace
      .bookmarks()
      .map((bookmark) => bookmark.id)
      .slice(0, 2),
  ).toEqual(["home", "work"]);

  const workButton = page.elementLocator(
    document.querySelectorAll("[data-rail-web-apps] button")[1]!,
  );
  await userEvent.click(workButton, { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "Unpin" }));
  await vi.waitFor(() => expect(railApps()).toHaveLength(2));
  expect(workspace.bookmarks().find((bookmark) => bookmark.id === "work")).toMatchObject({
    pinToSidebar: false,
  });

  const browser = page.getByRole("button", { name: "Browser", exact: true });
  await userEvent.click(browser, { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "Full browser view" }));
  await vi.waitFor(() => expect(workspacePanel().maximized).toBe(true));
  await userEvent.click(browser, { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "Exit full browser view" }));
  await vi.waitFor(() => expect(workspacePanel().maximized).not.toBe(true));

  // A short window keeps the built-in panels and moves web apps into the overflow menu.
  await userEvent.click(page.getByRole("button", { name: "Add apps" }));
  await userEvent.click(page.getByText("Work mail", { exact: true }));
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(railApps()).toHaveLength(3));
  await page.viewport(1500, 460);
  const workRow = page.getByRole("button", { name: /^Work mail \(/ });
  await userEvent.click(page.getByRole("button", { name: "More apps" }));
  // The account stays readable, and a right click brings the app back or takes it off the rail.
  await expect.element(workRow).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Jira" })).toBeVisible();
  const shown = railApps();
  expect(shown).toEqual(["Home mail"]);
  await userEvent.click(workRow, { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "Move to rail" }));
  await vi.waitFor(() => expect(railApps().at(-1)).toMatch(/^Work mail \(/));
  expect(railApps()).toHaveLength(shown.length);

  // Built-in panels that overflow keep their menu too.
  await page.viewport(1500, 290);
  await userEvent.keyboard("{Escape}");
  await userEvent.click(page.getByRole("button", { name: "More apps" }));
  await userEvent.click(page.getByRole("button", { name: "Browser", exact: true }), {
    button: "right",
  });
  await userEvent.click(page.getByRole("menuitem", { name: "Full browser view" }));
  await vi.waitFor(() => expect(workspacePanel().maximized).toBe(true));
});

it("takes Jira off the rail while the bookmarks have not been read", async () => {
  const workspace = await openWorkspace(["unread-a"], [site("mail", "Mail", "https://m.test/")], {
    holding: true,
  });
  await using _app = workspace.app;
  const unpin = page.getByRole("menuitem", { name: "Unpin" });
  await vi.waitFor(() => expect(railApps()).toEqual(["Jira"]));
  await userEvent.click(await appButton("Jira"), { button: "right" });
  await userEvent.click(unpin, { timeout: 2_000 });
  await vi.waitFor(() => expect(railApps()).toEqual([]));

  // The first read fails, and a short window has Jira in the overflow menu.
  await userEvent.click(page.getByRole("button", { name: "Add apps" }));
  await userEvent.click(page.getByRole("checkbox", { name: "Jira" }));
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(railApps()).toEqual(["Jira"]));
  workspace.server.held.shift()!.reply(500);
  await vi.waitFor(() =>
    expect(
      useBrowserBookmarksStore.getState().byEnvironmentId[ENVIRONMENT_ID]?.error,
    ).not.toBeNull(),
  );
  await page.viewport(1500, 290);
  await userEvent.click(page.getByRole("button", { name: "More apps" }));
  const row = page.getByRole("button", { name: "Jira", exact: true });
  await userEvent.click(row, { button: "right" });
  await userEvent.click(unpin, { timeout: 2_000 });
  await expect.element(row).not.toBeInTheDocument();
  expect(useWebAppStore.getState().jiraPinned).toBe(false);
});

it("opens apps in the pinned browser's own thread while another thread is on screen", async () => {
  const workspace = await openWorkspace(
    ["pin-a", "pin-b"],
    [site("mail", "Mail", "https://mail.example.test/")],
    { legacy: true },
  );
  await using _app = workspace.app;
  await vi.waitFor(() => expect(railApps()).toHaveLength(2));
  await userEvent.click(await appButton("Mail"));
  await vi.waitFor(() => expect(panelOf("pin-a").activeSurfaceId).toBe("browser:tab-1"));
  usePinnedBrowserStore.getState().pin(refOf("pin-a"));
  using _pin = { [Symbol.dispose]: () => usePinnedBrowserStore.getState().unpin() };

  await userEvent.click(page.getByText("Thread pin-b", { exact: true }));
  await expect.element(page.getByText("Answer 0 for pin-b.")).toBeVisible();
  await userEvent.click(await appButton("Jira"));
  await expect.element(page.getByText("Fictional ticket one")).toBeVisible();
  expect(workspace.opened.map((tab) => tab.threadId)).toEqual(["pin-a", "pin-a"]);
  expect(panelOf("pin-a").activeSurfaceId).toBe("browser:tab-2");
  expect(panelOf("pin-b").surfaces).toEqual([]);

  await userEvent.click(await appButton("Mail"));
  expect(panelOf("pin-a").activeSurfaceId).toBe("browser:tab-1");
  expect(workspace.opened).toHaveLength(2);
});

const ticketUrl = `https://${JIRA_HOST}/browse/DEMO-1`;

it("loads a ticket in the app's own tab, whether the panel is narrow or wide", async () => {
  const workspace = await openWorkspace(["ticket-a"], []);
  await using _app = workspace.app;
  desktop.navigate.length = 0;
  desktop.external.length = 0;
  await vi.waitFor(() => expect(railApps()).toEqual(["Jira"]));
  await userEvent.click(await appButton("Jira"));
  await userEvent.click(page.getByText("Fictional ticket one"));

  const tabId = workspaceActive()!;
  const appTab = previewRuntimeTabId(workspaceRef, null, tabId);
  await vi.waitFor(() =>
    expect({ inTab: desktop.navigate, external: desktop.external }).toEqual({
      inTab: [[appTab, ticketUrl]],
      external: [],
    }),
  );
  expect(workspace.opened).toHaveLength(0);
  expect(workspaceTabs().map((tab) => tab.tabId)).toEqual([tabId]);
  // The desktop reports the ticket loaded; narrow, the page then has the panel to itself.
  applyPreviewServerSnapshot(workspaceRef, {
    threadId: workspaceRef.threadId,
    tabId,
    runtime: "desktop",
    navStatus: { _tag: "Success", url: ticketUrl, title: "Ticket" },
    canGoBack: true,
    canGoForward: false,
    updatedAt: "2099-01-01T00:00:00.000Z",
  });
  await expect.element(page.getByText("Fictional ticket two")).not.toBeInTheDocument();
  expect(document.querySelector("[data-companion-sidebar]")).toBeNull();
  const nativePageShown = () =>
    document
      .querySelector(`[data-browser-surface-slot]`)
      ?.hasAttribute("data-browser-surface-visible");
  expect(nativePageShown()).toBe(true);

  // Drawn above all HTML, the native page has to go while the list has the narrow panel.
  await userEvent.click(await appButton("Jira"));
  await expect.element(page.getByText("Fictional ticket two")).toBeVisible();
  expect(nativePageShown()).toBe(false);
  await userEvent.click(page.getByRole("button", { name: "Back to page" }));
  expect(nativePageShown()).toBe(true);

  useRightPanelStore.getState().setMaximized(workspaceRef, true);
  await userEvent.click(await appButton("Jira"));
  await userEvent.click(page.getByText("Fictional ticket one"));
  await vi.waitFor(() => expect(desktop.navigate).toHaveLength(2));
  // Wide: the list stays beside the page.
  await expect.element(page.getByText("Fictional ticket two")).toBeVisible();
});

/**
 * The server's end of the stream: a tab starts unclaimed, only `takeControl` claims it, and closing
 * the connection that holds it lets go, as `SessionControl` does.
 */
function fakeStreamServer() {
  const sent: Array<{ readonly type: string; readonly url?: string }> = [];
  const live = new Set<StreamSocket>();
  let controller: StreamSocket | "another-viewer" | null = null;
  const announce = () => {
    for (const socket of live) {
      socket.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "control",
            canOperate: true,
            controller:
              controller === null ? "unclaimed" : controller === socket ? "you" : "another-viewer",
            generation: 1,
            dialog: null,
          }),
        }),
      );
    }
  };
  let connections = 0;
  class StreamSocket extends EventTarget {
    static readonly OPEN = 1;
    readyState = 0;
    binaryType = "blob";
    constructor() {
      super();
      connections += 1;
      queueMicrotask(() => {
        this.readyState = 1;
        live.add(this);
        this.dispatchEvent(new Event("open"));
        announce();
      });
    }
    send(data: string) {
      const message = JSON.parse(data) as { type: string; url?: string };
      sent.push(message);
      if (message.type === "takeControl" && controller === null) {
        controller = this;
        announce();
      }
    }
    close() {
      this.readyState = 3;
      live.delete(this);
      if (controller === this) controller = null;
    }
  }
  const socket = stubGlobal("WebSocket", StreamSocket);
  return {
    navigations: () => sent.flatMap((input) => (input.type === "navigate" ? [input.url] : [])),
    types: () => sent.map((input) => input.type),
    connections: () => connections,
    live: () => live.size,
    handTo: (next: "another-viewer" | null) => {
      controller = next;
      announce();
    },
    [Symbol.dispose]: () => socket[Symbol.dispose](),
  };
}

it("keeps a streamed tab's control bar off the list that is its first page", async () => {
  using stream = fakeStreamServer();
  const workspace = await openWorkspace(["bar-a"], [], { headless: true });
  await using _app = workspace.app;
  await vi.waitFor(() => expect(railApps()).toEqual(["Jira"]));
  await userEvent.click(await appButton("Jira"));
  const take = page.getByRole("button", { name: "Take control" });
  await expect.element(take).toBeVisible();
  await expect.element(page.getByText("Fictional ticket one")).toBeVisible();

  const refresh = page.getByTestId("jira-feed").getByRole("button", { name: "Refresh" });
  const reachable = (button: Element) => {
    const { left, top, width, height } = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  };
  const bothReachable = async (control = take) => {
    await vi.waitFor(() => {
      expect(reachable(control.element())).toBe(true);
      expect(reachable(refresh.element())).toBe(true);
    });
    const reads = workspace.issueReads();
    await userEvent.click(refresh, { timeout: 2_000 });
    await vi.waitFor(() => expect(workspace.issueReads()).toBe(reads + 1));
  };
  await bothReachable();

  // A device size moves the page below a toolbar this blank page does not show.
  const surface = document.querySelector("[data-server-browser-surface]")!;
  const body = surface.parentElement!.parentElement!;
  applyPreviewServerSnapshot(refOf("bar-a"), {
    threadId: "bar-a",
    tabId: "tab-1",
    runtime: "server",
    headless: true,
    viewport: { _tag: "freeform", width: 390, height: 844 },
    navStatus: { _tag: "Idle" },
    canGoBack: false,
    canGoForward: false,
    updatedAt: "2026-07-14T00:00:00.000Z",
  });
  await bothReachable();
  expect(surface.getBoundingClientRect().top).toBe(body.getBoundingClientRect().top);

  // However many lines the bar takes, it pushes the list down rather than covering it.
  const bar = take.element().parentElement!;
  bar.style.height = "96px";
  await bothReachable();
  bar.style.height = "";

  await userEvent.click(take);
  await bothReachable(page.getByRole("button", { name: "Release control" }));
  expect(stream.connections()).toBe(1);

  // A narrow window shows the panel as a sheet, which connects anew.
  await page.viewport(700, 900);
  await bothReachable();
});

it("steers a streamed tab ticket after ticket while this viewer controls it", async () => {
  using stream = fakeStreamServer();
  const workspace = await openWorkspace(["ticket-b", "ticket-c"], [], { headless: true });
  await using _app = workspace.app;
  desktop.external.length = 0;
  await vi.waitFor(() => expect(railApps()).toEqual(["Jira"]));
  await userEvent.click(await appButton("Jira"));

  // Nobody has claimed the tab yet, so nothing may steer it.
  await expect.element(page.getByRole("button", { name: "Take control" })).toBeVisible();
  await userEvent.click(page.getByText("Fictional ticket one"));
  await expect.element(page.getByRole("alert")).toBeVisible();
  expect(stream.navigations()).toEqual([]);

  await userEvent.click(page.getByRole("button", { name: "Take control" }));
  await expect.element(page.getByRole("button", { name: "Release control" })).toBeVisible();
  const loaded = (key: string) =>
    applyPreviewServerSnapshot(refOf("ticket-b"), {
      threadId: "ticket-b",
      tabId: "tab-1",
      runtime: "server",
      headless: true,
      navStatus: { _tag: "Success", url: `https://${JIRA_HOST}/browse/${key}`, title: key },
      canGoBack: true,
      canGoForward: false,
      updatedAt: "2026-07-14T00:00:00.000Z",
    });
  await userEvent.click(page.getByText("Fictional ticket one"));
  await vi.waitFor(() => expect(stream.navigations()).toEqual([ticketUrl]));
  loaded("DEMO-1");
  await expect.element(page.getByText("Fictional ticket two")).not.toBeInTheDocument();
  expect(document.querySelector("[data-companion-sidebar]")).toBeNull();

  // The list takes the narrow panel back; the page under it keeps its connection, not the keyboard.
  const input = page.getByRole("textbox", { name: "Browser page" });
  (input.element() as HTMLElement).focus();
  await userEvent.click(await appButton("Jira"));
  await expect.element(page.getByText("Fictional ticket two")).toBeVisible();
  const covered = document.querySelector<HTMLElement>('textarea[aria-label="Browser page"]')!;
  covered.focus();
  expect(document.activeElement).not.toBe(covered);
  expect(stream.types().at(-1)).toBe("pause");
  await userEvent.click(page.getByText("Fictional ticket two"));
  await vi.waitFor(() =>
    expect(stream.navigations()).toEqual([ticketUrl, `https://${JIRA_HOST}/browse/DEMO-2`]),
  );
  loaded("DEMO-2");
  await expect.element(page.getByText("Fictional ticket one")).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Release control" })).toBeVisible();
  expect(stream.types().at(-1)).toBe("resume");
  expect(stream.connections()).toBe(1);

  // Losing control while the list covers the page is refused, never retaken.
  await userEvent.click(await appButton("Jira"));
  await expect.element(page.getByText("Fictional ticket one")).toBeVisible();
  stream.handTo("another-viewer");
  await userEvent.click(page.getByText("Fictional ticket one"));
  await expect.element(page.getByRole("alert")).toBeVisible();
  expect(stream.navigations()).toHaveLength(2);
  expect(stream.types().filter((type) => type === "takeControl")).toHaveLength(1);

  // Really leaving the tab still lets go of its connection.
  await userEvent.click(page.getByText("Thread ticket-c", { exact: true }));
  await expect.element(page.getByText("Answer 0 for ticket-c.")).toBeVisible();
  await vi.waitFor(() => expect(stream.live()).toBe(0));

  // Coming back to the list, the page connects under it but control is the user's to take.
  stream.handTo(null);
  await userEvent.click(page.getByText("Thread ticket-b", { exact: true }));
  await vi.waitFor(() => expect(stream.live()).toBe(1));
  await userEvent.click(page.getByText("Fictional ticket one"));
  await expect.element(page.getByRole("alert")).toBeVisible();
  expect(stream.types().filter((type) => type === "takeControl")).toHaveLength(1);
  await userEvent.click(page.getByRole("button", { name: "Back to page" }));
  await userEvent.click(page.getByRole("button", { name: "Take control" }));
  await userEvent.click(await appButton("Jira"));
  await userEvent.click(page.getByText("Fictional ticket one"));
  await vi.waitFor(() => expect(stream.navigations()).toHaveLength(3));
  expect(desktop.external).toEqual([]);
  expect(workspace.opened).toHaveLength(1);
});

/** Turns this computer's environment off and connects two others, showing the first of them. */
async function leaveOnlyRemotes(
  router: Awaited<ReturnType<typeof openApp>>["router"],
  threadId: string,
) {
  const remote = EnvironmentId.make("environment-remote");
  await using cleanup = new AsyncDisposableStack();
  const connections = () =>
    [...appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries].map(
      ([id, entry]) => `${id} ${entry.target._tag}`,
    );
  // The app looks for this computer's environment every few seconds.
  const settled = { timeout: 10_000 };
  desktop.localEnabled = false;
  cleanup.defer(async () => {
    desktop.localEnabled = true;
    await vi.waitFor(
      () => expect(connections()).toEqual([`${ENVIRONMENT_ID} PrimaryConnectionTarget`]),
      settled,
    );
  });
  await vi.waitFor(() => expect(connections()).toEqual([]), settled);
  const pair = (environmentId: EnvironmentId) => {
    const connectionId = `bearer:${environmentId}`;
    const shared = { environmentId, label: environmentId, connectionId };
    return runAtomCommand(
      appAtomRegistry,
      environmentCatalog.register,
      new BearerConnectionRegistration({
        target: new BearerConnectionTarget(shared),
        profile: new BearerConnectionProfile({
          ...shared,
          httpBaseUrl: `http://${environmentId}.test`,
          wsBaseUrl: `ws://${environmentId}.test`,
        }),
        credential: new BearerConnectionCredential({ token: "token" }),
      }),
    );
  };
  for (const environmentId of [ENVIRONMENT_ID, remote]) {
    cleanup.defer(async () => {
      await runAtomCommand(appAtomRegistry, environmentCatalog.remove, environmentId);
    });
    await pair(environmentId);
  }
  const go = (environmentId: string) =>
    router.navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
  await go(ENVIRONMENT_ID);
  const stack = cleanup.move();
  return { go, pair, remote, [Symbol.asyncDispose]: () => stack.disposeAsync() };
}

it("never offers one environment's bookmarks to another's browser while the next list loads", async () => {
  const workspace = await openWorkspace(
    ["own-a"],
    [site("mail", "Mail E", "https://mail-e.example.test/")],
  );
  await using _app = workspace.app;
  await using remotes = await leaveOnlyRemotes(workspace.router, "own-a");
  const { go, remote } = remotes;
  await vi.waitFor(() => expect(railApps()).toContain("Mail E"));

  // A website being added here goes here, wherever the user is by the time they save it.
  await userEvent.click(page.getByRole("button", { name: "Add apps" }));
  await userEvent.click(page.getByRole("button", { name: "Add website…" }));
  await userEvent.fill(page.getByRole("textbox", { name: "URL" }), "https://wiki.example.test/");
  await userEvent.fill(page.getByRole("textbox", { name: "Title" }), "Wiki");

  workspace.server.holding = true;
  await go(remote);
  await vi.waitFor(() => expect(workspace.server.held).toHaveLength(1));

  await userEvent.click(page.getByRole("button", { name: "Add", exact: true }));
  await vi.waitFor(() => expect(workspace.server.held).toHaveLength(2));
  expect(workspace.server.held[1]!.method).toBe("PUT");
  workspace.server.held.pop()!.reply();
  await vi.waitFor(() =>
    expect(workspace.bookmarks().map((bookmark) => bookmark.title)).toEqual(["Mail E", "Wiki"]),
  );
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

  document.querySelector<HTMLElement>('[data-rail-web-apps] button[aria-label="Mail E"]')?.click();
  // A blank tab offers bookmarks twice more: on its start page and in the toolbar menu.
  await userEvent.click(page.getByRole("button", { name: "Browser", exact: true }));
  await vi.waitFor(() =>
    expect(workspace.opened.map(({ environmentId, url }) => [environmentId, url])).toEqual([
      [remote, undefined],
    ]),
  );
  await expect.element(page.getByRole("heading", { name: "Bookmarks" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Bookmarks", exact: true }));
  await expect.element(page.getByRole("menu")).toBeVisible();
  expect(page.getByText("Mail E").elements()).toHaveLength(0);
  await userEvent.keyboard("{Escape}");

  workspace.server.replaceItems([site("mail", "Mail F", "https://mail-f.example.test/")]);
  workspace.server.holding = false;
  workspace.server.held.shift()!.reply();
  await userEvent.click(await appButton("Mail F"));
  await vi.waitFor(() =>
    expect(workspace.opened.at(-1)).toMatchObject({
      environmentId: remote,
      url: "https://mail-f.example.test/",
    }),
  );
});

it("saves no order over a list that could not be refreshed on coming back to it", async () => {
  const sites = [
    site("a", "A", "https://a.example.test/"),
    site("b", "B", "https://b.example.test/"),
  ];
  const workspace = await openWorkspace(["back-a"], sites);
  await using _app = workspace.app;
  await using remotes = await leaveOnlyRemotes(workspace.router, "back-a");
  const drag = async (from: string, to: string) =>
    userEvent.dragAndDrop(await appButton(from), await appButton(to), { steps: 8 });
  const nextRequest = async (method: string) => {
    await vi.waitFor(() => expect(workspace.server.held).toHaveLength(1));
    const request = workspace.server.held.shift()!;
    expect(request.method).toBe(method);
    return request;
  };
  const refused = page.getByText("Bookmarks are still loading. Try again.");
  await vi.waitFor(() => expect(railApps()).toEqual(["A", "B", "Jira"]));
  await drag("Jira", "B");
  await vi.waitFor(() => expect(railApps()).toEqual(["A", "Jira", "B"]));

  // While the other environment is on screen, another device adds C to this one's list.
  await remotes.go(remotes.remote);
  await vi.waitFor(() => expect(railApps()).toContain("B"));
  workspace.server.replaceItems([...sites, site("c", "C", "https://c.example.test/")]);
  workspace.server.holding = true;
  await remotes.go(ENVIRONMENT_ID);
  const refresh = await nextRequest("GET");
  expect(railApps()).toEqual(["A", "Jira", "B"]);

  await drag("B", "A");
  await vi.waitFor(() => expect(railApps()).toEqual(["B", "A", "Jira"]));
  refresh.reply(500);
  // Not the order: the list is asked for again.
  const retry = await nextRequest("GET");
  await vi.waitFor(() => expect(railApps()).toEqual(["A", "Jira", "B"]));
  await expect.element(refused.first()).toBeVisible();

  retry.reply(500);
  await vi.waitFor(() =>
    expect(
      useBrowserBookmarksStore.getState().byEnvironmentId[ENVIRONMENT_ID]?.error,
    ).not.toBeNull(),
  );
  await drag("B", "A");
  const recovery = await nextRequest("GET");
  await vi.waitFor(() => expect(railApps()).toEqual(["A", "Jira", "B"]));
  expect(workspace.bookmarks().map((bookmark) => bookmark.id)).toEqual(["a", "b", "c"]);

  recovery.reply();
  await vi.waitFor(() => expect(railApps()).toEqual(["A", "Jira", "B", "C"]));
  await drag("B", "A");
  (await nextRequest("PUT")).reply();
  await vi.waitFor(() =>
    expect(workspace.bookmarks().map((bookmark) => bookmark.id)).toEqual(["b", "a", "c"]),
  );
  expect(railApps()).toEqual(["B", "A", "Jira", "C"]);
});

it("offers the pinned browser by its own environment's permission, not the thread's on screen", async () => {
  const workspace = await openWorkspace(
    ["scope-a"],
    [site("mail", "Mail", "https://mail.example.test/")],
  );
  await using _app = workspace.app;
  let mayBrowse = true;
  const environmentFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const response = await environmentFetch(input, init);
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if (mayBrowse || !url.pathname.endsWith("/api/auth/session")) return response;
    const session = (await response.json()) as { scopes: ReadonlyArray<string> };
    return Response.json({
      ...session,
      permissions: session.scopes.filter((scope) => scope !== AuthPreviewOperateScope),
    });
  };
  using _fetch = { [Symbol.dispose]: () => (globalThis.fetch = environmentFetch) };
  await using remotes = await leaveOnlyRemotes(workspace.router, "scope-a");
  const browser = page.getByRole("button", { name: "Browser", exact: true });
  await userEvent.click(await appButton("Mail"));
  await vi.waitFor(() => expect(panelOf("scope-a").activeSurfaceId).toBe("browser:tab-1"));
  await expect.element(browser).not.toHaveAttribute("aria-disabled");
  usePinnedBrowserStore.getState().pin(refOf("scope-a"));
  using _pin = { [Symbol.dispose]: () => usePinnedBrowserStore.getState().unpin() };

  // Only the environment on screen refuses the browser: it was paired again with less access.
  await runAtomCommand(appAtomRegistry, environmentCatalog.remove, remotes.remote);
  mayBrowse = false;
  await remotes.pair(remotes.remote);
  await remotes.go(remotes.remote);
  await vi.waitFor(() =>
    expect(
      [remotes.remote, ENVIRONMENT_ID].map((id) =>
        readEnvironmentScope(id, AuthPreviewOperateScope),
      ),
    ).toEqual([false, true]),
  );
  // This computer's own environment connects again when the test ends.
  mayBrowse = true;
  await expect.element(page.getByRole("button", { name: "Mail", exact: true })).toBeVisible();
  await expect.element(browser).toHaveAttribute("data-showing");
  await expect.element(browser, { timeout: 2_000 }).not.toHaveAttribute("aria-disabled");
  await userEvent.click(browser);
  await vi.waitFor(() => expect(usePinnedBrowserStore.getState().sourceThreadRef).toBeNull());

  // Unpinned, the browser is that thread's own, and refused.
  await expect.element(browser).toHaveAttribute("aria-disabled", "true");
});

it("puts Jira and the sites back together when saving their order fails", async () => {
  const workspace = await openWorkspace(
    ["order-a"],
    [site("a", "A", "https://a.example.test/"), site("b", "B", "https://b.example.test/")],
  );
  await using _app = workspace.app;
  const drag = async (from: string, to: string, expected: ReadonlyArray<string>) => {
    await userEvent.dragAndDrop(await appButton(from), await appButton(to), { steps: 8 });
    await vi.waitFor(() => expect(railApps()).toEqual(expected));
  };
  const nextSave = async () => {
    await vi.waitFor(() => expect(workspace.server.held).toHaveLength(1));
    return workspace.server.held.shift()!;
  };
  await vi.waitFor(() => expect(railApps()).toEqual(["A", "B", "Jira"]));
  await drag("Jira", "B", ["A", "Jira", "B"]);

  workspace.server.holding = true;
  await drag("B", "A", ["B", "A", "Jira"]);
  (await nextSave()).reply(500);
  await vi.waitFor(() => expect(railApps()).toEqual(["A", "Jira", "B"]));

  // Two drags in a row, both refused: back to the start, not to the order in between.
  await drag("B", "A", ["B", "A", "Jira"]);
  await drag("A", "B", ["A", "B", "Jira"]);
  (await nextSave()).reply(500);
  (await nextSave()).reply(500);
  await vi.waitFor(() => expect(railApps()).toEqual(["A", "Jira", "B"]));

  // Placing Jira needs no save, so an older drag failing afterwards must not undo it.
  await drag("B", "A", ["B", "A", "Jira"]);
  await drag("Jira", "A", ["B", "Jira", "A"]);
  (await nextSave()).reply(500);
  await vi.waitFor(() => expect(railApps()).toEqual(["Jira", "A", "B"]));

  await drag("B", "A", ["Jira", "B", "A"]);
  (await nextSave()).reply();
  await vi.waitFor(() =>
    expect(workspace.bookmarks().map((bookmark) => bookmark.id)).toEqual(["b", "a"]),
  );
  expect(railApps()).toEqual(["Jira", "B", "A"]);
});

it("opens the new address after a bookmark is edited, leaving the old page alone", async () => {
  const workspace = await openWorkspace(
    ["edit-a"],
    [site("mail", "Mail", "https://mail.example.test/a")],
  );
  await using _app = workspace.app;
  await vi.waitFor(() => expect(railApps()).toContain("Mail"));
  await userEvent.click(await appButton("Mail"));
  await vi.waitFor(() => expect(workspaceTabs()).toHaveLength(1));

  await useBrowserBookmarksStore
    .getState()
    .updateBookmark(ENVIRONMENT_ID, "mail", site("mail", "Mail", "https://mail.example.test/b"));
  await userEvent.click(await appButton("Mail"));
  await vi.waitFor(() =>
    expect(
      workspaceTabs().map((tab) => (tab.navStatus._tag === "Idle" ? null : tab.navStatus.url)),
    ).toEqual(["https://mail.example.test/a", "https://mail.example.test/b"]),
  );
});

it("does not hand one bookmark's page to another of the same site", async () => {
  const workspace = await openWorkspace(
    ["site-a"],
    [
      site("first", "First", "https://mail.example.test/a"),
      site("second", "Second", "https://mail.example.test/b"),
    ],
  );
  await using _app = workspace.app;
  await vi.waitFor(() => expect(railApps()).toContain("Second"));
  await userEvent.click(await appButton("First"));
  await vi.waitFor(() => expect(workspaceTabs()).toHaveLength(1));

  await useBrowserBookmarksStore.getState().togglePinBookmark(ENVIRONMENT_ID, "first");
  await vi.waitFor(() => expect(railApps()).not.toContain("First"));
  await userEvent.click(await appButton("Second"));
  await vi.waitFor(() =>
    expect(
      workspaceTabs().map((tab) => (tab.navStatus._tag === "Idle" ? null : tab.navStatus.url)),
    ).toEqual(["https://mail.example.test/a", "https://mail.example.test/b"]),
  );
});
