import "~/index.css";

import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { RightPanelTabs, type RightPanelTabsProps } from "~/components/RightPanelTabs";
import type { RightPanelSurface } from "~/rightPanelStore";
import { act, render } from "../../../test/render";
import { useBrowserBookmarksStore } from "../bookmarks/bookmarksStore.cn";
import { getBrowserVerticalTabsCollapsed } from "./browserVerticalTabsStore.cn";

const COLLAPSED_KEY = "t3code-cn:browser-vertical-tabs-collapsed:v1";
const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const THREAD_REF = { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("thread-1") };

const PAGE: RightPanelSurface = { id: "browser:tab-1", kind: "preview", resourceId: "tab-1" };
const X_PAGE: RightPanelSurface = { id: "browser:tab-2", kind: "preview", resourceId: "tab-2" };
const DIFF: RightPanelSurface = { id: "diff", kind: "diff" };

const SESSIONS: RightPanelTabsProps["previewSessions"] = {
  "tab-1": {
    threadId: "thread-1",
    tabId: "tab-1",
    navStatus: { _tag: "Success", url: "https://example.com/", title: "Example page" },
    canGoBack: false,
    canGoForward: false,
    updatedAt: "2026-12-12T00:00:00.000Z",
  },
  "tab-2": {
    threadId: "thread-1",
    tabId: "tab-2",
    navStatus: { _tag: "Success", url: "https://x.com/home", title: "Home / X" },
    canGoBack: false,
    canGoForward: false,
    updatedAt: "2026-12-12T00:00:00.000Z",
  },
};

function panel(overrides: Partial<RightPanelTabsProps> = {}) {
  const noop = () => {};
  return (
    <RightPanelTabs
      mode="inline"
      open
      maximized
      keybindings={DEFAULT_RESOLVED_KEYBINDINGS}
      getShortcutContext={() => ({
        terminalFocus: false,
        terminalOpen: false,
        previewFocus: false,
        previewOpen: true,
        isWeb: true,
        isDesktop: false,
      })}
      threadRef={THREAD_REF}
      surfaces={[PAGE, X_PAGE, DIFF]}
      environmentId={ENVIRONMENT_ID}
      activeSurfaceId={PAGE.id}
      pendingSurfaceIds={new Set()}
      previewSessions={SESSIONS}
      desktopByTabId={{}}
      terminalLabelsById={new Map()}
      onActivate={noop}
      onCloseSurface={noop}
      onCloseSelectedSurfaces={noop}
      onCloseOtherSurfaces={noop}
      onCloseSurfacesToRight={noop}
      onCloseAllSurfaces={noop}
      onCopyFilePath={noop}
      onAddBrowser={noop}
      onAddBrowserInProfile={noop}
      onAddTerminal={noop}
      onAddDiff={noop}
      onAddFiles={noop}
      onAddPullRequest={noop}
      onAddPullRequests={noop}
      onAddDevice={noop}
      browserAvailable
      terminalAvailable
      diffAvailable
      filesAvailable
      pullRequestAvailable
      pullRequestsAvailable
      deviceAvailable
      {...overrides}
    >
      <div data-testid="surface-content" />
    </RightPanelTabs>
  );
}

const bar = () => document.querySelector("[data-browser-vertical-tabs]");

/** Seeds the pinned bookmarks and the stored collapse flag, and clears the flag afterwards. */
function seedBrowserState(collapsed?: boolean) {
  if (collapsed === undefined) window.localStorage.removeItem(COLLAPSED_KEY);
  else window.localStorage.setItem(COLLAPSED_KEY, String(collapsed));
  useBrowserBookmarksStore.setState({
    items: [
      {
        id: "cn-x",
        title: "X",
        url: "https://x.com/home",
        hosts: ["x.com", "twitter.com"],
        pinToSidebar: true,
      },
      {
        id: "docs",
        title: "Docs",
        url: "https://docs.example.com/",
        hosts: ["docs.example.com"],
        pinToSidebar: false,
      },
    ],
    ensureLoaded: async () => {},
  });
  return { [Symbol.dispose]: () => window.localStorage.removeItem(COLLAPSED_KEY) };
}

describe("browser vertical tabs", () => {
  it("shows the bar in browser mode, listing every tab of the panel", async () => {
    using _state = seedBrowserState();
    await using _screen = await render(panel());

    await expect.element(page.getByRole("navigation", { name: "竖排标签栏" })).toBeVisible();
    const list = page.getByRole("list");
    await expect.element(list.getByText("Example page")).toBeVisible();
    await expect.element(list.getByText("Home / X")).toBeVisible();
    await expect.element(list.getByText("Diff")).toBeVisible();
    expect(document.querySelector("[data-active-tab='true']")?.textContent).toContain(
      "Example page",
    );
    // Only pinned bookmarks sit in the fixed row.
    await expect.element(page.getByRole("button", { name: "X", exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Docs" })).not.toBeInTheDocument();
  });

  it("stays while a non-browser tab is active", async () => {
    using _state = seedBrowserState();
    await using _screen = await render(panel({ activeSurfaceId: DIFF.id }));
    await expect.element(page.getByRole("navigation", { name: "竖排标签栏" })).toBeVisible();
    expect(document.querySelector("[data-active-tab='true']")?.textContent).toContain("Diff");
  });

  it("keeps the upstream strip side by side, without a browser tab and off a thread", async () => {
    using _state = seedBrowserState();
    for (const overrides of [
      { maximized: false },
      { surfaces: [DIFF], activeSurfaceId: DIFF.id },
      { threadRef: null },
    ]) {
      await using _screen = await render(panel(overrides));
      expect(bar()).toBeNull();
      await expect.element(page.getByLabelText("Add panel surface")).toBeVisible();
    }
  });

  it("collapses back to the upstream strip, remembers it and expands again", async () => {
    using _state = seedBrowserState();
    await using _screen = await render(panel());
    await expect.element(page.getByRole("navigation", { name: "竖排标签栏" })).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "收起竖排标签栏" }));
    await vi.waitFor(() => expect(bar()).toBeNull());
    expect(getBrowserVerticalTabsCollapsed()).toBe(true);
    await expect.element(page.getByRole("button", { name: "展开竖排标签栏" })).toBeVisible();
    await expect.element(page.getByText("Example page")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "展开竖排标签栏" }));
    await expect.element(page.getByRole("navigation", { name: "竖排标签栏" })).toBeVisible();
    expect(getBrowserVerticalTabsCollapsed()).toBe(false);
  });

  it("starts collapsed when that was stored", async () => {
    using _state = seedBrowserState(true);
    await using _screen = await render(panel());
    expect(bar()).toBeNull();
    await expect.element(page.getByRole("button", { name: "展开竖排标签栏" })).toBeVisible();
  });

  it("activates, closes and adds tabs through the panel's own handlers", async () => {
    using _state = seedBrowserState();
    const onActivate = vi.fn();
    const onCloseSurface = vi.fn();
    const onAddBrowser = vi.fn();
    await using _screen = await render(panel({ onActivate, onCloseSurface, onAddBrowser }));

    await userEvent.click(page.getByRole("list").getByText("Diff"));
    expect(onActivate).toHaveBeenCalledWith(DIFF);

    await userEvent.click(page.getByRole("button", { name: "关闭 Home / X" }));
    expect(onCloseSurface).toHaveBeenCalledWith(X_PAGE);

    await userEvent.click(page.getByRole("button", { name: "新建网页标签" }));
    expect(onAddBrowser).toHaveBeenCalledTimes(1);
  });

  it("disables the new tab button while the browser is unavailable", async () => {
    using _state = seedBrowserState();
    await using _screen = await render(panel({ browserAvailable: false }));
    await expect.element(page.getByRole("button", { name: "新建网页标签" })).toBeDisabled();
  });

  it("switches to the open tab of a pinned bookmark's site", async () => {
    using _state = seedBrowserState();
    const onActivate = vi.fn();
    await using _screen = await render(panel({ onActivate }));

    await userEvent.click(page.getByRole("button", { name: "X", exact: true }));
    expect(onActivate).toHaveBeenCalledWith(X_PAGE);
  });

  it("still opens the Add menu on Mod+T while the bar replaces the strip", async () => {
    using _state = seedBrowserState();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using _screen = await render(panel());
    const event = new KeyboardEvent("keydown", {
      key: "t",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(() => {
      document.body.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    await expect.element(page.getByRole("menu")).toBeVisible();
  });
});
