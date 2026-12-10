import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import Sidebar from "~/components/Sidebar";
import { SidebarProvider } from "~/components/ui/sidebar";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { useProjects, useQuietThreadShells } from "~/state/entities";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "~/state/environments";
import { makeThreadFixture } from "~/test-fixtures";
import type { Project } from "~/types";
import { render } from "../../../test/render";
import { useAutoTagRulesStore } from "./autoTagRulesStore.cn";
import { SIDEBAR_EXCLUDED_TAGS_KEY } from "./sidebarTabs.logic";

const mocks = vi.hoisted(() => ({
  hostCall: vi.fn(),
}));

vi.mock("~/state/entities", { spy: true });
vi.mock("~/state/environments", { spy: true });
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

function setupSidebarData(includeWorkActive = true) {
  const workProject = makeProject("proj-work", "demo-work", "/Users/me/demo-work");
  const ossProject = makeProject("proj-oss", "opencvs", "/Users/me/opencvs");
  const universeProject = makeProject(
    "proj-universe",
    "jieyuexing-universe",
    "/Users/me/jieyuexing-universe",
  );

  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV_A);
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([ENV_A]);
  vi.mocked(useProjects).mockReturnValue([workProject, ossProject, universeProject]);

  const threads = [
    ...(includeWorkActive
      ? [
          makeThreadFixture({
            environmentId: ENV_A,
            id: ThreadId.make("t-work-active"),
            projectId: workProject.id,
            title: "1204_ACME-564 停用菜单",
          }),
        ]
      : []),
    makeThreadFixture({
      environmentId: ENV_A,
      id: ThreadId.make("t-work-settled"),
      projectId: workProject.id,
      title: "1203_work 已收起",
      settledOverride: "settled",
    }),
    makeThreadFixture({
      environmentId: ENV_A,
      id: ThreadId.make("t-work-snoozed"),
      projectId: workProject.id,
      title: "1130_demo-ops 稍后处理",
      snoozedAt: "2026-12-04T00:00:00.000Z",
      snoozedUntil: "2099-01-01T00:00:00.000Z",
    }),
    makeThreadFixture({
      environmentId: ENV_A,
      id: ThreadId.make("t-oss-active"),
      projectId: ossProject.id,
      title: "opencvs CLI 修复",
    }),
  ];
  vi.mocked(useQuietThreadShells).mockReturnValue(threads);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  mocks.hostCall.mockReset();
}

it("defaults to 全部 with only 全部 and WORK tabs, no GTD content and no plugin host call", async () => {
  using stack = new DisposableStack();
  installNeutralAutoTagRules(stack);
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });
  setupSidebarData(true);

  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
    { router: "/" },
  );

  const tabs = screen.getByRole("tablist", { name: "侧栏分桶" }).getByRole("tab");
  await expect.element(tabs).toHaveLength(2);
  expect(tabs.elements().map((tab) => tab.textContent)).toEqual(["全部", "WORK1"]);
  await expect
    .element(screen.getByRole("tab", { name: "全部" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByText("1204_ACME-564 停用菜单")).toBeVisible();
  expect(screen.container.textContent).not.toContain("GTD");
  expect(screen.container.querySelector("[data-sidebar-gtd]")).toBeNull();
  expect(mocks.hostCall).not.toHaveBeenCalled();
});

it("omits the isolated-work tab when no server rules are loaded", async () => {
  using stack = new DisposableStack();
  useAutoTagRulesStore.getState().resetForTest();
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });
  setupSidebarData(true);

  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
    { router: "/" },
  );

  const tabs = screen.getByRole("tablist", { name: "侧栏分桶" }).getByRole("tab");
  await expect.element(tabs).toHaveLength(1);
  expect(tabs.elements().map((tab) => tab.textContent)).toEqual(["全部"]);
});

it("switches 全部 / WORK tabs and displays the active WORK badge", async () => {
  using stack = new DisposableStack();
  installNeutralAutoTagRules(stack);
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });
  setupSidebarData(true);

  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
    { router: "/" },
  );

  const allTab = screen.getByRole("tab", { name: "全部" });
  const workTab = screen.getByRole("tab", { name: /^WORK/ });
  await expect.element(allTab).toHaveAttribute("aria-selected", "true");
  await expect.element(workTab).toHaveTextContent("WORK1");
  await expect.element(screen.getByText("1204_ACME-564 停用菜单")).toBeVisible();
  await expect.element(screen.getByText("opencvs CLI 修复")).toBeVisible();

  await userEvent.click(workTab);
  await expect.element(workTab).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByText("1204_ACME-564 停用菜单")).toBeVisible();
  await expect.element(screen.getByText("opencvs CLI 修复")).not.toBeInTheDocument();

  await userEvent.click(allTab);
  await expect.element(allTab).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByText("opencvs CLI 修复")).toBeVisible();
});

it("hides the WORK badge number when there are zero active WORK threads", async () => {
  using stack = new DisposableStack();
  installNeutralAutoTagRules(stack);
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });
  setupSidebarData(false);

  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
    { router: "/" },
  );

  const workTab = screen.getByRole("tab", { name: "WORK" });
  await expect.element(workTab).toBeVisible();
  expect(screen.container.querySelector("[data-sidebar-isolated-work-count]")).toBeNull();
});

it("renders user tag filters, hides cn:favorite, shows #WORK only in 全部, fuses WORK-tagged threads, and opens tag dialog for active thread", async () => {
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

  const taggedOssThread = {
    ...makeThreadFixture({
      environmentId: ENV_A,
      id: ThreadId.make("t-oss-tagged"),
      projectId: ossProject.id,
      title: "opencvs 标签任务",
    }),
    source: {
      ...makeThreadFixture({
        environmentId: ENV_A,
        id: ThreadId.make("t-oss-tagged"),
        projectId: ossProject.id,
        title: "opencvs 标签任务",
      }).source,
      tags: ["cn:favorite", "WORK", "开源", "紧急", "个人"],
    },
  };
  const secondOssThread = {
    ...makeThreadFixture({
      environmentId: ENV_A,
      id: ThreadId.make("t-oss-plain"),
      projectId: ossProject.id,
      title: "opencvs 普通任务",
    }),
    source: {
      ...makeThreadFixture({
        environmentId: ENV_A,
        id: ThreadId.make("t-oss-plain"),
        projectId: ossProject.id,
        title: "opencvs 普通任务",
      }).source,
      tags: ["个人"],
    },
  };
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

  // WORK-tagged thread enters WORK bucket and badge
  const workTab = screen.getByRole("tab", { name: /^WORK/ });
  await expect.element(workTab).toHaveTextContent("WORK1");

  // 全部 tag bar shows #WORK and user tags but no cn:* tags; the WORK tab drops #WORK
  const tagFilters = screen.container.querySelector("[data-sidebar-tag-filters]");
  expect(tagFilters).not.toBeNull();
  expect(tagFilters!.textContent).not.toContain("cn:favorite");
  expect(tagFilters!.textContent).toContain("#WORK1");
  await userEvent.click(workTab);
  await expect.element(workTab).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByRole("button", { name: /#开源/ })).toBeVisible();
  expect(screen.container.querySelector("[data-sidebar-tag-filters]")!.textContent).not.toContain(
    "#WORK",
  );
  await userEvent.click(screen.getByRole("tab", { name: "全部" }));

  const ossTagButton = screen.getByRole("button", { name: /#开源/ });
  await expect.element(ossTagButton).toBeVisible();
  const rowTagContainer = screen.container.querySelector(
    `[data-sidebar-row="${ENV_A}:${taggedOssThread.id}"] [data-sidebar-thread-tags]`,
  );
  expect(rowTagContainer).not.toBeNull();
  expect(rowTagContainer!.textContent).toContain("#WORK");
  expect(rowTagContainer!.textContent).toContain("#开源");
  expect(rowTagContainer!.textContent).toContain("+2");

  // Filter by #开源 hides the second thread, clicking again clears filter
  await userEvent.click(ossTagButton);
  await expect.element(screen.getByText("opencvs 标签任务")).toBeVisible();
  await expect.element(screen.getByText("opencvs 普通任务")).not.toBeInTheDocument();

  await userEvent.click(ossTagButton);
  await expect.element(screen.getByText("opencvs 普通任务")).toBeVisible();

  // Top TagIcon button opens ThreadTagsDialog for active route thread
  const tagActionButton = screen.getByRole("button", { name: "给当前会话打标签" });
  await expect.element(tagActionButton).toBeEnabled();
  await userEvent.click(tagActionButton);
  await expect.element(screen.getByText("管理会话标签")).toBeVisible();
});

it("shows auto-inferred tags, excludes universe false positive, filters by tag and intersects in WORK", async () => {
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

  const workOssThread = {
    ...makeThreadFixture({
      environmentId: ENV_A,
      id: ThreadId.make("t-work-oss"),
      projectId: universeProject.id,
      title: "1204_ACME-564 协作流程",
    }),
    source: {
      ...makeThreadFixture({
        environmentId: ENV_A,
        id: ThreadId.make("t-work-oss"),
        projectId: universeProject.id,
        title: "1204_ACME-564 协作流程",
      }).source,
      tags: ["紧急"],
    },
  };
  const t3Thread = makeThreadFixture({
    environmentId: ENV_A,
    id: ThreadId.make("t-auto-t3"),
    projectId: universeProject.id,
    title: "t3code-cn 侧栏升级",
  });
  const suppressedWorkThread = {
    ...makeThreadFixture({
      environmentId: ENV_A,
      id: ThreadId.make("t-suppressed-work"),
      projectId: universeProject.id,
      title: "1204_ACME-999 误判排除",
    }),
    source: {
      ...makeThreadFixture({
        environmentId: ENV_A,
        id: ThreadId.make("t-suppressed-work"),
        projectId: universeProject.id,
        title: "1204_ACME-999 误判排除",
      }).source,
      tags: ["cn:untag:work"],
    },
  };

  vi.mocked(useQuietThreadShells).mockReturnValue([workOssThread, t3Thread, suppressedWorkThread]);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
    { router: "/" },
  );

  // Only workOssThread is in WORK (suppressedWorkThread was untagged)
  const workTab = screen.getByRole("tab", { name: /^WORK/ });
  await expect.element(workTab).toHaveTextContent("WORK1");

  // jieyuexing-universe projectTitle does not trigger #总仓
  const tagFilters = screen.container.querySelector("[data-sidebar-tag-filters]");
  expect(tagFilters).not.toBeNull();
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

  // Clicking #T3 in 全部 filters by #T3
  const t3TagButton = screen.getByRole("button", { name: /#T3/ });
  await expect.element(t3TagButton).toBeVisible();
  await userEvent.click(t3TagButton);

  const allTab = screen.getByRole("tab", { name: "全部" });
  await expect.element(allTab).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByText("t3code-cn 侧栏升级")).toBeVisible();
  await expect.element(screen.getByText("1204_ACME-564 协作流程")).not.toBeInTheDocument();

  // Clicking WORK clears selectedTag and enters WORK bucket; clicking #紧急 filters inside WORK
  await userEvent.click(workTab);
  await expect.element(screen.getByText("1204_ACME-564 协作流程")).toBeVisible();
  await expect.element(screen.getByText("1204_ACME-999 误判排除")).not.toBeInTheDocument();
  const urgentTagButton = screen.getByRole("button", { name: /#紧急/ });
  await userEvent.click(urgentTagButton);
  await expect.element(screen.getByText("1204_ACME-564 协作流程")).toBeVisible();
});

function makeTaggedThread(id: string, projectId: ProjectId, title: string, tags: string[]) {
  const base = makeThreadFixture({ environmentId: ENV_A, id: ThreadId.make(id), projectId, title });
  return { ...base, source: { ...base.source, tags } };
}

function altClick(element: Element) {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, altKey: true }));
}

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

    // Include #个人 while #开源 stays excluded
    const personalTag = screen.getByRole("button", { name: /#个人/ });
    await userEvent.click(personalTag);
    await expect.element(personalTag).toHaveAttribute("aria-pressed", "true");
    await expect.element(screen.getByText("只有个人")).toBeVisible();
    await expect.element(screen.getByText("开源又个人")).not.toBeInTheDocument();
    await expect.element(screen.getByText("1204_ACME-564 停用菜单")).not.toBeInTheDocument();

    // Excluding the included tag clears the include
    await userEvent.click(personalTag, { button: "right" });
    await expect.element(personalTag).toHaveAttribute("data-excluded", "true");
    await expect.element(personalTag).toHaveAttribute("aria-pressed", "false");
    await expect.element(screen.getByText("只有个人")).not.toBeInTheDocument();
    await expect.element(screen.getByText("1204_ACME-564 停用菜单")).toBeVisible();

    // #WORK in 全部 includes like any other chip
    const workTag = screen.getByRole("button", { name: /#WORK/ });
    await userEvent.click(workTag);
    await expect.element(workTag).toHaveAttribute("aria-pressed", "true");
    await expect.element(screen.getByText("1204_ACME-564 停用菜单")).toBeVisible();
    await expect.element(screen.getByText("1204_ACME-600 开源审计")).not.toBeInTheDocument();
    await expect.element(screen.getByText("只有个人")).not.toBeInTheDocument();

    // Right-click #WORK excludes it from 全部; the tab badge keeps counting
    await userEvent.click(workTag, { button: "right" });
    await expect.element(workTag).toHaveAttribute("data-excluded", "true");
    await expect.element(workTag).toHaveAttribute("aria-pressed", "false");
    await expect.element(screen.getByText("1204_ACME-564 停用菜单")).not.toBeInTheDocument();
    expect(summaryText(screen.container)).toBe("已排除 3 个标签·清除");
    const workTab = screen.getByRole("tab", { name: /^WORK/ });
    await expect.element(workTab).toHaveTextContent("WORK2");
    await expect.element(workTab).not.toHaveAttribute("data-excluded");

    // The WORK tab ignores the WORK exclusion but still applies the others
    await userEvent.click(workTab);
    await expect.element(workTab).toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByText("1204_ACME-564 停用菜单")).toBeVisible();
    await expect.element(screen.getByText("1204_ACME-600 开源审计")).not.toBeInTheDocument();
    // #个人 has no WORK thread but stays on the strip so it can be cancelled; #WORK does not
    await expect
      .element(screen.getByRole("button", { name: /#个人/ }))
      .toHaveAttribute("data-excluded", "true");
    expect(screen.container.querySelector("[data-sidebar-tag-filters]")!.textContent).not.toContain(
      "#WORK",
    );
    expect(summaryText(screen.container)).toBe("已排除 3 个标签·清除");
    await userEvent.click(screen.getByRole("tab", { name: "全部" }));
  }

  {
    await using screen = await renderSidebar();
    await expect.element(screen.getByText("只有个人")).not.toBeInTheDocument();
    await expect.element(screen.getByText("只有开源")).not.toBeInTheDocument();
    await expect.element(screen.getByText("1204_ACME-564 停用菜单")).not.toBeInTheDocument();
    expect(summaryText(screen.container)).toBe("已排除 3 个标签·清除");

    // A plain click on an excluded tag lifts the exclusion and includes it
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
  expect(window.localStorage.getItem(SIDEBAR_EXCLUDED_TAGS_KEY)).toBe("[]");
});
