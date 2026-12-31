// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import { useRouter } from "@tanstack/react-router";
import { GTProvider } from "gt-react";
import {
  BUILT_IN_BROWSER_PROFILES,
  DEFAULT_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import {
  DEFAULT_PREVIEW_APPEARANCE,
  DEFAULT_PREVIEW_ZOOM_FACTOR,
  FILL_PREVIEW_VIEWPORT,
} from "@t3tools/contracts/preview";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { toggleBrowserMode } from "~/browser/mode/browserMode.cn";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { ToastProvider } from "~/components/ui/toast";
import "~/index.css";
import bookmarkTranslations from "~/i18n/translations-cn/zh.json";
import { render } from "../../../test/render";
import { CompanionPageContext } from "../companion/companionPageContext.cn";
import { PreviewMoreMenu } from "../companion/MoreMenu.cn";
import { BookmarkDialog } from "./BookmarkDialog.cn";
import { PreviewEmptyState } from "./BookmarksEmptyState.cn";
import type { BrowserBookmark } from "./bookmarkLogic.cn";
import { useBrowserBookmarksStore } from "./bookmarksStore.cn";

const mocks = vi.hoisted(() => ({
  fetchBrowserBookmarks: vi.fn(),
  saveBrowserBookmarks: vi.fn(),
  openBrowserTab: vi.fn(async () => "tab-new"),
  addBrowserSurface: vi.fn(),
  previewSupported: true,
  tabUrl: "https://github.com/t3tools/t3code",
  tabTitle: "t3tools/t3code" as string | null,
  tabIdle: false,
  activeSessions: {} as Record<string, unknown>,
  recentShellLive: true,
  routeTarget: {
    kind: "server" as const,
    threadRef: {
      environmentId: "env-1" as EnvironmentId,
      threadId: "thread-1" as ThreadId,
    },
  } as { kind: "server"; threadRef: ScopedThreadRef } | null,
}));

const X_BOOKMARK: BrowserBookmark = {
  id: "cn-x",
  title: "X",
  url: "https://x.com/home",
  hosts: ["x.com", "twitter.com"],
  pinToSidebar: true,
};

const WORK_BOOKMARK: BrowserBookmark = {
  id: "work",
  title: "Work Portal",
  url: "https://portal.example.com/",
  hosts: ["portal.example.com"],
  profileId: "work",
  pinToSidebar: false,
};

vi.mock(import("./bookmarksClient.cn"), async (original) => ({
  ...(await original()),
  fetchBrowserBookmarks: mocks.fetchBrowserBookmarks,
  saveBrowserBookmarks: mocks.saveBrowserBookmarks,
}));

vi.mock(import("~/browser/browserTab"), async (original) => ({
  ...(await original()),
  openBrowserTab: mocks.openBrowserTab,
}));

vi.mock(import("~/browser/browserDefaults"), async (original) => ({
  ...(await original()),
  useBrowserDefaults: () => ({
    viewport: FILL_PREVIEW_VIEWPORT,
    zoomFactor: DEFAULT_PREVIEW_ZOOM_FACTOR,
    appearance: DEFAULT_PREVIEW_APPEARANCE,
    autoShowFloatingPreview: true,
    profiles: [
      ...BUILT_IN_BROWSER_PROFILES,
      { id: "work", name: "Work", kind: "persistent" as const },
    ],
    profileId: DEFAULT_BROWSER_PROFILE_ID,
  }),
}));

vi.mock(import("~/components/preview/useDiscoveredLocalServers"), async (original) => ({
  ...(await original()),
  useDiscoveredLocalServers: () => [],
}));

vi.mock(import("~/previewStateStore"), async (original) => ({
  ...(await original()),
  isPreviewSupportedInRuntime: () => mocks.previewSupported,
  readActivePreviewSessions: (() => mocks.activeSessions) as never,
  previewThreadRefsAtom: Atom.make(
    new Map([
      [
        "recent-thread-key",
        { environmentId: "env-1" as EnvironmentId, threadId: "thread-recent" as ThreadId },
      ],
    ]),
  ) as never,
  useThreadPreviewState: (() => ({
    activeTabId: "tab-1",
    serverEpoch: null,
    desktopByTabId: {},
    sessions: {
      "tab-1": {
        tabId: "tab-1",
        runtime: "desktop",
        navStatus: mocks.tabIdle
          ? { _tag: "Idle" }
          : { _tag: "Success", url: mocks.tabUrl, title: mocks.tabTitle },
      },
    },
  })) as never,
}));

vi.mock(import("~/components/preview/addBrowserSurface"), async (original) => ({
  ...(await original()),
  addBrowserSurface: mocks.addBrowserSurface,
}));

vi.mock(import("~/threadRoutes"), async (original) => ({
  ...(await original()),
  resolveThreadRouteTarget: (() => mocks.routeTarget) as never,
}));

vi.mock(import("~/state/primaryEnvironment"), async (original) => ({
  ...(await original()),
  primaryEnvironmentIdAtom: Atom.make("env-1" as EnvironmentId),
  localEnvironmentIdAtom: Atom.make("env-1" as EnvironmentId),
}));

vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readPreparedConnection: (() => ({ httpBaseUrl: "http://127.0.0.1:3773" })) as never,
  readEnvironmentScope: () => true,
}));

vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  readProjects: () => [],
  readThreadShell: ((ref: ScopedThreadRef) =>
    ref.threadId === "thread-recent" && mocks.recentShellLive
      ? { archivedAt: null, deletedAt: null, updatedAt: "2026-12-09T00:00:00.000Z" }
      : null) as never,
  useThreadShell: () => null,
  useProject: () => null,
}));

vi.mock(import("~/state/preview"), async (original) => ({
  ...(await original()),
  previewEnvironment: { open: {} } as never,
}));

vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: () => vi.fn(),
}));

vi.mock(import("~/components/preview/PreviewMoreMenu"), () => ({
  PreviewMoreMenu: () => <button type="button" aria-label="More options" />,
}));

const THREAD_REF: ScopedThreadRef = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
};

function setupStore(items: ReadonlyArray<BrowserBookmark>, degraded = false) {
  let saved = [...items];
  mocks.fetchBrowserBookmarks.mockImplementation(async () => ({
    ok: true,
    payload: { version: 1, items: saved, degraded },
  }));
  mocks.saveBrowserBookmarks.mockImplementation(async (_env, next) => {
    saved = [...next];
    return {
      ok: true,
      payload: { version: 1, items: saved, degraded: false },
    };
  });
}

function resetState() {
  vi.clearAllMocks();
  mocks.addBrowserSurface.mockImplementation(
    async ({ threadRef }: { threadRef: ScopedThreadRef }) => {
      useRightPanelStore.getState().openBrowser(threadRef, "tab-new");
      return { _tag: "Success", value: undefined };
    },
  );
  mocks.previewSupported = true;
  mocks.tabIdle = false;
  mocks.tabUrl = "https://github.com/t3tools/t3code";
  mocks.tabTitle = "t3tools/t3code";
  mocks.routeTarget = { kind: "server", threadRef: THREAD_REF };
  mocks.activeSessions = {};
  mocks.recentShellLive = true;
  useBrowserBookmarksStore.getState().resetForTest();
}

function FullViewToggle() {
  const router = useRouter();
  return (
    <button type="button" onClick={() => void toggleBrowserMode(router)}>
      Toggle full view
    </button>
  );
}

describe("Bookmarks jump page, star button, and full browser view", () => {
  it("renders bookmarks section even when recents and servers are empty, without upstream No preview yet", async () => {
    resetState();
    setupStore([X_BOOKMARK, WORK_BOOKMARK], true);
    const onOpenUrl = vi.fn();

    await using screen = await render(
      <ToastProvider timeout={0}>
        <PreviewEmptyState
          threadRef={THREAD_REF}
          environmentId={THREAD_REF.environmentId}
          recentEntries={[]}
          onRemoveRecent={() => {}}
          onOpenUrl={onOpenUrl}
          openDisabled={false}
        />
      </ToastProvider>,
    );

    await expect.element(page.getByRole("heading", { name: "Bookmarks" })).toBeVisible();
    await expect.element(page.getByText(/The bookmark file is invalid/)).toBeVisible();
    expect(screen.container.textContent).not.toContain("No preview yet");

    // Default-profile bookmark opens directly in place via onOpenUrl.
    await userEvent.click(page.getByRole("button", { name: /^X\b/ }));
    expect(onOpenUrl).toHaveBeenCalledWith("https://x.com/home");
    expect(mocks.openBrowserTab).not.toHaveBeenCalled();

    // Non-default profile bookmark names its account and opens via openBrowserTab with it.
    await userEvent.click(
      page.getByRole("button", { name: "Work Portal Work portal.example.com" }),
    );
    expect(mocks.openBrowserTab).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://portal.example.com/",
        profileId: "work",
      }),
    );

    // Add a new bookmark via dialog.
    await userEvent.click(page.getByRole("button", { name: "Add bookmark" }));
    await userEvent.fill(page.getByLabelText("Title"), "GitHub");
    await userEvent.fill(page.getByLabelText("URL"), "https://github.com");
    await userEvent.click(page.getByRole("button", { name: "Add" }));

    await expect.element(page.getByText("GitHub")).toBeVisible();
    expect(mocks.saveBrowserBookmarks).toHaveBeenCalled();

    // Delete the added bookmark.
    await userEvent.click(page.getByRole("button", { name: "Delete GitHub" }));
    await expect.element(page.getByText("GitHub")).not.toBeInTheDocument();
  });

  it("toggles bookmark star in MoreMenu and disables it on idle tabs", async () => {
    resetState();
    setupStore([X_BOOKMARK]);
    mocks.tabIdle = true;

    await using screen = await render(
      <ToastProvider timeout={0}>
        <CompanionPageContext value={{ threadRef: THREAD_REF, tabId: "tab-1", open: false }}>
          <PreviewMoreMenu
            enabled
            actions={{
              hardReload: () => {},
              setColorScheme: () => {},
              zoomIn: () => {},
              zoomOut: () => {},
              resetZoom: () => {},
              clearCookies: () => {},
              clearCache: () => {},
            }}
            profileLabel="Default"
            findShortcutLabel={null}
            zoomFactor={1}
            colorScheme="system"
            deviceToolbarVisible={false}
            onToggleDeviceToolbar={() => {}}
            nativePictureInPicture={false}
          />
        </CompanionPageContext>
      </ToastProvider>,
    );

    const disabledStar = page.getByRole("button", { name: "Open a page to bookmark it" });
    await expect.element(disabledStar).toBeDisabled();

    mocks.tabIdle = false;
    await screen.rerender(
      <ToastProvider timeout={0}>
        <CompanionPageContext value={{ threadRef: THREAD_REF, tabId: "tab-1", open: false }}>
          <PreviewMoreMenu
            enabled
            actions={{
              hardReload: () => {},
              setColorScheme: () => {},
              zoomIn: () => {},
              zoomOut: () => {},
              resetZoom: () => {},
              clearCookies: () => {},
              clearCache: () => {},
            }}
            profileLabel="Default"
            findShortcutLabel={null}
            zoomFactor={1}
            colorScheme="system"
            deviceToolbarVisible={false}
            onToggleDeviceToolbar={() => {}}
            nativePictureInPicture={false}
          />
        </CompanionPageContext>
      </ToastProvider>,
    );

    const starButton = page.getByRole("button", { name: "Bookmark this page" });
    await expect.element(starButton).toBeEnabled();
    await userEvent.click(starButton);

    await expect.element(page.getByRole("button", { name: "Remove bookmark" })).toBeVisible();
    await expect.element(page.getByText("Bookmark added")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Remove bookmark" }));
    await expect.element(page.getByRole("button", { name: "Bookmark this page" })).toBeVisible();
    await expect.element(page.getByText("Bookmark removed")).toBeVisible();
  });

  it("the full view toggle maximizes the thread's browser and a second run restores it", async () => {
    resetState();
    useRightPanelStore.setState({ byThreadKey: {} });
    await using _screen = await render(
      <ToastProvider timeout={0}>
        <FullViewToggle />
      </ToastProvider>,
    );
    const toggle = page.getByRole("button", { name: "Toggle full view" });

    await userEvent.click(toggle);
    await vi.waitFor(() => expect(mocks.addBrowserSurface).toHaveBeenCalledTimes(1));
    const opened = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      THREAD_REF,
    );
    expect(opened.isOpen).toBe(true);
    expect(opened.maximized).toBe(true);
    expect(opened.surfaces.find((surface) => surface.id === opened.activeSurfaceId)?.kind).toBe(
      "preview",
    );

    await userEvent.click(toggle);
    const restored = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      THREAD_REF,
    );
    expect(restored.isOpen).toBe(true);
    expect(restored.maximized).toBeUndefined();
    expect(mocks.addBrowserSurface).toHaveBeenCalledTimes(1);
  });
  it("with no thread on the route, goes back to the latest thread with browser tabs, else asks to open a chat", async () => {
    resetState();
    setupStore([X_BOOKMARK]);
    useRightPanelStore.setState({ byThreadKey: {} });
    mocks.routeTarget = null;
    mocks.activeSessions = { "recent-thread-key": {} };
    const recent = {
      environmentId: THREAD_REF.environmentId,
      threadId: ThreadId.make("thread-recent"),
    };

    await using screen = await render(
      <ToastProvider timeout={0}>
        <FullViewToggle />
      </ToastProvider>,
      { router: "/pull-requests" },
    );

    await userEvent.click(page.getByRole("button", { name: "Toggle full view" }));
    await vi.waitFor(() =>
      expect(mocks.addBrowserSurface).toHaveBeenCalledWith(
        expect.objectContaining({ threadRef: recent }),
      ),
    );
    expect(screen.router?.state.location.pathname).toBe("/env-1/thread-recent");
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, recent).maximized,
    ).toBe(true);

    // That thread is gone and nothing else has tabs: without a chat there is no browser workspace.
    mocks.recentShellLive = false;
    mocks.activeSessions = {};
    await userEvent.click(page.getByRole("button", { name: "Toggle full view" }));
    await expect
      .element(page.getByText("Open a chat to show the browser workspace."))
      .toBeVisible();
    expect(mocks.addBrowserSurface).toHaveBeenCalledTimes(1);
  });
});

it.each([
  ["en", "Add bookmark"],
  ["zh", "添加书签"],
])("uses the bookmark dialog language for %s", async (locale, title) => {
  await using _screen = await render(
    <GTProvider
      locale={locale}
      translations={
        locale === "zh"
          ? { zh: { "5c3164b0af815754": bookmarkTranslations["5c3164b0af815754"] } }
          : {}
      }
    >
      <BookmarkDialog bookmark={null} onClose={() => {}} onSubmit={async () => true} />
    </GTProvider>,
    { locale: false },
  );
  await expect.element(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
});
