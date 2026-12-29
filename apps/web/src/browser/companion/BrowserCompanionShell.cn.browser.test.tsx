// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

import { BrowserCompanionShell } from "./BrowserCompanionShell.cn";
import { BrowserCompanionToggle } from "./BrowserCompanionToggle.cn";
import { CompanionPageContext } from "./companionPageContext.cn";
import { PreviewMoreMenu } from "./MoreMenu.cn";
import { companionTabKey, useCompanionStore } from "./companionStore.cn";
import type { AvailableCompanionTarget, CompanionRule, CompanionTarget } from "./types.cn";

const fixture = vi.hoisted(() => ({
  url: "https://example.com/tracker/1",
  title: "Tracker" as string | null,
  available: [] as ReadonlyArray<AvailableCompanionTarget>,
}));

const DIRECT_FEED_TARGET: CompanionTarget = {
  kind: "direct-feed",
  feedId: "demo.feed",
};

vi.mock(import("~/previewStateStore"), async (original) => ({
  ...(await original()),
  useThreadPreviewState: (() => ({
    activeTabId: "tab-1",
    serverEpoch: null,
    desktopByTabId: {},
    sessions: {
      "tab-1": {
        tabId: "tab-1",
        runtime: "desktop",
        navStatus: { _tag: "Success", url: fixture.url, title: fixture.title },
      },
    },
  })) as never,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useThreadShell: (() => ({ projectId: "project-1", worktreePath: "/work/repo" })) as never,
  useProject: (() => ({ workspaceRoot: "/work/root" })) as never,
}));
vi.mock(import("./companionAdapters.cn"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    getAvailableCompanionTargets: () => fixture.available,
    CompanionTargetView: (props: Parameters<typeof actual.CompanionTargetView>[0]) => {
      if (props.target.kind === "direct-feed") {
        return (
          <div data-testid="direct-feed-view" data-page-url={props.page.url}>
            {`Feed ${props.target.feedId}: ${props.page.url}`}
          </div>
        );
      }
      return actual.CompanionTargetView(props);
    },
  };
});

const threadRef = { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("t-1") };
const tabKey = companionTabKey(threadRef, "tab-1");
const feedRule: CompanionRule = {
  id: "tracker",
  title: "Tracker",
  urlPattern: "example.com/tracker*",
  autoOpen: true,
  target: DIRECT_FEED_TARGET,
};
const legacyPluginRule: CompanionRule = {
  id: "legacy-plugin",
  title: "Legacy Tracker",
  urlPattern: "example.com/tracker*",
  autoOpen: true,
  target: {
    kind: "plugin-view",
    pluginId: "demo.tracker",
    viewId: "panel",
    title: "Tracker panel",
  },
};

function resetFixture() {
  useCompanionStore.getState().resetForTest();
  fixture.url = "https://example.com/tracker/1";
  fixture.title = "Tracker";
  fixture.available = [{ target: DIRECT_FEED_TARGET, label: "Tracker feed" }];
}

function Harness(props: { readonly revision?: number }) {
  return (
    <BrowserCompanionShell threadRef={threadRef} tabId="tab-1" visible>
      {(pageVisible, covered) => (
        <div
          data-testid="page"
          data-visible={String(pageVisible)}
          data-covered={String(covered)}
          data-revision={props.revision}
          className="min-h-0 flex-1"
        >
          <BrowserCompanionToggle threadRef={threadRef} tabId="tab-1" />
        </div>
      )}
    </BrowserCompanionShell>
  );
}

function sizedContainer(width: number) {
  const container = document.createElement("div");
  container.style.cssText = `display:flex;flex-direction:column;width:${width}px;height:500px`;
  return container;
}

const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();

it("puts the sidebar beside the page on a wide panel, and the page stays visible", async () => {
  resetFixture();
  await using screen = await render(<Harness />, {
    container: sizedContainer(1000),
    router: false,
  });
  await screen.getByRole("button", { name: "Open companion sidebar" }).click();
  await expect.element(screen.getByText("Choose a sidebar to overlay")).toBeVisible();

  const web = box("[data-companion-page]");
  const side = box("[data-companion-sidebar]");
  expect(
    document.querySelector("[data-companion-layout]")?.getAttribute("data-companion-layout"),
  ).toBe("wide");
  expect(web.width).toBeGreaterThan(300);
  expect(Math.round(side.width)).toBe(360);
  expect(side.left).toBeGreaterThanOrEqual(web.right - 1);
  expect(Math.round(side.top)).toBe(Math.round(web.top));
  expect(document.querySelector("[data-testid=page]")?.getAttribute("data-visible")).toBe("true");
});

it("hides the page and offers the way back on a narrow panel in swap mode", async () => {
  resetFixture();
  await using screen = await render(<Harness />, { container: sizedContainer(600), router: false });
  await screen.getByRole("button", { name: "Open companion sidebar" }).click();

  await expect.element(screen.getByRole("button", { name: "Back to page" })).toBeVisible();
  expect(
    document.querySelector("[data-companion-layout]")?.getAttribute("data-companion-layout"),
  ).toBe("swap");
  expect(document.querySelector("[data-testid=page]")?.getAttribute("data-visible")).toBe("false");
  // Covered, not gone: it keeps its size for a streamed page, and cannot be seen or focused.
  expect(document.querySelector("[data-testid=page]")?.getAttribute("data-covered")).toBe("true");
  expect(Math.round(box("[data-companion-page]").width)).toBe(600);
  const page = document.querySelector<HTMLElement>("[data-companion-page]")!;
  expect(getComputedStyle(page).visibility).toBe("hidden");
  expect(page.inert).toBe(true);
  expect(Math.round(box("[data-companion-sidebar]").width)).toBe(600);

  await screen.getByRole("button", { name: "Back to page" }).click();
  expect(document.querySelector("[data-companion-sidebar]")).toBeNull();
  expect(document.querySelector("[data-testid=page]")?.getAttribute("data-visible")).toBe("true");
  expect(box("[data-companion-page]").width).toBeGreaterThan(500);
});

it("stacks the page above the sidebar on a narrow panel in split mode", async () => {
  resetFixture();
  useCompanionStore.getState().setNarrowMode("split");
  await using screen = await render(<Harness />, { container: sizedContainer(600), router: false });
  await screen.getByRole("button", { name: "Open companion sidebar" }).click();

  expect(
    document.querySelector("[data-companion-layout]")?.getAttribute("data-companion-layout"),
  ).toBe("split");
  const web = box("[data-companion-page]");
  const side = box("[data-companion-sidebar]");
  expect(document.querySelector("[data-testid=page]")?.getAttribute("data-visible")).toBe("true");
  expect(web.height).toBeGreaterThan(100);
  expect(side.height).toBeGreaterThan(100);
  expect(side.top).toBeGreaterThanOrEqual(web.bottom - 1);
  expect(Math.round(side.width)).toBe(600);
  expect(screen.container.querySelector('[aria-label="Back to page"]')).toBeNull();
});

it("switches a narrow panel between swap and split from the sidebar's header", async () => {
  resetFixture();
  await using screen = await render(<Harness />, { container: sizedContainer(600), router: false });
  await screen.getByRole("button", { name: "Open companion sidebar" }).click();
  await screen.getByRole("button", { name: "Switch to split view" }).click();
  expect(useCompanionStore.getState().narrowMode).toBe("split");
  await expect.element(screen.getByRole("button", { name: "Switch to full view" })).toBeVisible();
  expect(document.querySelector("[data-testid=page]")?.getAttribute("data-visible")).toBe("true");
});

it("opens on a matching rule and updates page context without unmounting the sidebar", async () => {
  resetFixture();
  useCompanionStore.getState().addRule(feedRule);
  await using screen = await render(<Harness />, {
    container: sizedContainer(1000),
    router: false,
  });

  await expect
    .element(screen.getByTestId("direct-feed-view"))
    .toHaveAttribute("data-page-url", "https://example.com/tracker/1");

  fixture.url = "https://example.com/tracker/2";
  fixture.title = "Tracker 2";
  await screen.rerender(<Harness revision={1} />);
  await expect
    .element(screen.getByTestId("direct-feed-view"))
    .toHaveAttribute("data-page-url", "https://example.com/tracker/2");
});

it("stays closed after the user closed it on the same rule, and opens for the next rule", async () => {
  resetFixture();
  useCompanionStore.getState().addRule(feedRule);
  useCompanionStore.getState().addRule({
    ...feedRule,
    id: "other",
    urlPattern: "example.com/other*",
  });
  await using screen = await render(<Harness />, {
    container: sizedContainer(1000),
    router: false,
  });
  await expect
    .element(screen.getByRole("button", { name: "Close companion sidebar" }))
    .toBeVisible();

  await screen.getByRole("button", { name: "Close companion sidebar" }).click();
  expect(document.querySelector("[data-companion-sidebar]")).toBeNull();
  fixture.url = "https://example.com/tracker/2";
  await screen.rerender(<Harness revision={2} />);
  expect(document.querySelector("[data-companion-sidebar]")).toBeNull();

  fixture.url = "https://example.com/other/1";
  await screen.rerender(<Harness revision={3} />);
  await vi.waitFor(() => expect(document.querySelector("[data-companion-sidebar]")).not.toBeNull());
});

it("marks a page that has a matching sidebar while it is closed", async () => {
  resetFixture();
  useCompanionStore.getState().addRule({ ...feedRule, autoOpen: false });
  await using screen = await render(<Harness />, {
    container: sizedContainer(1000),
    router: false,
  });
  expect(document.querySelector("[data-companion-sidebar]")).toBeNull();
  expect(document.querySelector("[data-companion-match-dot]")).not.toBeNull();

  await screen.getByRole("button", { name: "Open companion sidebar (matching panel)" }).click();
  expect(document.querySelector("[data-companion-sidebar]")).not.toBeNull();
  expect(document.querySelector("[data-companion-match-dot]")).toBeNull();
});

it("remembers the page with its sidebar and forgets it again without closing the sidebar", async () => {
  resetFixture();
  await using screen = await render(<Harness />, {
    container: sizedContainer(1000),
    router: false,
  });
  await screen.getByRole("button", { name: "Open companion sidebar" }).click();
  await screen.getByRole("button", { name: "Tracker feed" }).click();
  await expect.element(screen.getByTestId("direct-feed-view")).toBeVisible();

  await screen
    .getByRole("button", { name: "Remember this page and open its sidebar automatically" })
    .click();
  expect(useCompanionStore.getState().rules).toMatchObject([
    {
      title: "Tracker",
      urlPattern: "https://example.com/tracker/1",
      autoOpen: true,
      target: DIRECT_FEED_TARGET,
    },
  ]);

  await screen.getByRole("button", { name: "Page remembered. Click to forget." }).click();
  expect(useCompanionStore.getState().rules).toEqual([]);
  expect(document.querySelector("[data-companion-sidebar]")).not.toBeNull();
  expect(useCompanionStore.getState().tabs[tabKey]?.open).toBe(true);
});

it("lists saved rules in the panel menu and deletes one", async () => {
  resetFixture();
  useCompanionStore.getState().addRule({ ...feedRule, autoOpen: false });
  await using screen = await render(<Harness />, {
    container: sizedContainer(1000),
    router: false,
  });
  await screen.getByRole("button", { name: "Open companion sidebar (matching panel)" }).click();
  await screen.getByRole("button", { name: "Tracker feed" }).click();
  await page.getByRole("menuitem", { name: "Forget: Tracker" }).click();
  expect(useCompanionStore.getState().rules).toEqual([]);
});

it("shows an unavailable notice for legacy plugin-view rules and lets the user change target", async () => {
  resetFixture();
  fixture.available = [];
  useCompanionStore.getState().addRule(legacyPluginRule);
  await using screen = await render(<Harness />, {
    container: sizedContainer(1000),
    router: false,
  });
  await expect
    .element(screen.getByText("“Tracker panel” is unavailable because its view host was removed."))
    .toBeVisible();
  expect(screen.container.querySelector("iframe")).toBeNull();

  await screen.getByRole("button", { name: "Change panel" }).click();
  await expect
    .element(screen.getByText("No companion sidebar panels are available."))
    .toBeVisible();
});

it("does not steal a narrow swap panel on auto-open, lighting the toggle dot until clicked", async () => {
  resetFixture();
  useCompanionStore.getState().addRule(feedRule);
  await using screen = await render(<Harness />, { container: sizedContainer(600), router: false });

  await expect
    .element(screen.getByRole("button", { name: "Open companion sidebar (matching panel)" }))
    .toBeVisible();
  expect(document.querySelector("[data-companion-sidebar]")).toBeNull();
  expect(document.querySelector("[data-testid=page]")?.getAttribute("data-visible")).toBe("true");
  expect(document.querySelector("[data-companion-match-dot]")).not.toBeNull();

  await screen.getByRole("button", { name: "Open companion sidebar (matching panel)" }).click();
  await expect.element(screen.getByRole("button", { name: "Back to page" })).toBeVisible();
  expect(document.querySelector("[data-testid=page]")?.getAttribute("data-visible")).toBe("false");
});

it("adds the sidebar toggle beside the preview menu only inside a companion page", async () => {
  const menu = (
    <PreviewMoreMenu
      enabled
      actions={{} as never}
      zoomFactor={1}
      colorScheme="system"
      deviceToolbarVisible={false}
      onToggleDeviceToolbar={() => {}}
      nativePictureInPicture={false}
      profileLabel={undefined}
    />
  );
  await using plain = await render(menu, { router: false });
  expect(plain.container.querySelector("[data-companion-toggle]")).toBeNull();
  await plain.rerender(
    <CompanionPageContext value={{ threadRef, tabId: "tab-1" }}>{menu}</CompanionPageContext>,
  );
  expect(plain.container.querySelector("[data-companion-toggle]")).not.toBeNull();
  await expect.element(plain.getByRole("button", { name: "Preview menu" })).toBeVisible();
});
