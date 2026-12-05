import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type NeedsYouGtd,
} from "@t3tools/contracts";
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
const SOURCE_UUID = "2756bac6-cb25-46d8-9777-39732a4d3973";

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

const gtdDigest: NeedsYouGtd = {
  available: true,
  overdue: [
    {
      file: "host/docs/A.md",
      line: 3,
      date: "2026-12-01",
      daysLeft: -3,
      section: "逾期",
      excerpt: "处理逾期工单",
    },
  ],
  upcoming: [],
  topics: [
    {
      topic: "跟进 GWH 发布单",
      thread: `t3-thread://${SOURCE_UUID}`,
      capturedAt: "2026-12-03 10:00",
      status: "pending",
    },
  ],
  orphans: [
    {
      date: "2026-12-03",
      repo: "skills",
      file: "skills/note.md",
      subject: "feat: 孤儿笔记",
    },
  ],
  recentLinkedCount: 1,
  privateCount: 0,
  reposScanned: 10,
  errors: [],
  scannedAt: "2026-12-04T08:00:00.000Z",
};

function setupSidebarData(includeEtechActive = true) {
  const workProject = makeProject("proj-work", "work", "/Users/me/work");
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
    ...(includeEtechActive
      ? [
          makeThreadFixture({
            environmentId: ENV_A,
            id: ThreadId.make("t-etech-active"),
            projectId: workProject.id,
            title: "1204_GWH-564 停用菜单",
          }),
        ]
      : []),
    makeThreadFixture({
      environmentId: ENV_A,
      id: ThreadId.make("t-etech-settled"),
      projectId: workProject.id,
      title: "1203_work 已收起",
      settledOverride: "settled",
    }),
    makeThreadFixture({
      environmentId: ENV_A,
      id: ThreadId.make("t-etech-snoozed"),
      projectId: workProject.id,
      title: "1130_osn 稍后处理",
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
  mocks.hostCall.mockResolvedValue({ _tag: "Success", value: { value: gtdDigest } });
}

it("switches 全部 / ETECH / GTD tabs, displays active ETECH badge, lazily loads GTD and navigates on source thread click", async () => {
  using stack = new DisposableStack();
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
  const etechTab = screen.getByRole("tab", { name: /^ETECH/ });
  const gtdTab = screen.getByRole("tab", { name: "GTD" });
  await expect.element(allTab).toHaveAttribute("aria-selected", "true");
  await expect.element(etechTab).toHaveTextContent("ETECH1");
  await expect.element(gtdTab).toBeVisible();

  await expect.element(screen.getByText("1204_GWH-564 停用菜单")).toBeVisible();
  await expect.element(screen.getByText("opencvs CLI 修复")).toBeVisible();
  expect(mocks.hostCall).not.toHaveBeenCalled();

  await userEvent.click(etechTab);
  await expect.element(etechTab).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByText("1204_GWH-564 停用菜单")).toBeVisible();
  await expect.element(screen.getByText("opencvs CLI 修复")).not.toBeInTheDocument();
  expect(mocks.hostCall).not.toHaveBeenCalled();

  await userEvent.click(gtdTab);
  await expect.element(gtdTab).toHaveAttribute("aria-selected", "true");
  await vi.waitFor(() => expect(mocks.hostCall).toHaveBeenCalledTimes(1));
  expect(mocks.hostCall).toHaveBeenCalledWith({
    _tag: "needsYouGtd",
    cwd: "/Users/me/jieyuexing-universe",
    dueDays: 30,
    recentDays: 14,
  });
  await expect.element(screen.getByText("处理逾期工单")).toBeVisible();
  await expect.element(screen.getByText("跟进 GWH 发布单")).toBeVisible();
  await expect.element(screen.getByText("feat: 孤儿笔记")).toBeVisible();

  const gtdContainer = screen.container.querySelector("[data-sidebar-gtd]");
  expect(gtdContainer).not.toBeNull();
  expect(gtdContainer!.scrollWidth).toBeLessThanOrEqual(gtdContainer!.clientWidth + 1);

  await userEvent.click(screen.getByRole("button", { name: "打开线程" }));
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe(`/${ENV_A}/${SOURCE_UUID}`),
  );
});

it("hides the ETECH badge number when there are zero active ETECH threads", async () => {
  using stack = new DisposableStack();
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

  const etechTab = screen.getByRole("tab", { name: "ETECH" });
  await expect.element(etechTab).toBeVisible();
  expect(screen.container.querySelector("[data-sidebar-etech-count]")).toBeNull();
});

it("renders user tag filters, hides cn:favorite, shows #ETECH only in 全部, fuses ETECH-tagged threads, and opens tag dialog for active thread", async () => {
  using stack = new DisposableStack();
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });

  const workProject = makeProject("proj-work", "work", "/Users/me/work");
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
      tags: ["cn:favorite", "ETECH", "开源", "紧急", "个人"],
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

  // ETECH-tagged thread enters ETECH bucket and badge
  const etechTab = screen.getByRole("tab", { name: /^ETECH/ });
  await expect.element(etechTab).toHaveTextContent("ETECH1");

  // 全部 tag bar shows #ETECH and user tags but no cn:* tags; the ETECH tab drops #ETECH
  const tagFilters = screen.container.querySelector("[data-sidebar-tag-filters]");
  expect(tagFilters).not.toBeNull();
  expect(tagFilters!.textContent).not.toContain("cn:favorite");
  expect(tagFilters!.textContent).toContain("#ETECH1");
  await userEvent.click(etechTab);
  await expect.element(etechTab).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByRole("button", { name: /#开源/ })).toBeVisible();
  expect(screen.container.querySelector("[data-sidebar-tag-filters]")!.textContent).not.toContain(
    "#ETECH",
  );
  await userEvent.click(screen.getByRole("tab", { name: "全部" }));

  const ossTagButton = screen.getByRole("button", { name: /#开源/ });
  await expect.element(ossTagButton).toBeVisible();
  const rowTagContainer = screen.container.querySelector(
    `[data-sidebar-row="${ENV_A}:${taggedOssThread.id}"] [data-sidebar-thread-tags]`,
  );
  expect(rowTagContainer).not.toBeNull();
  expect(rowTagContainer!.textContent).toContain("#ETECH");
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

it("shows auto-inferred tags, excludes universe false positive, intersects in ETECH, and jumps from GTD on tag click", async () => {
  using stack = new DisposableStack();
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

  const etechOssThread = {
    ...makeThreadFixture({
      environmentId: ENV_A,
      id: ThreadId.make("t-etech-oss"),
      projectId: universeProject.id,
      title: "1204_GWH-564 研发链路",
    }),
    source: {
      ...makeThreadFixture({
        environmentId: ENV_A,
        id: ThreadId.make("t-etech-oss"),
        projectId: universeProject.id,
        title: "1204_GWH-564 研发链路",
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
  const suppressedEtechThread = {
    ...makeThreadFixture({
      environmentId: ENV_A,
      id: ThreadId.make("t-suppressed-etech"),
      projectId: universeProject.id,
      title: "1204_GWH-999 误判排除",
    }),
    source: {
      ...makeThreadFixture({
        environmentId: ENV_A,
        id: ThreadId.make("t-suppressed-etech"),
        projectId: universeProject.id,
        title: "1204_GWH-999 误判排除",
      }).source,
      tags: ["cn:untag:etech"],
    },
  };

  vi.mocked(useQuietThreadShells).mockReturnValue([
    etechOssThread,
    t3Thread,
    suppressedEtechThread,
  ]);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  mocks.hostCall.mockReset();
  mocks.hostCall.mockResolvedValue({ _tag: "Success", value: { value: gtdDigest } });

  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
    { router: "/" },
  );

  // Only etechOssThread is in ETECH (suppressedEtechThread was untagged)
  const etechTab = screen.getByRole("tab", { name: /^ETECH/ });
  await expect.element(etechTab).toHaveTextContent("ETECH1");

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
    `[data-sidebar-row="${ENV_A}:${suppressedEtechThread.id}"] [data-sidebar-thread-tags]`,
  );
  expect(suppressedRowTags).toBeNull();

  // Switch to GTD: tag strip remains visible and clicking #T3 switches back to 全部 + filters by #T3
  const gtdTab = screen.getByRole("tab", { name: "GTD" });
  await userEvent.click(gtdTab);
  await expect.element(gtdTab).toHaveAttribute("aria-selected", "true");
  const t3TagButton = screen.getByRole("button", { name: /#T3/ });
  await expect.element(t3TagButton).toBeVisible();
  await userEvent.click(t3TagButton);

  const allTab = screen.getByRole("tab", { name: "全部" });
  await expect.element(allTab).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByText("t3code-cn 侧栏升级")).toBeVisible();
  await expect.element(screen.getByText("1204_GWH-564 研发链路")).not.toBeInTheDocument();

  // Clicking ETECH clears selectedTag and enters ETECH bucket; clicking #紧急 filters inside ETECH
  await userEvent.click(etechTab);
  await expect.element(screen.getByText("1204_GWH-564 研发链路")).toBeVisible();
  await expect.element(screen.getByText("1204_GWH-999 误判排除")).not.toBeInTheDocument();
  const urgentTagButton = screen.getByRole("button", { name: /#紧急/ });
  await userEvent.click(urgentTagButton);
  await expect.element(screen.getByText("1204_GWH-564 研发链路")).toBeVisible();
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
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  stack.defer(() => window.localStorage.removeItem(SIDEBAR_EXCLUDED_TAGS_KEY));
  window.localStorage.removeItem(SIDEBAR_EXCLUDED_TAGS_KEY);
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });

  const workProject = makeProject("proj-work", "work", "/Users/me/work");
  const ossProject = makeProject("proj-oss", "opencvs", "/Users/me/opencvs");
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV_A);
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([ENV_A]);
  vi.mocked(useProjects).mockReturnValue([workProject, ossProject]);
  vi.mocked(useQuietThreadShells).mockReturnValue([
    makeTaggedThread("t-oss-only", ossProject.id, "只有开源", ["开源"]),
    makeTaggedThread("t-personal-only", ossProject.id, "只有个人", ["个人"]),
    makeTaggedThread("t-both", ossProject.id, "开源又个人", ["开源", "个人"]),
    makeTaggedThread("t-etech", workProject.id, "1204_GWH-564 停用菜单", []),
    makeTaggedThread("t-etech-oss", workProject.id, "1204_GWH-600 开源审计", ["开源"]),
  ]);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  mocks.hostCall.mockReset();
  mocks.hostCall.mockResolvedValue({ _tag: "Success", value: { value: gtdDigest } });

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
    await expect.element(screen.getByText("1204_GWH-564 停用菜单")).toBeVisible();
    expect(summaryText(screen.container)).toBe("已排除 1 个标签·清除");

    // Include #个人 while #开源 stays excluded
    const personalTag = screen.getByRole("button", { name: /#个人/ });
    await userEvent.click(personalTag);
    await expect.element(personalTag).toHaveAttribute("aria-pressed", "true");
    await expect.element(screen.getByText("只有个人")).toBeVisible();
    await expect.element(screen.getByText("开源又个人")).not.toBeInTheDocument();
    await expect.element(screen.getByText("1204_GWH-564 停用菜单")).not.toBeInTheDocument();

    // Excluding the included tag clears the include
    await userEvent.click(personalTag, { button: "right" });
    await expect.element(personalTag).toHaveAttribute("data-excluded", "true");
    await expect.element(personalTag).toHaveAttribute("aria-pressed", "false");
    await expect.element(screen.getByText("只有个人")).not.toBeInTheDocument();
    await expect.element(screen.getByText("1204_GWH-564 停用菜单")).toBeVisible();

    // #ETECH in 全部 includes like any other chip
    const etechTag = screen.getByRole("button", { name: /#ETECH/ });
    await userEvent.click(etechTag);
    await expect.element(etechTag).toHaveAttribute("aria-pressed", "true");
    await expect.element(screen.getByText("1204_GWH-564 停用菜单")).toBeVisible();
    await expect.element(screen.getByText("1204_GWH-600 开源审计")).not.toBeInTheDocument();
    await expect.element(screen.getByText("只有个人")).not.toBeInTheDocument();

    // Right-click #ETECH excludes it from 全部; the tab badge keeps counting
    await userEvent.click(etechTag, { button: "right" });
    await expect.element(etechTag).toHaveAttribute("data-excluded", "true");
    await expect.element(etechTag).toHaveAttribute("aria-pressed", "false");
    await expect.element(screen.getByText("1204_GWH-564 停用菜单")).not.toBeInTheDocument();
    expect(summaryText(screen.container)).toBe("已排除 3 个标签·清除");
    const etechTab = screen.getByRole("tab", { name: /^ETECH/ });
    await expect.element(etechTab).toHaveTextContent("ETECH2");
    await expect.element(etechTab).not.toHaveAttribute("data-excluded");

    // The ETECH tab ignores the ETECH exclusion but still applies the others
    await userEvent.click(etechTab);
    await expect.element(etechTab).toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByText("1204_GWH-564 停用菜单")).toBeVisible();
    await expect.element(screen.getByText("1204_GWH-600 开源审计")).not.toBeInTheDocument();
    // #个人 has no ETECH thread but stays on the strip so it can be cancelled; #ETECH does not
    await expect
      .element(screen.getByRole("button", { name: /#个人/ }))
      .toHaveAttribute("data-excluded", "true");
    expect(screen.container.querySelector("[data-sidebar-tag-filters]")!.textContent).not.toContain(
      "#ETECH",
    );
    expect(summaryText(screen.container)).toBe("已排除 3 个标签·清除");

    await userEvent.click(screen.getByRole("tab", { name: "GTD" }));
    await expect.element(screen.getByText("处理逾期工单")).toBeVisible();
    expect(summaryText(screen.container)).toBe("已排除 3 个标签·清除");
    expect(screen.container.querySelector("[data-sidebar-tag-filters]")!.textContent).not.toContain(
      "#ETECH",
    );
    await userEvent.click(screen.getByRole("tab", { name: "全部" }));
  }

  {
    await using screen = await renderSidebar();
    await expect.element(screen.getByText("只有个人")).not.toBeInTheDocument();
    await expect.element(screen.getByText("只有开源")).not.toBeInTheDocument();
    await expect.element(screen.getByText("1204_GWH-564 停用菜单")).not.toBeInTheDocument();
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
    await expect.element(screen.getByText("1204_GWH-600 开源审计")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /#ETECH/ }))
      .not.toHaveAttribute("data-excluded");
  }
  expect(window.localStorage.getItem(SIDEBAR_EXCLUDED_TAGS_KEY)).toBe("[]");
});
