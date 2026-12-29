// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import {
  EMPTY_BOOKMARK_LIST,
  useBrowserBookmarksStore,
} from "~/browser/bookmarks/bookmarksStore.cn";
import { usePinnedBrowserStore } from "~/browser/pin/pinnedBrowserStore.cn";
import { ChatCanvasContext } from "~/components/chat/ChatCanvasContext";
import { resolveChatCanvasLayout } from "~/components/chat/chatCanvasLayout";
import { ThreadDetailsCard } from "~/components/chat/ThreadDetailsCard";
import { PopoverCreateHandle } from "~/components/ui/popover";
import { selectThreadPanelOpen, useRightPanelStore } from "~/rightPanelStore";
import "~/index.css";
import { render } from "../../../test/render";
import { AppRail } from "./AppRail";
import { DEFAULT_RAIL_CONFIG, type RailConfig } from "./rail.logic";

const railMock = vi.hoisted(() => ({
  config: null as RailConfig | null,
  canEdit: false,
  save: vi.fn(async (_next: RailConfig) => {}),
}));

vi.mock("./useRailConfig", () => ({
  useRailConfig: () => ({
    config: railMock.config ?? DEFAULT_RAIL_CONFIG,
    loaded: true,
    canEdit: railMock.canEdit,
    save: railMock.save,
  }),
}));
vi.mock("../threadPlan/useThreadPlan", () => ({ useThreadPlanProgress: () => null }));
// Stands in for a second connected environment: the one a pinned browser belongs to.
const pinned = vi.hoisted(() => ({ canOperate: false }));
vi.mock(import("~/state/session"), async (original) => {
  const session = await original();
  return {
    ...session,
    useEnvironmentScope: (environmentId, scope) => {
      const granted = session.useEnvironmentScope(environmentId, scope);
      return environmentId === "pinned-environment" ? pinned.canOperate : granted;
    },
  };
});
vi.mock(import("~/browser/previewRuntime"), async (original) => {
  const runtime = await original();
  return {
    ...runtime,
    usePreviewAvailable: (environmentId) => {
      const available = runtime.usePreviewAvailable(environmentId);
      return environmentId === "pinned-environment" || available;
    },
  };
});

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread-a"),
};
const container = { width: 600, height: 800 };

const popoverOpen = () =>
  selectThreadPanelOpen(
    useRightPanelStore.getState().threadPanelVisibilityByThreadKey,
    threadRef,
    "popover",
  );

function Harness({
  anchor,
  handle,
  height = 800,
  builtins = {},
  panelOverride,
}: {
  anchor: HTMLElement;
  handle: PopoverHandle;
  height?: number;
  builtins?: ComponentProps<typeof AppRail>["builtins"];
  panelOverride?: ComponentProps<typeof AppRail>["panelOverride"];
}) {
  const open = useRightPanelStore((state) =>
    selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, threadRef, "popover"),
  );
  return (
    <ChatCanvasContext
      value={{
        container,
        lane: { padding: 48, minChatWidth: 640 },
        layout: resolveChatCanvasLayout({ container, preview: null }),
        previewKey: null,
        measureDetailsCard: () => {},
        detailsCardTopInset: 0,
        preferredDetailsCard: null,
        detailsCardPlacement: null,
      }}
    >
      <ThreadDetailsCard
        threadRef={threadRef}
        anchor={{ current: anchor }}
        handle={handle}
        contentKey="1"
      >
        {() => <p>Details body</p>}
      </ThreadDetailsCard>
      <div className="flex" style={{ height }}>
        <AppRail
          threadRef={threadRef}
          controls={{
            terminalAvailable: false,
            terminalOpen: false,
            terminalShortcutLabel: null,
            threadPanelOpen: open,
            threadPanelPresentation: "popover",
            threadPanelPopoverHandle: handle,
            threadPanelShortcutLabel: null,
            rightPanelAvailable: false,
            rightPanelOpen: false,
            rightPanelShortcutLabel: null,
            onToggleTerminal: () => {},
            onToggleThreadPanel: () =>
              useRightPanelStore.getState().toggleThreadPanel(threadRef, "popover"),
            onToggleRightPanel: () => {},
          }}
          onActivate={() => {}}
          onCollapse={() => {}}
          builtins={builtins}
          {...(panelOverride ? { panelOverride } : {})}
        />
      </div>
    </ChatCanvasContext>
  );
}

type PopoverHandle = ReturnType<typeof PopoverCreateHandle>;

it("opens and closes the details popover from the rail with one click each", async () => {
  railMock.config = null;
  railMock.canEdit = false;
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  const anchor = document.createElement("div");
  document.body.append(anchor);
  using _anchor = { [Symbol.dispose]: () => anchor.remove() };
  await using _screen = await render(<Harness anchor={anchor} handle={PopoverCreateHandle()} />);
  const details = page.getByRole("button", { name: "Thread details" });

  await userEvent.click(details);
  await expect.element(page.getByText("Details body")).toBeVisible();
  expect(popoverOpen()).toBe(true);

  await userEvent.click(details);
  await expect.element(page.getByText("Details body")).not.toBeInTheDocument();
  expect(popoverOpen()).toBe(false);

  await userEvent.click(details);
  await expect.element(page.getByText("Details body")).toBeVisible();
});

it("lists built-in panels and web apps in the add popover", async () => {
  railMock.config = DEFAULT_RAIL_CONFIG;
  railMock.canEdit = true;
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  const anchor = document.createElement("div");
  document.body.append(anchor);
  using _anchor = { [Symbol.dispose]: () => anchor.remove() };
  await using _screen = await render(<Harness anchor={anchor} handle={PopoverCreateHandle()} />);

  await userEvent.click(page.getByRole("button", { name: "Add apps" }));
  await expect.element(page.getByText("Browser")).toBeVisible();
  expect(page.getByText("Plugin apps").elements()).toHaveLength(0);
  await expect.element(page.getByRole("button", { name: "Add website…" })).toBeVisible();
  expect(page.getByText("Needs you").elements()).toHaveLength(0);
});

it("moves the apps that do not fit into a More apps menu, and shows no menu when all fit", async () => {
  railMock.config = null;
  railMock.canEdit = false;
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  const anchor = document.createElement("div");
  document.body.append(anchor);
  using _anchor = { [Symbol.dispose]: () => anchor.remove() };
  const openDiff = vi.fn();
  const builtins = {
    files: { available: true, open: () => {} },
    diff: { available: true, open: openDiff },
  };
  await using screen = await render(
    <Harness anchor={anchor} handle={PopoverCreateHandle()} height={800} builtins={builtins} />,
  );
  await expect.element(page.getByRole("button", { name: "Diff" })).toBeVisible();
  expect(screen.container.querySelector("[aria-label='More apps']")).toBeNull();

  await screen.rerender(
    <Harness anchor={anchor} handle={PopoverCreateHandle()} height={290} builtins={builtins} />,
  );
  await expect.element(page.getByRole("button", { name: "More apps" })).toBeVisible();
  expect(screen.container.querySelector("[aria-label='Diff']")).toBeNull();

  await userEvent.click(page.getByRole("button", { name: "More apps" }));
  await userEvent.click(page.getByRole("button", { name: "Diff" }));
  expect(openDiff).toHaveBeenCalledOnce();
});

it("judges a pinned browser's web apps by its own environment, not the thread on screen", async () => {
  railMock.config = null;
  railMock.canEdit = false;
  const source: ScopedThreadRef = {
    environmentId: EnvironmentId.make("pinned-environment"),
    threadId: ThreadId.make("thread-b"),
  };
  useBrowserBookmarksStore.setState({
    byEnvironmentId: {
      [source.environmentId]: {
        ...EMPTY_BOOKMARK_LIST,
        loaded: true,
        items: [
          {
            id: "mail",
            title: "Mail",
            url: "https://mail.example.test/",
            hosts: ["mail.example.test"],
            pinToSidebar: true,
          },
        ],
      },
    },
  });
  usePinnedBrowserStore.getState().pin(source);
  using _pin = {
    [Symbol.dispose]: () => {
      usePinnedBrowserStore.getState().unpin();
      useBrowserBookmarksStore.getState().resetForTest();
    },
  };
  const anchor = document.createElement("div");
  document.body.append(anchor);
  using _anchor = { [Symbol.dispose]: () => anchor.remove() };
  const view = (screenThreadCanBrowse: boolean) => (
    <Harness
      anchor={anchor}
      handle={PopoverCreateHandle()}
      builtins={{ browser: { available: screenThreadCanBrowse, open: () => {} } }}
      panelOverride={{ isOpen: true, activeSurfaceId: null, surfaces: [] }}
    />
  );
  const mail = page.getByRole("button", { name: "Mail" });

  pinned.canOperate = true;
  await using screen = await render(view(false));
  await expect.element(mail).not.toHaveAttribute("aria-disabled");

  pinned.canOperate = false;
  await screen.rerender(view(true));
  await expect.element(mail).toHaveAttribute("aria-disabled", "true");
});
