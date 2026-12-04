import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

import { BrowserCompanionShell } from "./BrowserCompanionShell.cn";
import { BrowserCompanionToggle } from "./BrowserCompanionToggle.cn";
import { CompanionPageContext } from "./companionPageContext.cn";
import { PreviewMoreMenu } from "./MoreMenu.cn";
import { companionTabKey, useCompanionStore } from "./companionStore.cn";
import type { CompanionRule } from "./types.cn";

const fixture = vi.hoisted(() => ({
  url: "https://example.com/tracker/1",
  title: "Tracker" as string | null,
  pageUrl: "",
  hostEnabled: true,
  canCall: true,
  views: [] as ReadonlyArray<Record<string, unknown>>,
}));

const PLUGIN_VIEW = {
  pluginId: "demo.tracker",
  pluginName: "Tracker",
  generation: 1,
  viewId: "panel",
  title: "Tracker panel",
  placement: "side-panel",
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
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  usePreparedConnection: (() => ({
    _tag: "Some",
    value: { httpBaseUrl: "https://environment.example.test" },
  })) as never,
}));
vi.mock(import("~/pluginHost/usePluginFocus"), () => ({ usePluginFocus: () => null }));
vi.mock(import("~/pluginHost/useHostApi"), () => ({
  useHostApi: (() => async () => null) as never,
}));
vi.mock(import("~/pluginHost/usePluginHost"), async (original) => ({
  ...(await original()),
  usePluginHostSnapshot: (() => ({
    snapshot: {
      hostEnabled: fixture.hostEnabled,
      registered: 1,
      plugins: [{ id: "demo.tracker", capabilities: [] }],
      views: fixture.views,
      services: [],
    },
    failed: false,
  })) as never,
  useCanCallPluginHost: () => fixture.canCall,
  usePluginHostCall: (() => async (input: { _tag: string }) =>
    input._tag === "readView"
      ? AsyncResult.success({ value: { generation: 1, url: fixture.pageUrl, expiresAt: 0 } })
      : AsyncResult.success({ value: null })) as never,
}));

const threadRef = { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("t-1") };
const tabKey = companionTabKey(threadRef, "tab-1");
const rule: CompanionRule = {
  id: "tracker",
  title: "Tracker",
  urlPattern: "example.com/tracker*",
  autoOpen: true,
  target: {
    kind: "plugin-view",
    pluginId: "demo.tracker",
    viewId: "panel",
    title: "Tracker panel",
  },
};

// The page announces itself, answers pings and reports every browser context the host gives it.
const CONTEXT_PAGE = `<!doctype html><title>companion</title><script>
  window.addEventListener("message", (event) => {
    if (event.source !== parent || event.data?.type !== "t3-view:connect") return;
    const port = event.ports[0];
    port.onmessage = (message) => {
      const body = JSON.parse(message.data);
      if (body._tag === "ping") port.postMessage(JSON.stringify({ _tag: "pong", n: body.n }));
      if (body._tag === "init" || body._tag === "context") {
        parent.postMessage({ type: "test-observe", what: body._tag, text: JSON.stringify(body.context.browser ?? null) }, "*");
      }
    };
  });
  parent.postMessage({ type: "t3-view:ready" }, "*");
</script>`;

function observePage() {
  useCompanionStore.getState().resetForTest();
  fixture.url = "https://example.com/tracker/1";
  fixture.title = "Tracker";
  fixture.hostEnabled = true;
  fixture.canCall = true;
  fixture.views = [PLUGIN_VIEW];
  const url = URL.createObjectURL(new Blob([CONTEXT_PAGE], { type: "text/html" }));
  fixture.pageUrl = url;
  const seen: string[] = [];
  const listen = (event: MessageEvent) => {
    const data = event.data as { type?: string; what?: string; text?: string };
    if (data?.type === "test-observe") seen.push(`${data.what}:${data.text}`);
  };
  window.addEventListener("message", listen);
  return {
    seen,
    [Symbol.dispose]: () => {
      window.removeEventListener("message", listen);
      URL.revokeObjectURL(url);
    },
  };
}

// The revision makes a rerender reach the shell, as a changed address does in the app.
function Harness(props: { readonly revision?: number }) {
  return (
    <BrowserCompanionShell threadRef={threadRef} tabId="tab-1" visible>
      {(pageVisible) => (
        <div
          data-testid="page"
          data-visible={String(pageVisible)}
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
  using _page = observePage();
  await using screen = await render(<Harness />, {
    container: sizedContainer(1000),
    router: false,
  });
  await screen.getByRole("button", { name: "展开伴随侧栏" }).click();
  await expect.element(screen.getByText("选择要叠加的侧栏")).toBeVisible();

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
  using _page = observePage();
  await using screen = await render(<Harness />, { container: sizedContainer(600), router: false });
  await screen.getByRole("button", { name: "展开伴随侧栏" }).click();

  await expect.element(screen.getByRole("button", { name: "返回网页" })).toBeVisible();
  expect(
    document.querySelector("[data-companion-layout]")?.getAttribute("data-companion-layout"),
  ).toBe("swap");
  expect(document.querySelector("[data-testid=page]")?.getAttribute("data-visible")).toBe("false");
  expect(box("[data-companion-page]").width).toBe(0);
  expect(Math.round(box("[data-companion-sidebar]").width)).toBe(600);

  await screen.getByRole("button", { name: "返回网页" }).click();
  expect(document.querySelector("[data-companion-sidebar]")).toBeNull();
  expect(document.querySelector("[data-testid=page]")?.getAttribute("data-visible")).toBe("true");
  expect(box("[data-companion-page]").width).toBeGreaterThan(500);
});

it("stacks the page above the sidebar on a narrow panel in split mode", async () => {
  using _page = observePage();
  useCompanionStore.getState().setNarrowMode("split");
  await using screen = await render(<Harness />, { container: sizedContainer(600), router: false });
  await screen.getByRole("button", { name: "展开伴随侧栏" }).click();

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
  expect(screen.container.querySelector("[aria-label=返回网页]")).toBeNull();
});

it("switches a narrow panel between swap and split from the sidebar's header", async () => {
  using _page = observePage();
  await using screen = await render(<Harness />, { container: sizedContainer(600), router: false });
  await screen.getByRole("button", { name: "展开伴随侧栏" }).click();
  await screen.getByRole("button", { name: "改为上下分屏" }).click();
  expect(useCompanionStore.getState().narrowMode).toBe("split");
  await expect.element(screen.getByRole("button", { name: "改为整页切换" })).toBeVisible();
  expect(document.querySelector("[data-testid=page]")?.getAttribute("data-visible")).toBe("true");
});

it("opens on a matching rule, tells the page its tab, and follows address changes without remounting", async () => {
  using observed = observePage();
  useCompanionStore.getState().addRule(rule);
  await using screen = await render(<Harness />, {
    container: sizedContainer(1000),
    router: false,
  });

  await vi.waitFor(() =>
    expect(observed.seen).toContain(
      `init:${JSON.stringify({ url: "https://example.com/tracker/1", title: "Tracker", tabId: "tab-1" })}`,
    ),
  );
  const frame = screen.container.querySelector("iframe");
  expect(frame).not.toBeNull();

  fixture.url = "https://example.com/tracker/2";
  fixture.title = "Tracker 2";
  await screen.rerender(<Harness revision={1} />);
  await vi.waitFor(() =>
    expect(observed.seen).toContain(
      `context:${JSON.stringify({ url: "https://example.com/tracker/2", title: "Tracker 2", tabId: "tab-1" })}`,
    ),
  );
  expect(screen.container.querySelector("iframe")).toBe(frame);
});

it("stays closed after the user closed it on the same rule, and opens for the next rule", async () => {
  using _page = observePage();
  useCompanionStore.getState().addRule(rule);
  useCompanionStore.getState().addRule({ ...rule, id: "other", urlPattern: "example.com/other*" });
  await using screen = await render(<Harness />, {
    container: sizedContainer(1000),
    router: false,
  });
  await expect.element(screen.getByRole("button", { name: "关闭伴随侧栏" })).toBeVisible();

  await screen.getByRole("button", { name: "关闭伴随侧栏" }).click();
  expect(document.querySelector("[data-companion-sidebar]")).toBeNull();
  fixture.url = "https://example.com/tracker/2";
  await screen.rerender(<Harness revision={2} />);
  expect(document.querySelector("[data-companion-sidebar]")).toBeNull();

  fixture.url = "https://example.com/other/1";
  await screen.rerender(<Harness revision={3} />);
  await vi.waitFor(() => expect(document.querySelector("[data-companion-sidebar]")).not.toBeNull());
});

it("marks a page that has a matching sidebar while it is closed", async () => {
  using _page = observePage();
  useCompanionStore.getState().addRule({ ...rule, autoOpen: false });
  await using screen = await render(<Harness />, {
    container: sizedContainer(1000),
    router: false,
  });
  expect(document.querySelector("[data-companion-sidebar]")).toBeNull();
  expect(document.querySelector("[data-companion-match-dot]")).not.toBeNull();

  await screen.getByRole("button", { name: "展开伴随侧栏（此页有匹配的侧栏）" }).click();
  expect(document.querySelector("[data-companion-sidebar]")).not.toBeNull();
  expect(document.querySelector("[data-companion-match-dot]")).toBeNull();
});

it("remembers the page with its sidebar and forgets it again without closing the sidebar", async () => {
  using _page = observePage();
  await using screen = await render(<Harness />, {
    container: sizedContainer(1000),
    router: false,
  });
  await screen.getByRole("button", { name: "展开伴随侧栏" }).click();
  await screen.getByRole("button", { name: "Tracker panel" }).click();
  await expect.element(screen.getByTitle("Tracker panel")).toBeVisible();

  await screen.getByRole("button", { name: "记住此页：下次打开自动展开此侧栏" }).click();
  expect(useCompanionStore.getState().rules).toMatchObject([
    {
      title: "Tracker",
      urlPattern: "https://example.com/tracker/1",
      autoOpen: true,
      target: { kind: "plugin-view", pluginId: "demo.tracker", viewId: "panel" },
    },
  ]);

  await screen.getByRole("button", { name: "已记住此页，点击取消" }).click();
  expect(useCompanionStore.getState().rules).toEqual([]);
  expect(document.querySelector("[data-companion-sidebar]")).not.toBeNull();
  expect(useCompanionStore.getState().tabs[tabKey]?.open).toBe(true);
});

it("lists saved rules in the panel menu and deletes one", async () => {
  using _page = observePage();
  useCompanionStore.getState().addRule({ ...rule, autoOpen: false });
  await using screen = await render(<Harness />, {
    container: sizedContainer(1000),
    router: false,
  });
  await screen.getByRole("button", { name: "展开伴随侧栏（此页有匹配的侧栏）" }).click();
  await screen.getByRole("button", { name: "Tracker panel" }).click();
  await page.getByRole("menuitem", { name: "取消记住：Tracker" }).click();
  expect(useCompanionStore.getState().rules).toEqual([]);
});

it("explains why a sidebar is unavailable and lets the user pick another", async () => {
  using _page = observePage();
  useCompanionStore.getState().addRule(rule);
  fixture.hostEnabled = false;
  await using screen = await render(<Harness />, {
    container: sizedContainer(1000),
    router: false,
  });
  await expect.element(screen.getByText("插件宿主未开启，无法显示此侧栏。")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "打开插件设置" })).toBeVisible();
  expect(screen.container.querySelector("iframe")).toBeNull();

  fixture.hostEnabled = true;
  fixture.views = [];
  await screen.rerender(<Harness revision={4} />);
  await expect.element(screen.getByText(/不可用/)).toBeVisible();
  await screen.getByRole("button", { name: "更换面板" }).click();
  await expect
    .element(screen.getByText("没有可用的插件视图。请先在设置的「插件」里启用插件宿主与插件。"))
    .toBeVisible();
});

it("explains that a connection without plugin access cannot show a sidebar", async () => {
  using _page = observePage();
  useCompanionStore.getState().addRule(rule);
  fixture.canCall = false;
  await using screen = await render(<Harness />, {
    container: sizedContainer(1000),
    router: false,
  });
  await expect.element(screen.getByText("当前连接无权使用插件视图。")).toBeVisible();
  expect(screen.container.querySelector("iframe")).toBeNull();
});

it("does not steal a narrow swap panel on auto-open, lighting the toggle dot until clicked", async () => {
  using _page = observePage();
  useCompanionStore.getState().addRule(rule);
  await using screen = await render(<Harness />, { container: sizedContainer(600), router: false });

  await expect
    .element(screen.getByRole("button", { name: "展开伴随侧栏（此页有匹配的侧栏）" }))
    .toBeVisible();
  expect(document.querySelector("[data-companion-sidebar]")).toBeNull();
  expect(document.querySelector("[data-testid=page]")?.getAttribute("data-visible")).toBe("true");
  expect(document.querySelector("[data-companion-match-dot]")).not.toBeNull();

  await screen.getByRole("button", { name: "展开伴随侧栏（此页有匹配的侧栏）" }).click();
  await expect.element(screen.getByRole("button", { name: "返回网页" })).toBeVisible();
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
      profileName={undefined}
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
