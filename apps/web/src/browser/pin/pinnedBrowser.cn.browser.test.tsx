import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { BrowserQuoteMenu } from "~/browser/quote/BrowserQuoteMenu.cn";
import { ToastProvider } from "~/components/ui/toast";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useRightPanelSheetLayout } from "~/hooks/useRightPanelSheetLayout";
import { reconcilePreviewServerSessions, resetPreviewStateForTests } from "~/previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { act, render } from "../../../test/render";
import { BrowserPinButton } from "./BrowserPinButton.cn";
import {
  BrowserComposerContext,
  PINNED_BROWSER_STORAGE_KEY,
  PINNED_BROWSER_WIDTH_STORAGE_KEY,
  usePinnedBrowserStore,
} from "./pinnedBrowserStore.cn";
import { usePinnedBrowserHost } from "./usePinnedBrowserHost.cn";

const env = EnvironmentId.make("pin-test");
const owner = scopeThreadRef(env, ThreadId.make("owner"));
const other = scopeThreadRef(env, ThreadId.make("other"));
const pinButton = () =>
  page.getByRole("button", { name: "Pin to window (keep visible across threads)" });
const unpinButton = () => page.getByRole("button", { name: "Unpin from window" });

function Panel({ current }: { readonly current: ScopedThreadRef }) {
  const host = usePinnedBrowserHost({
    activeThreadRef: current,
    embedded: false,
    poppedOut: false,
    prefersPlanSidebarSheet: useRightPanelSheetLayout(),
  });
  const own = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, current),
  );
  const panel = host.overlayActive ? host.panelState : own;
  const source = host.overlayActive ? host.sourceThreadRef : current;
  return (
    <>
      <output>{panel.activeSurfaceId}</output>
      {source && panel.activeSurfaceId?.startsWith("browser:") ? (
        <BrowserPinButton threadRef={source} tabId={panel.activeSurfaceId.slice(8)} />
      ) : null}
    </>
  );
}

async function setup() {
  vi.stubGlobal("desktopBridge", {
    preview: {},
    getLocalEnvironmentEnabled: () => true,
    getLocalEnvironmentBootstraps: () => [],
  });
  await page.viewport(1440, 900);
  usePinnedBrowserStore.getState().unpin();
  const panels = useRightPanelStore.getState();
  panels.open(owner, "files");
  panels.openBrowser(owner, "one");
  panels.openBrowser(owner, "two");
  panels.open(other, "diff");
  return {
    [Symbol.dispose]() {
      vi.unstubAllGlobals();
      resetPreviewStateForTests();
      usePinnedBrowserStore.getState().unpin();
      useRightPanelStore.setState({ byThreadKey: {} });
    },
  };
}

it("keeps the selected browser and its width across A → B → A and restores the other panel", async () => {
  using _fixture = await setup();
  localStorage.setItem("t3code:preview-panel-width:" + scopedThreadKey(owner), "640");
  await using screen = await render(<Panel current={owner} />);
  await userEvent.click(pinButton());
  expect(localStorage.getItem(PINNED_BROWSER_STORAGE_KEY)).toContain("owner");
  expect(localStorage.getItem(PINNED_BROWSER_WIDTH_STORAGE_KEY)).toBe("640");
  await screen.rerender(<Panel current={other} />);
  await expect.element(page.getByRole("status")).toHaveTextContent("browser:two");
  await act(() => useRightPanelStore.getState().activateSurface(owner, "browser:one"));
  await screen.rerender(<Panel current={owner} />);
  await expect.element(page.getByRole("status")).toHaveTextContent("browser:one");
  await screen.rerender(<Panel current={other} />);
  await userEvent.click(unpinButton());
  await expect.element(page.getByRole("status")).toHaveTextContent("diff");
});

it("restores the pin from storage, pauses on narrow screens, and releases it on last close", async () => {
  using _fixture = await setup();
  usePinnedBrowserStore.getState().pin(owner);
  const stored = localStorage.getItem(PINNED_BROWSER_STORAGE_KEY)!;
  usePinnedBrowserStore.getState().unpin();
  localStorage.setItem(PINNED_BROWSER_STORAGE_KEY, stored);
  await usePinnedBrowserStore.persist.rehydrate();
  await using _screen = await render(<Panel current={other} />);
  await expect.element(unpinButton()).toBeVisible();
  await page.viewport(840, 900);
  await expect.element(page.getByRole("status")).toHaveTextContent("diff");
  await page.viewport(1440, 900);
  await expect.element(unpinButton()).toBeVisible();
  await act(() =>
    useRightPanelStore.getState().closeSurfaces(owner, ["browser:one", "browser:two"]),
  );
  await expect.element(page.getByRole("status")).toHaveTextContent("diff");
  expect(usePinnedBrowserStore.getState().sourceThreadRef).toBeNull();
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, owner).surfaces.map(
      (s) => s.kind,
    ),
  ).toEqual(["files"]);
});

it("quotes the pinned page and appends the preset to the visible chat only", async () => {
  using _state = { [Symbol.dispose]: resetPreviewStateForTests };
  reconcilePreviewServerSessions(owner, {
    serverEpoch: "epoch",
    revision: 1,
    sessions: [
      {
        threadId: owner.threadId,
        tabId: "two",
        runtime: "desktop",
        navStatus: { _tag: "Success", url: "https://example.com/page", title: "Source page" },
        canGoBack: false,
        canGoForward: false,
        updatedAt: "2026-12-13T00:00:00.000Z",
      },
    ],
  });
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <ToastProvider>
        <BrowserComposerContext value={other}>
          <BrowserQuoteMenu threadRef={owner} tabId="two" />
        </BrowserComposerContext>
      </ToastProvider>
    </AppAtomRegistryProvider>,
  );
  await userEvent.click(page.getByRole("button", { name: "AI: share page with a thread" }));
  await userEvent.click(page.getByText("Summarize page"));
  const draft = (ref: ScopedThreadRef) => useComposerDraftStore.getState().getComposerDraft(ref);
  await vi.waitFor(() => expect(draft(other)?.prompt).toContain("请用中文总结"));
  expect(draft(other)?.reviewComments).toHaveLength(1);
  expect(draft(owner)?.reviewComments ?? []).toHaveLength(0);
  expect(draft(owner)?.prompt ?? "").toBe("");
});

it("keeps background changes out of view but reveals files and links opened by the current chat", async () => {
  using _fixture = await setup();
  const panels = useRightPanelStore.getState();
  usePinnedBrowserStore.getState().pin(owner);
  await using _screen = await render(<Panel current={other} />);
  await act(() =>
    panels.openFile(scopeThreadRef(env, ThreadId.make("background")), "unrelated.md"),
  );
  await expect.element(unpinButton()).toBeVisible();
  await act(() => panels.openFile(other, "notes.md"));
  expect(usePinnedBrowserStore.getState().sourceThreadRef).toBeNull();
  await expect.element(page.getByRole("status")).toHaveTextContent("file:notes.md");
  await act(() => usePinnedBrowserStore.getState().pin(owner));
  await expect.element(unpinButton()).toBeVisible();
  await act(() => panels.openBrowser(other, "html-link"));
  expect(usePinnedBrowserStore.getState().sourceThreadRef).toBeNull();
  await expect.element(page.getByRole("status")).toHaveTextContent("browser:html-link");
});
