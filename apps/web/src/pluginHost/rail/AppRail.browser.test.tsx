import {
  DEFAULT_RAIL_CONFIG,
  EnvironmentId,
  ThreadId,
  type PluginHostSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { ChatCanvasContext } from "~/components/chat/ChatCanvasContext";
import { resolveChatCanvasLayout } from "~/components/chat/chatCanvasLayout";
import { ThreadDetailsCard } from "~/components/chat/ThreadDetailsCard";
import { PopoverCreateHandle } from "~/components/ui/popover";
import { selectThreadPanelOpen, useRightPanelStore } from "~/rightPanelStore";
import "~/index.css";
import { render } from "../../../test/render";
import { AppRail } from "./AppRail";

const hostMock = vi.hoisted(() => ({
  snapshot: null as PluginHostSnapshot | null,
}));

vi.mock("../usePluginHost", () => ({
  usePluginHostSnapshot: () => ({ snapshot: hostMock.snapshot, failed: false }),
  useCanCallPluginHost: () => false,
  usePluginHostAction: () => async () => ({ _tag: "Success" }),
  usePluginHostCall: () => async () => ({ _tag: "Failure" }),
}));
vi.mock("../threadPlan/useThreadPlan", () => ({ useThreadPlanProgress: () => null }));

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
}: {
  anchor: HTMLElement;
  handle: PopoverHandle;
  height?: number;
  builtins?: ComponentProps<typeof AppRail>["builtins"];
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
        />
      </div>
    </ChatCanvasContext>
  );
}

type PopoverHandle = ReturnType<typeof PopoverCreateHandle>;

it("opens and closes the details popover from the rail with one click each", async () => {
  hostMock.snapshot = null;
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

it("hides legacy needsYou and web items from the rail and the add popover", async () => {
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  hostMock.snapshot = {
    hostEnabled: false,
    registered: 0,
    plugins: [],
    views: [],
    services: [],
    rail: {
      enabled: true,
      items: [
        ...DEFAULT_RAIL_CONFIG.items,
        { _tag: "builtin", id: "needsYou" },
        { _tag: "web", id: "legacy-web", title: "Legacy Web", url: "https://legacy.example.com/" },
      ],
    },
  };
  const anchor = document.createElement("div");
  document.body.append(anchor);
  using _anchor = { [Symbol.dispose]: () => anchor.remove() };
  await using screen = await render(<Harness anchor={anchor} handle={PopoverCreateHandle()} />);

  expect(screen.container.querySelector("[aria-label='Needs you']")).toBeNull();
  expect(screen.container.querySelector("[aria-label='Legacy Web']")).toBeNull();
  await userEvent.click(page.getByRole("button", { name: "Add apps" }));
  await expect.element(page.getByText("Browser")).toBeVisible();
  expect(page.getByText("Needs you").elements()).toHaveLength(0);
  expect(page.getByText("Legacy Web").elements()).toHaveLength(0);
  expect(page.getByText("Web apps").elements()).toHaveLength(0);
  expect(page.getByText("Add web app…").elements()).toHaveLength(0);
});

it("moves the apps that do not fit into a More apps menu, and shows no menu when all fit", async () => {
  hostMock.snapshot = null;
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
