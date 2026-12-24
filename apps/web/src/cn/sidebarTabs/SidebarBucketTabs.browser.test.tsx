// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import Sidebar from "~/components/Sidebar";
import { SidebarProvider } from "~/components/ui/sidebar";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import "~/index.css";
import { useProjects, useQuietThreadShells } from "~/state/entities";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "~/state/environments";
import * as shelfHooks from "~/state/olderSettledShelf";
import { makeThreadFixture } from "~/test-fixtures";
import type { Project } from "~/types";
import { useUiStateStore } from "~/uiStateStore";
import { act, render } from "../../../test/render";
import { useAutoTagRulesStore } from "./autoTagRulesStore.cn";
import {
  SIDEBAR_EXCLUDED_TAGS_KEY,
  SIDEBAR_TAG_TABS_KEY,
  SIDEBAR_VIEW_STATE_KEY,
} from "./sidebarTabs.logic";

const mocks = vi.hoisted(() => ({
  hostCall: vi.fn(),
}));

vi.mock("~/state/entities", { spy: true });
vi.mock("~/state/environments", { spy: true });
vi.mock("~/state/olderSettledShelf", { spy: true });
vi.mock("~/hooks/useThreadRouteTarget", { spy: true });
vi.mock("~/components/sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));
vi.mock("../usePluginHost", () => ({
  usePluginHostCall: () => mocks.hostCall,
}));
vi.mock("~/fileContextMenu", () => ({
  useFileContextMenu: () => ({
    capabilities: { canOpenDefault: false },
    activate: vi.fn(),
  }),
}));

const ENV_A = EnvironmentId.make("environment-a");

function installNeutralAutoTagRules(stack: DisposableStack) {
  useAutoTagRulesStore.getState().setRulesForTest([
    {
      tag: "WORK",
      titlePatterns: [
        "^\\d{4}_(?:[A-Za-z][A-Za-z0-9]*-\\d+\\s+)?(?:demo-ops|acme|batch|work)(?![A-Za-z0-9-])",
        "(?<![a-z0-9])(?:ACME|DEMO)-\\d+(?![a-z0-9])",
      ],
      projectNamePatterns: ["^demo-work$"],
    },
  ]);
  stack.defer(() => useAutoTagRulesStore.getState().resetForTest());
}

function makeProject(id: string, title: string, workspaceRoot: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: ENV_A,
    title,
    workspaceRoot,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

function makeTaggedThread(id: string, projectId: ProjectId, title: string, tags: string[]) {
  const base = makeThreadFixture({ environmentId: ENV_A, id: ThreadId.make(id), projectId, title });
  return { ...base, source: { ...base.source, tags } };
}

function altClick(element: Element) {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, altKey: true }));
}

it("uses single-panel tag filters with no bucket tablist and pins the isolated-work tag first", async () => {
  using stack = new DisposableStack();
  installNeutralAutoTagRules(stack);
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });

  const workProject = makeProject("proj-work", "demo-work", "/Users/me/demo-work");
  const ossProject = makeProject("proj-oss", "opencvs", "/Users/me/opencvs");
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV_A);
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([ENV_A]);
  vi.mocked(useProjects).mockReturnValue([workProject, ossProject]);

  const threads = [
    makeTaggedThread("t-work-active", workProject.id, "1204_ACME-564 停用菜单", []),
    {
      ...makeTaggedThread("t-oss-1", ossProject.id, "opencvs CLI 修复", ["开源"]),
      hasPendingApprovals: true,
    },
    makeTaggedThread("t-oss-2", ossProject.id, "opencvs 测试补全", ["开源"]),
  ];
  vi.mocked(useQuietThreadShells).mockReturnValue(threads);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);

  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
    { router: "/" },
  );

  // No separate bucket tablist row
  expect(screen.container.querySelector('[role="tablist"][aria-label="侧栏分桶"]')).toBeNull();
  expect(screen.container.textContent).not.toContain("GTD");
  expect(mocks.hostCall).not.toHaveBeenCalled();

  // #WORK is pinned first even though #开源 has more active threads
  const tagButtons = Array.from(
    screen.container.querySelectorAll("[data-sidebar-tag-filters] button"),
  );
  expect(tagButtons.map((button) => button.textContent)).toEqual(["#WORK1", "#开源2"]);

  const ossTag = screen.getByRole("button", { name: /#开源/ });
  const ossStatus = ossTag.getByTestId("sidebar-tag-status");
  const workTag = screen.getByRole("button", { name: /#WORK/ });
  await userEvent.click(workTag);
  await expect.element(workTag).toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByText("1204_ACME-564 停用菜单")).toBeVisible();
  await expect.element(screen.getByText("opencvs CLI 修复")).not.toBeInTheDocument();
  await expect.element(ossStatus).toBeVisible();
  await userEvent.hover(ossTag);
  await expect.element(page.getByText("有 1 个会话需要处理")).toBeVisible();
  await userEvent.unhover(ossTag);

  await userEvent.click(workTag);
  await expect.element(workTag).toHaveAttribute("aria-pressed", "false");
  await expect.element(screen.getByText("opencvs CLI 修复")).toBeVisible();
  await userEvent.click(ossTag);
  await expect.element(ossStatus).not.toBeInTheDocument();
});

it("switches pinned views directly, keeps global exclusions, and manages pins from one control", async () => {
  using stack = new DisposableStack();
  installNeutralAutoTagRules(stack);
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });
  stack.defer(() => {
    localStorage.removeItem(SIDEBAR_TAG_TABS_KEY);
    localStorage.removeItem(SIDEBAR_EXCLUDED_TAGS_KEY);
    sessionStorage.removeItem(SIDEBAR_VIEW_STATE_KEY);
  });
  const project = makeProject("proj-tabs", "demo", "/Users/me/demo");
  const otherProject = makeProject("proj-external", "external", "/Users/me/external");
  const multi = makeTaggedThread("both", project.id, "双标签计划", ["团队", "写作"]);
  const writing = makeTaggedThread("writing", project.id, "独立写作", ["写作"]);
  const external = makeTaggedThread("external", otherProject.id, "外部会话", []);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV_A);
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([ENV_A]);
  vi.mocked(useProjects).mockReturnValue([project, otherProject]);
  vi.mocked(useQuietThreadShells).mockReturnValue([multi, writing, external]);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  const sidebar = () => (
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>
  );
  await using screen = await render(sidebar(), { router: "/" });

  const manager = screen.getByRole("button", { name: "管理标签页" });
  await manager.click();
  await page.getByRole("button", { name: "固定 #团队", exact: true }).click();
  await page.getByRole("button", { name: "固定 #写作", exact: true }).click();
  await page.getByRole("button", { name: "上移 #写作", exact: true }).click();
  await userEvent.keyboard("{Escape}");
  const views = screen.locator.getByRole("group", { name: "标签页", exact: true });
  const team = views.getByRole("button", { name: /#团队/ });
  const all = views.getByRole("button", { name: "全部", exact: true });
  await expect.element(team).toBeVisible();
  expect(screen.container.querySelector("[data-sidebar-tag-filters] button")).toBeNull();
  expect(JSON.parse(localStorage.getItem(SIDEBAR_TAG_TABS_KEY)!)).toEqual({
    pinnedTags: ["写作", "团队"],
  });

  await userEvent.click(team, { button: "right" });
  await expect.element(screen.getByText("双标签计划")).not.toBeInTheDocument();
  await expect.element(screen.getByText("独立写作")).toBeVisible();

  const search = screen.getByRole("combobox", { name: "Search threads" });
  await userEvent.fill(search, "独立");
  await userEvent.click(team);
  await expect.element(team).toHaveAttribute("aria-current", "page");
  await expect.element(search).toHaveValue("");
  await expect.element(screen.getByText("双标签计划")).toBeVisible();
  await expect.element(screen.getByText("独立写作")).not.toBeInTheDocument();

  const previousScopeKeys = useUiStateStore.getState().sidebarProjectScopeKeys;
  stack.defer(() => useUiStateStore.getState().setSidebarProjectScopeKeys(previousScopeKeys));
  const scopeKeys = [ENV_A + ":" + project.workspaceRoot];
  await act(() => useUiStateStore.getState().setSidebarProjectScopeKeys(scopeKeys));
  await expect.element(screen.getByRole("combobox", { name: "Projects: demo" })).toBeVisible();
  vi.mocked(useThreadRouteTarget).mockReturnValue({
    kind: "server",
    threadRef: scopeThreadRef(ENV_A, external.id),
  });
  await screen.rerender(sidebar());
  expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual(scopeKeys);
  await expect.element(screen.getByText("不属于当前标签页")).toBeVisible();
  await expect.element(screen.getByText("外部会话")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "添加标签", exact: true })).toBeVisible();

  await userEvent.click(all);
  await expect.element(screen.getByText("不属于当前标签页")).not.toBeInTheDocument();
  await expect.element(screen.getByText("双标签计划")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "清除", exact: true }).click();
  await expect.element(screen.getByText("双标签计划")).toBeVisible();
  await manager.click();
  await page.getByRole("button", { name: "取消固定 #团队", exact: true }).click();
  await expect.element(team).not.toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem(SIDEBAR_TAG_TABS_KEY)!)).toEqual({ pinnedTags: ["写作"] });
});

it("loads one older batch per click in a tag view, including from an empty shelf", async () => {
  using stack = new DisposableStack();
  installNeutralAutoTagRules(stack);
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });
  const settledExpandedKey = "t3code:sidebar:settled-expanded";
  stack.defer(() => {
    localStorage.removeItem(settledExpandedKey);
    localStorage.removeItem(SIDEBAR_TAG_TABS_KEY);
    sessionStorage.removeItem(SIDEBAR_VIEW_STATE_KEY);
  });
  localStorage.setItem(settledExpandedKey, "false");
  localStorage.setItem(SIDEBAR_TAG_TABS_KEY, JSON.stringify({ pinnedTags: ["团队", "写作"] }));
  sessionStorage.setItem(
    SIDEBAR_VIEW_STATE_KEY,
    JSON.stringify({ activeView: "tag:团队", lastByView: {} }),
  );

  const project = makeProject("proj-history", "history", "/Users/me/history");
  const before = "2026-01-02T00:00:00.000Z";
  const grow = vi.fn<(pages: ReadonlyMap<EnvironmentId, number>) => void>();
  const retry = vi.fn();
  let pages = new Map<EnvironmentId, number>();
  let status: "ready" | "pending" | "failed" = "ready";
  let frontier: { settledAt: string } | null = { settledAt: before };
  const unload = vi.fn(() => 500);
  using shelf = vi.spyOn(shelfHooks, "useOlderSettledShelf").mockImplementation((input) => ({
    visibleCount: input.expanded ? input.visibleCount : 0,
    pages: input.expanded ? pages : new Map(),
    environments: new Map([
      [
        ENV_A,
        {
          older: { before, beforeMs: Date.parse(before), counts: new Map([[project.id, 500]]) },
          pages: { reads: [], frontier, status },
        },
      ],
    ]),
    grow,
    retry,
    isListed: () => false,
    unloadedCount: unload,
    loading: status === "pending",
    failed: status === "failed",
  }));
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV_A);
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([ENV_A]);
  vi.mocked(useProjects).mockReturnValue([project]);
  vi.mocked(useQuietThreadShells).mockReturnValue([]);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  const sidebar = () => (
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>
  );
  await using screen = await render(sidebar(), { router: "/" });
  const empty = screen.getByText("当前标签页暂无匹配的会话");
  const toggle = screen.getByTestId("sidebar-settled-shelf-toggle");
  const more = screen.getByRole("button", { name: "显示更早的会话" });
  await expect.element(empty).toBeVisible();
  await expect.element(toggle.getByText("0", { exact: true })).toBeVisible();
  await expect.element(more).not.toBeInTheDocument();
  await toggle.click();
  await expect.element(more).toBeVisible();
  expect(shelf).toHaveBeenLastCalledWith(
    expect.objectContaining({ expanded: true, visibleCount: 0 }),
  );
  expect(unload).not.toHaveBeenCalled();
  expect(grow).not.toHaveBeenCalled();

  await more.click();
  expect(grow).toHaveBeenNthCalledWith(1, new Map([[ENV_A, 1]]));
  pages = new Map([[ENV_A, 1]]);
  status = "pending";
  await screen.rerender(sidebar());
  await expect
    .element(screen.getByRole("button", { name: "Loading", exact: true }))
    .toHaveAttribute("aria-disabled", "true");
  status = "ready";
  frontier = { settledAt: "2026-01-01T00:00:00.000Z" };
  await screen.rerender(sidebar());
  await expect.element(more).toBeVisible();
  expect(grow).toHaveBeenCalledTimes(1);

  await more.click();
  expect(grow).toHaveBeenNthCalledWith(2, new Map([[ENV_A, 2]]));
  pages = new Map([[ENV_A, 2]]);
  status = "failed";
  await screen.rerender(sidebar());
  await screen.getByRole("button", { name: "Could not load older threads. Retry" }).click();
  expect(retry).toHaveBeenCalledTimes(1);
  expect(grow).toHaveBeenCalledTimes(2);

  status = "ready";
  frontier = null;
  await screen.rerender(sidebar());
  await expect.element(empty).toBeVisible();
  await expect.element(more).not.toBeInTheDocument();
  await expect.element(toggle).not.toBeInTheDocument();

  const match = makeThreadFixture({
    environmentId: ENV_A,
    projectId: project.id,
    id: ThreadId.make("older-matching"),
    title: "匹配的历史会话",
    settledOverride: "settled",
    settledAt: before,
  });
  vi.mocked(useQuietThreadShells).mockReturnValue([
    { ...match, source: { ...match.source, tags: ["团队"] } },
  ]);
  await screen.rerender(sidebar());
  await expect.element(toggle.getByText("1", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("匹配的历史会话")).toBeVisible();
  await expect.element(empty).not.toBeInTheDocument();
  await expect.element(more).not.toBeInTheDocument();

  const matches = Array.from({ length: 26 }, (_, index) => {
    const row = makeThreadFixture({
      environmentId: ENV_A,
      projectId: project.id,
      id: ThreadId.make("loaded-" + index),
      title: "历史会话 " + index,
      settledOverride: "settled",
      settledAt: before,
    });
    return { ...row, source: { ...row.source, tags: ["团队", "写作"] } };
  });
  vi.mocked(useQuietThreadShells).mockReturnValue(matches);
  status = "failed";
  await screen.rerender(sidebar());
  const visibleRows = screen.getByText(/^历史会话 \d+$/);
  await expect.element(toggle.getByText("26", { exact: true })).toBeVisible();
  await expect.element(visibleRows).toHaveLength(25);
  await more.click();
  await expect.element(visibleRows).toHaveLength(26);
  expect(retry).toHaveBeenCalledTimes(1);
  await screen.getByRole("button", { name: "Could not load older threads. Retry" }).click();
  expect(retry).toHaveBeenCalledTimes(2);

  status = "ready";
  await screen.getByRole("button", { name: /#写作/ }).click();
  await expect.element(visibleRows).toHaveLength(10);
  await expect.element(more).toBeVisible();
  await more.click();
  await expect.element(more).not.toBeInTheDocument();
  expect(grow).toHaveBeenCalledTimes(2);

  await screen.getByRole("button", { name: /#团队/ }).click();
  await expect.element(more).toBeVisible();
  await screen.getByRole("button", { name: "全部", exact: true }).click();
  await expect.element(toggle.getByText("526", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Show 25 more" })).toBeVisible();
});

it("renders user tag filters, hides cn:favorite, filters by tag, and opens tag dialog for active thread", async () => {
  using stack = new DisposableStack();
  installNeutralAutoTagRules(stack);
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });

  const workProject = makeProject("proj-work", "demo-work", "/Users/me/demo-work");
  const ossProject = makeProject("proj-oss", "opencvs", "/Users/me/opencvs");
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV_A);
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([ENV_A]);
  vi.mocked(useProjects).mockReturnValue([workProject, ossProject]);

  const taggedOssThread = makeTaggedThread("t-oss-tagged", ossProject.id, "opencvs 标签任务", [
    "cn:favorite",
    "WORK",
    "开源",
    "紧急",
    "个人",
    "归档",
    "学习",
  ]);
  const secondOssThread = makeTaggedThread("t-oss-plain", ossProject.id, "opencvs 普通任务", [
    "个人",
  ]);
  vi.mocked(useQuietThreadShells).mockReturnValue([taggedOssThread, secondOssThread]);
  vi.mocked(useThreadRouteTarget).mockReturnValue({
    kind: "server",
    threadRef: scopeThreadRef(ENV_A, taggedOssThread.id),
  });

  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
    { router: "/" },
  );

  const tagFilters = screen.container.querySelector("[data-sidebar-tag-filters]");
  expect(tagFilters).not.toBeNull();
  expect(tagFilters!.textContent).not.toContain("cn:favorite");
  expect(tagFilters!.textContent).toContain("#WORK1");

  const ossTagButton = screen.getByRole("button", { name: /#开源/ });
  await expect.element(ossTagButton).toBeVisible();
  const rowTagContainer = screen.container.querySelector(
    `[data-sidebar-row="${ENV_A}:${taggedOssThread.id}"] [data-sidebar-thread-tags]`,
  );
  expect(rowTagContainer).not.toBeNull();
  expect(rowTagContainer!.textContent).toContain("#WORK");
  expect(rowTagContainer!.textContent).toContain("#开源");
  expect(rowTagContainer!.textContent).toContain("+2");
  // The tags sit on a line under the title, not on the title's line.
  expect(rowTagContainer!.parentElement!.textContent).not.toContain("opencvs 标签任务");

  await userEvent.click(ossTagButton);
  await expect.element(screen.getByText("opencvs 标签任务")).toBeVisible();
  await expect.element(screen.getByText("opencvs 普通任务")).not.toBeInTheDocument();

  await userEvent.click(ossTagButton);
  await expect.element(screen.getByText("opencvs 普通任务")).toBeVisible();

  const tagActionButton = screen.getByRole("button", { name: "给当前会话打标签" });
  await expect.element(tagActionButton).toBeEnabled();
  await userEvent.click(tagActionButton);
  await expect.element(screen.getByText("管理会话标签")).toBeVisible();
});

it("shows auto-inferred tags, excludes universe false positive, respects cn:untag suppression", async () => {
  using stack = new DisposableStack();
  installNeutralAutoTagRules(stack);
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });

  const universeProject = makeProject(
    "proj-universe",
    "jieyuexing-universe",
    "/Users/me/jieyuexing-universe",
  );
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV_A);
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([ENV_A]);
  vi.mocked(useProjects).mockReturnValue([universeProject]);

  const workOssThread = makeTaggedThread(
    "t-work-oss",
    universeProject.id,
    "1204_ACME-564 协作流程",
    ["紧急"],
  );
  const t3Thread = makeThreadFixture({
    environmentId: ENV_A,
    id: ThreadId.make("t-auto-t3"),
    projectId: universeProject.id,
    title: "t3code-cn 侧栏升级",
  });
  const suppressedWorkThread = makeTaggedThread(
    "t-suppressed-work",
    universeProject.id,
    "1204_ACME-999 误判排除",
    ["cn:untag:work"],
  );

  vi.mocked(useQuietThreadShells).mockReturnValue([workOssThread, t3Thread, suppressedWorkThread]);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
    { router: "/" },
  );

  const tagFilters = screen.container.querySelector("[data-sidebar-tag-filters]");
  expect(tagFilters).not.toBeNull();
  expect(tagFilters!.textContent).toContain("#WORK1");
  expect(tagFilters!.textContent).toContain("#T3");
  expect(tagFilters!.textContent).toContain("#紧急");
  expect(tagFilters!.textContent).not.toContain("#总仓");

  const t3RowTags = screen.container.querySelector(
    `[data-sidebar-row="${ENV_A}:${t3Thread.id}"] [data-sidebar-thread-tags]`,
  );
  expect(t3RowTags?.textContent).toContain("#T3");

  const suppressedRowTags = screen.container.querySelector(
    `[data-sidebar-row="${ENV_A}:${suppressedWorkThread.id}"] [data-sidebar-thread-tags]`,
  );
  expect(suppressedRowTags).toBeNull();

  const t3TagButton = screen.getByRole("button", { name: /#T3/ });
  await userEvent.click(t3TagButton);
  await expect.element(screen.getByText("t3code-cn 侧栏升级")).toBeVisible();
  await expect.element(screen.getByText("1204_ACME-564 协作流程")).not.toBeInTheDocument();

  const workTagButton = screen.getByRole("button", { name: /#WORK/ });
  await userEvent.click(workTagButton);
  await expect.element(screen.getByText("1204_ACME-564 协作流程")).toBeVisible();
  await expect.element(screen.getByText("1204_ACME-999 误判排除")).not.toBeInTheDocument();
});

it("excludes tags with Alt+click or right-click, keeps include and exclude exclusive, shows a clearable summary and persists", async () => {
  using stack = new DisposableStack();
  installNeutralAutoTagRules(stack);
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  stack.defer(() => window.localStorage.removeItem(SIDEBAR_EXCLUDED_TAGS_KEY));
  window.localStorage.removeItem(SIDEBAR_EXCLUDED_TAGS_KEY);
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });

  const workProject = makeProject("proj-work", "demo-work", "/Users/me/demo-work");
  const ossProject = makeProject("proj-oss", "opencvs", "/Users/me/opencvs");
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV_A);
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([ENV_A]);
  vi.mocked(useProjects).mockReturnValue([workProject, ossProject]);
  vi.mocked(useQuietThreadShells).mockReturnValue([
    makeTaggedThread("t-oss-only", ossProject.id, "只有开源", ["开源"]),
    makeTaggedThread("t-personal-only", ossProject.id, "只有个人", ["个人"]),
    makeTaggedThread("t-both", ossProject.id, "开源又个人", ["开源", "个人"]),
    makeTaggedThread("t-work", workProject.id, "1204_ACME-564 停用菜单", []),
    makeTaggedThread("t-work-oss", workProject.id, "1204_ACME-600 开源审计", ["开源"]),
  ]);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  const renderSidebar = () =>
    render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/" },
    );
  const summaryText = (container: HTMLElement) =>
    container.querySelector("[data-sidebar-excluded-summary]")?.textContent ?? null;

  {
    await using screen = await renderSidebar();
    expect(summaryText(screen.container)).toBeNull();
    const ossTag = screen.getByRole("button", { name: /#开源/ });
    await userEvent.hover(ossTag);
    await expect.element(screen.getByText("Alt+点击或右键排除")).toBeVisible();
    await userEvent.unhover(ossTag);

    altClick(ossTag.element());
    await expect.element(ossTag).toHaveAttribute("data-excluded", "true");
    await userEvent.hover(ossTag);
    await expect.element(screen.getByText("已排除，Alt+点击或右键取消")).toBeVisible();
    await userEvent.unhover(ossTag);
    await expect.element(ossTag).toHaveAttribute("aria-pressed", "false");
    await expect.element(screen.getByText("只有开源")).not.toBeInTheDocument();
    await expect.element(screen.getByText("开源又个人")).not.toBeInTheDocument();
    await expect.element(screen.getByText("只有个人")).toBeVisible();
    await expect.element(screen.getByText("1204_ACME-564 停用菜单")).toBeVisible();
    expect(summaryText(screen.container)).toBe("已排除 1 个标签·清除");

    const personalTag = screen.getByRole("button", { name: /#个人/ });
    await userEvent.click(personalTag);
    await expect.element(personalTag).toHaveAttribute("aria-pressed", "true");
    await expect.element(screen.getByText("只有个人")).toBeVisible();
    await expect.element(screen.getByText("开源又个人")).not.toBeInTheDocument();
    await expect.element(screen.getByText("1204_ACME-564 停用菜单")).not.toBeInTheDocument();

    await userEvent.click(personalTag, { button: "right" });
    await expect.element(personalTag).toHaveAttribute("data-excluded", "true");
    await expect.element(personalTag).toHaveAttribute("aria-pressed", "false");
    await expect.element(screen.getByText("只有个人")).not.toBeInTheDocument();
    await expect.element(screen.getByText("1204_ACME-564 停用菜单")).toBeVisible();

    const workTag = screen.getByRole("button", { name: /#WORK/ });
    await userEvent.click(workTag);
    await expect.element(workTag).toHaveAttribute("aria-pressed", "true");
    await expect.element(screen.getByText("1204_ACME-564 停用菜单")).toBeVisible();
    await expect.element(screen.getByText("1204_ACME-600 开源审计")).not.toBeInTheDocument();
    await expect.element(screen.getByText("只有个人")).not.toBeInTheDocument();

    await userEvent.click(workTag, { button: "right" });
    await expect.element(workTag).toHaveAttribute("data-excluded", "true");
    await expect.element(workTag).toHaveAttribute("aria-pressed", "false");
    await expect.element(screen.getByText("1204_ACME-564 停用菜单")).not.toBeInTheDocument();
    expect(summaryText(screen.container)).toBe("已排除 3 个标签·清除");
  }

  {
    await using screen = await renderSidebar();
    await expect.element(screen.getByText("只有个人")).not.toBeInTheDocument();
    await expect.element(screen.getByText("只有开源")).not.toBeInTheDocument();
    await expect.element(screen.getByText("1204_ACME-564 停用菜单")).not.toBeInTheDocument();
    expect(summaryText(screen.container)).toBe("已排除 3 个标签·清除");

    const ossTag = screen.getByRole("button", { name: /#开源/ });
    await expect.element(ossTag).toHaveAttribute("data-excluded", "true");
    await userEvent.click(ossTag);
    await expect.element(ossTag).toHaveAttribute("aria-pressed", "true");
    await expect.element(ossTag).not.toHaveAttribute("data-excluded");
    await expect.element(screen.getByText("只有开源")).toBeVisible();
    expect(summaryText(screen.container)).toBe("已排除 2 个标签·清除");

    await userEvent.click(screen.getByRole("button", { name: "清除" }));
    expect(summaryText(screen.container)).toBeNull();
    await expect.element(screen.getByText("开源又个人")).toBeVisible();
    await expect.element(screen.getByText("1204_ACME-600 开源审计")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /#WORK/ }))
      .not.toHaveAttribute("data-excluded");
  }
});

it.each([
  { name: "default layout", layout: {} },
  { name: "wrapping title", layout: { middle: ["title:wrap"] } },
])(
  "keeps tags on a line under the title in card, grouped and settled rows ($name)",
  async ({ layout }) => {
    using stack = new DisposableStack();
    installNeutralAutoTagRules(stack);
    const settledKey = "t3code:sidebar:settled-expanded";
    const previousSettled = window.localStorage.getItem(settledKey);
    window.localStorage.setItem(settledKey, "true");
    stack.defer(() =>
      previousSettled === null
        ? window.localStorage.removeItem(settledKey)
        : window.localStorage.setItem(settledKey, previousSettled),
    );
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: false,
      sidebarRowLayout: layout as never,
    });

    const project = makeProject("proj-oss", "opencvs", "/Users/me/opencvs");
    vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV_A);
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([ENV_A]);
    vi.mocked(useProjects).mockReturnValue([project]);
    const group = { id: "g1", name: "分组" };
    const rows = [
      makeTaggedThread("t-card", project.id, "卡片行有标签", ["开源"]),
      makeTaggedThread("t-card-plain", project.id, "卡片行没标签", []),
      { ...makeTaggedThread("t-group", project.id, "分组行有标签", ["开源"]), group },
      { ...makeTaggedThread("t-group-plain", project.id, "分组行没标签", []), group },
      {
        ...makeTaggedThread("t-settled", project.id, "已完成行有标签", ["开源"]),
        settledOverride: "settled" as const,
      },
      {
        ...makeTaggedThread("t-settled-plain", project.id, "已完成行没标签", []),
        settledOverride: "settled" as const,
      },
    ];
    vi.mocked(useQuietThreadShells).mockReturnValue(rows);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/" },
    );

    for (const [id, title, tagged] of [
      ["t-card", "卡片行有标签", true],
      ["t-card-plain", "卡片行没标签", false],
      ["t-group", "分组行有标签", true],
      ["t-group-plain", "分组行没标签", false],
      ["t-settled", "已完成行有标签", true],
      ["t-settled-plain", "已完成行没标签", false],
    ] as const) {
      await expect.element(screen.getByText(title)).toBeVisible();
      const row = screen.container.querySelector(`[data-sidebar-row="${ENV_A}:${id}"]`)!;
      const tags = row.querySelector("[data-sidebar-thread-tags]");
      if (!tagged) {
        expect(tags, title).toBeNull();
        continue;
      }
      expect(tags, title).not.toBeNull();
      expect(
        tags!.parentElement!.textContent,
        `${title}: tags share the title's line`,
      ).not.toContain(title);
    }
  },
);
