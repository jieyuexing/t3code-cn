// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import appCss from "../index.css?inline";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { memoryLocalStorage } from "../../test/memoryLocalStorage.cn";
import { render } from "../../test/render";
import { makeThreadFixture } from "../test-fixtures";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import {
  useProjects,
  useQuietThreadShells,
  useServerConfigEnvironmentIds,
} from "../state/entities";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { SidebarProvider } from "./ui/sidebar";

vi.mock("../state/assets", { spy: true });
vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useLocalStorage", { spy: true });
vi.mock("../hooks/useNowMinute", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("../state/session", { spy: true });
vi.mock("../state/use-orchestration-command", { spy: true });
vi.mock("../localApi", { spy: true });
vi.mock("../state/terminalSessions", { spy: true });
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

const { useLocalStorage: realUseLocalStorage } = await vi.importActual<
  typeof import("../hooks/useLocalStorage")
>("../hooks/useLocalStorage");

function project(id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("local"),
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

// 用户的外观布局：Working 区的行不能因此变成 3–4 行的大卡片。
const USER_LAYOUT = {
  top: ["projectIcon", "projectName", "spacer", "time"],
  middle: ["title:wrap"],
  bottom: ["spacer", "environment:wide"],
  hidden: ["agents", "pullRequest", "branch:wide", "subagents", "issues", "terminals"],
};

function running(id: string) {
  return {
    runtime: {
      status: "running" as const,
      activeRunId: RunId.make(id),
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "codex",
      lastError: null,
      updatedAt: "2026-06-20T00:05:00.000Z",
    },
    latestRun: {
      runId: RunId.make(id),
      status: "running" as const,
      requestedAt: "2026-06-20T00:00:00.000Z",
      startedAt: "2026-06-20T00:00:00.000Z",
      completedAt: null,
      assistantMessageId: null,
    },
  };
}

// 进出 Working 由模块级的跟踪器记着，所以每个用例用自己的会话 id。
async function renderSidebar(input: {
  id: string;
  working: boolean;
  project: Project;
  extra?: object;
}) {
  const proj = project("t3code");
  const thread = (id: string, p: Project, extra = {}) =>
    makeThreadFixture({
      environmentId: p.environmentId,
      id: ThreadId.make(`${input.id}-${id}`),
      projectId: p.id,
      title: "Fix flaky test in the sidebar rows",
      createdAt: "2026-06-20T00:00:00.000Z",
      ...extra,
    });
  vi.mocked(useProjects).mockReturnValue([proj, input.project]);
  vi.mocked(useQuietThreadShells).mockReturnValue([
    thread("probe", input.project, {
      ...(input.working ? running(`${input.id}-run`) : {}),
      ...input.extra,
    }),
    thread("filler", proj),
  ]);
  vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([proj.environmentId]));
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn().mockResolvedValue(null),
    routeDraftId: null,
    routeThreadRef: null,
  });
  const screen = await render(
    <SidebarProvider>
      <div className="flex h-[720px] w-72 min-w-0 flex-col overflow-hidden">
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </div>
    </SidebarProvider>,
  );
  if (input.working) {
    const toggle = screen.getByRole("button", { name: /^Working/ });
    if (toggle.element().getAttribute("aria-expanded") === "false") await userEvent.click(toggle);
  }
  const row = screen.container.querySelector<HTMLElement>(
    `[data-thread-item$="${input.id}-probe"]`,
  )!;
  return { screen, row, surface: row.querySelector<HTMLElement>("[data-sidebar-row]")! };
}

describe("Working 区的行（用户 12-11：只压 Working，其他区和外观设置不动）", () => {
  async function setup(stack: DisposableStack) {
    // 这里验的是「工作中」分区和原来的分组行，固定目录（默认开）要关掉。
    stack.use(
      memoryLocalStorage(realUseLocalStorage, { "t3code.cn.sidebarListOptionsOff": ["fixedTree"] }),
    );
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarRowLayout: USER_LAYOUT });
    await page.viewport(1280, 900);
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
  }

  it("没有标签的 Working 行只有标题和日期两行，同一个会话在 Active 里仍是整张卡片", async () => {
    using stack = new DisposableStack();
    await setup(stack);
    const untagged = project("misc");
    const active = await renderSidebar({ id: "idle", working: false, project: untagged });
    await using _active = active.screen;
    expect(active.surface.dataset.testid).toBe("sidebar-row-card");
    const cardHeight = active.surface.getBoundingClientRect().height;
    expect(cardHeight).toBeGreaterThan(56);

    const working = await renderSidebar({ id: "busy", working: true, project: untagged });
    await using _working = working.screen;
    expect(working.row.dataset.sidebarSection).toBe("working");
    expect(working.surface.dataset.testid).toBe("sidebar-row-outline");
    expect(working.surface.getBoundingClientRect().height).toBeLessThanOrEqual(56);
    expect(working.surface.getBoundingClientRect().height).toBeLessThan(cardHeight);
  });

  it("活动日期排在标签前面，没有标签时第二行也只放日期", async () => {
    using stack = new DisposableStack();
    await setup(stack);
    const pushed = new Date(2026, 11, 9, 23, 59).toISOString();
    const untagged = await renderSidebar({
      id: "dated-plain",
      working: false,
      project: project("misc"),
      extra: { latestUserAuthoredMessageAt: pushed },
    });
    await using _untagged = untagged.screen;
    const chip = untagged.row.querySelector<HTMLElement>("[data-sidebar-thread-active-date]")!;
    expect(chip.textContent).toBe("12-09");
    expect(untagged.row.querySelector("[data-sidebar-thread-tags]")).toBeNull();
    const title = untagged.row.querySelector<HTMLElement>("[dir=ltr]")!;
    expect(chip.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      title.getBoundingClientRect().bottom - 1,
    );

    const fallback = await renderSidebar({
      id: "dated-created",
      working: false,
      project: project("misc"),
    });
    await using _fallback = fallback.screen;
    expect(fallback.row.querySelector("[data-sidebar-thread-active-date]")!.textContent).toBe(
      "06-20",
    );

    const tagged = await renderSidebar({
      id: "dated-tagged",
      working: false,
      project: project("t3code"),
      extra: { latestUserAuthoredMessageAt: pushed },
    });
    await using _tagged = tagged.screen;
    const taggedChip = tagged.row.querySelector<HTMLElement>("[data-sidebar-thread-active-date]")!;
    const tags = tagged.row.querySelector<HTMLElement>("[data-sidebar-thread-tags]")!;
    expect(taggedChip.getBoundingClientRect().right).toBeLessThanOrEqual(
      tags.getBoundingClientRect().left,
    );
    expect(taggedChip.getBoundingClientRect().top).toBeCloseTo(tags.getBoundingClientRect().top, 0);
  });

  it("带标签的 Working 行多一行标签，行高与预留高度一致", async () => {
    using stack = new DisposableStack();
    await setup(stack);
    const tagged = await renderSidebar({ id: "tagged", working: true, project: project("t3code") });
    await using _tagged = tagged.screen;
    const height = tagged.surface.getBoundingClientRect().height;
    expect(height).toBeGreaterThan(40);
    expect(height).toBeLessThanOrEqual(60);
    // content-visibility 的预留高度要和渲染出来的内容一样，否则滚动会跳。
    const reserved = parseFloat(
      getComputedStyle(tagged.row).containIntrinsicBlockSize.replace("auto", ""),
    );
    expect(Math.abs(reserved - tagged.row.getBoundingClientRect().height)).toBeLessThan(1);
  });

  it("Working 行的第二行：日期在左，标签靠右；面板里把标签挪到空白前，行里跟着靠左", async () => {
    using stack = new DisposableStack();
    await setup(stack);
    const edges = (row: HTMLElement) => {
      const surface = row.querySelector<HTMLElement>("[data-sidebar-row]")!.getBoundingClientRect();
      const tags = row.querySelector<HTMLElement>("[data-sidebar-thread-tags]")!;
      const date = row.querySelector<HTMLElement>("[data-sidebar-thread-active-date]")!;
      return {
        tagsGap: surface.right - tags.getBoundingClientRect().right,
        dateLeft: date.getBoundingClientRect().left - surface.left,
        tagsLeft: tags.getBoundingClientRect().left,
        dateRight: date.getBoundingClientRect().right,
      };
    };
    const right = await renderSidebar({
      id: "tags-right",
      working: true,
      project: project("t3code"),
    });
    await using _right = right.screen;
    const onRight = edges(right.row);
    expect(onRight.tagsGap).toBeLessThan(16);
    expect(onRight.dateLeft).toBeLessThan(40);
    expect(onRight.tagsLeft - onRight.dateRight).toBeGreaterThan(16);
    await right.screen[Symbol.asyncDispose]();

    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarRowLayout: { ...USER_LAYOUT, bottom: ["tags", "spacer", "environment:wide"] },
    });
    const left = await renderSidebar({
      id: "tags-left",
      working: true,
      project: project("t3code"),
    });
    await using _left = left.screen;
    const onLeft = edges(left.row);
    expect(onLeft.tagsGap).toBeGreaterThan(40);
    expect(onLeft.tagsLeft - onLeft.dateRight).toBeLessThan(8);
  });

  it("Working 行的工作时长不换行，悬停时让位给「稍后 / 搞定」按钮", async () => {
    using stack = new DisposableStack();
    await setup(stack);
    const busy = await renderSidebar({
      id: "hover-time",
      working: true,
      project: project("t3code"),
    });
    await using _busy = busy.screen;
    const duration = busy.row.querySelector<HTMLElement>("[aria-hidden].text-xs")!;
    expect(getComputedStyle(duration.parentElement!).whiteSpace).toBe("nowrap");
    const slot = duration.closest<HTMLElement>(".justify-end")!;
    expect(getComputedStyle(slot).opacity).toBe("1");
    await userEvent.hover(busy.surface);
    await vi.waitFor(() => expect(getComputedStyle(slot).opacity).toBe("0"));
    expect(duration.getBoundingClientRect().height).toBeLessThan(20);
  });

  it("分组行没有连接竖线，组员标题与组名左边缘对齐", async () => {
    using stack = new DisposableStack();
    await setup(stack);
    const proj = project("t3code");
    const group = { id: "g1", name: "Sidebar Group Rework" };
    const thread = (id: string, extra = {}) =>
      makeThreadFixture({
        environmentId: proj.environmentId,
        id: ThreadId.make(`aligned-${id}`),
        projectId: proj.id,
        title: `Thread ${id}`,
        createdAt: "2026-06-20T00:00:00.000Z",
        group,
        ...extra,
      });
    vi.mocked(useProjects).mockReturnValue([proj]);
    vi.mocked(useQuietThreadShells).mockReturnValue([thread("a"), thread("b")]);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([proj.environmentId]));
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    await using screen = await render(
      <SidebarProvider>
        <div className="flex h-[720px] w-72 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    const left = (element: Element | null) => element!.getBoundingClientRect().left;
    const name = screen.container.querySelector("[data-sidebar-row^='group:active'] span.truncate");
    const row = screen.container.querySelector<HTMLElement>("[data-thread-item$='aligned-a']")!;
    // 行里除了行本身没有别的绝对定位的装饰，也就是没有连接线。
    expect(row.querySelector("[aria-hidden].absolute")).toBeNull();
    const title = row.querySelector("[data-sidebar-row] [dir=ltr]");
    // 偶发首次读到的位置偏 34px、立即重读即正确；推测与行所在 li 的 content-visibility:auto 有关，未证实，故等它稳定再比。
    await vi.waitFor(() => expect(Math.abs(left(title) - left(name))).toBeLessThan(1));
  });

  // 用户 12-11：“要么你就往左移”“没有分组的会话应该在分组的上面 而不是穿插在中间”。
  it("Working 里的分组只是一行小灰字，组员行和未分组行同样排版、左边对齐，未分组排在前面", async () => {
    using stack = new DisposableStack();
    await setup(stack);
    const proj = project("t3code");
    const group = (id: string) => ({ id, name: `Group ${id}` });
    const thread = (id: string, at: string, extra = {}) =>
      makeThreadFixture({
        environmentId: proj.environmentId,
        id: ThreadId.make(`order-${id}`),
        projectId: proj.id,
        title: `Thread ${id}`,
        createdAt: "2026-06-20T00:00:00.000Z",
        ...running(`order-${id}-run`),
        latestRun: { ...running(`order-${id}-run`).latestRun, requestedAt: at, startedAt: at },
        ...extra,
      });
    vi.mocked(useProjects).mockReturnValue([proj]);
    // 发送序里 solo 夹在两组之间。
    vi.mocked(useQuietThreadShells).mockReturnValue([
      thread("g", "2026-06-20T00:03:00.000Z", { group: group("g") }),
      thread("solo", "2026-06-20T00:02:00.000Z"),
      thread("h", "2026-06-20T00:01:00.000Z", { group: group("h") }),
    ]);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([proj.environmentId]));
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    await using screen = await render(
      <SidebarProvider>
        <div className="flex h-[720px] w-72 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    const toggle = screen.getByRole("button", { name: /^Working/ });
    if (toggle.element().getAttribute("aria-expanded") === "false") await userEvent.click(toggle);
    const rows = [
      ...screen.container.querySelectorAll<HTMLElement>(
        "[data-sidebar-group-caption], [data-sidebar-section=working] [data-sidebar-row]",
      ),
    ];
    const label = (row: HTMLElement) =>
      row.dataset.sidebarGroupCaption
        ? "caption"
        : row.dataset.sidebarRow?.replace(/^.*order-/, "");
    expect(rows.map(label)).toEqual(["solo", "caption", "g", "caption", "h"]);
    const [solo, caption, member] = rows as [HTMLElement, HTMLElement, HTMLElement];
    // 组标题：小号灰字「组名 · 成员数」，没有折叠箭头，也不是可点的行。
    expect(caption.textContent).toBe("Group g · 1");
    expect(caption.querySelector("svg")).toBeNull();
    expect(caption.hasAttribute("aria-expanded")).toBe(false);
    expect(getComputedStyle(caption).fontSize).toBe("11px");
    // 组员行和未分组行同一种紧凑行，标题左边对齐。
    expect(member.dataset.testid).toBe(solo.dataset.testid);
    const left = (element: Element | null) => element!.getBoundingClientRect().left;
    // 同上：首帧前读到的位置偶尔不对，等它稳定再比。
    await vi.waitFor(() => {
      expect(
        Math.abs(left(member.querySelector("[dir=ltr]")) - left(solo.querySelector("[dir=ltr]"))),
      ).toBeLessThan(1);
    });
    // 组名文字与行标题左对齐。
    expect(
      Math.abs(left(caption.querySelector("span")) - left(solo.querySelector("[dir=ltr]"))),
    ).toBeLessThan(1);
    // 「···」菜单按钮悬停时才出现。
    // 上游把按钮放进悬停才显示的外层，隐藏的是外层。
    const actions = caption.parentElement!.querySelector<HTMLElement>(
      "[data-sidebar-action-for]",
    )!.parentElement!;
    expect(getComputedStyle(actions).opacity).toBe("0");
    await userEvent.hover(caption.parentElement!);
    await vi.waitFor(() => expect(getComputedStyle(actions).opacity).toBe("1"));
  });

  // 用户 12-11：“这部分鼠标移上移开会变动高度 视觉效果不好”。
  it("悬停分组行时按钮浮在行尾，标题宽度和行高都不变", async () => {
    using stack = new DisposableStack();
    await setup(stack);
    const proj = project("t3code");
    const thread = (id: string) =>
      makeThreadFixture({
        environmentId: proj.environmentId,
        id: ThreadId.make(`hover-${id}`),
        projectId: proj.id,
        title: `Hover stays put ${id}`,
        createdAt: "2026-06-20T00:00:00.000Z",
        group: { id: "hover", name: "Hover Group" },
      });
    vi.mocked(useProjects).mockReturnValue([proj]);
    vi.mocked(useQuietThreadShells).mockReturnValue([thread("a"), thread("b")]);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([proj.environmentId]));
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    await using screen = await render(
      <SidebarProvider>
        <div className="flex h-[720px] w-72 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    const surface = screen.container.querySelector<HTMLElement>(
      "[data-thread-item$='hover-a'] [data-sidebar-row]",
    )!;
    const title = surface.querySelector("[dir=ltr]")!;
    const before = [title.getBoundingClientRect().width, surface.getBoundingClientRect().height];
    await userEvent.hover(surface);
    // 悬停生效：被按钮盖住的标题尾部淡出。
    expect(getComputedStyle(title).maskImage).toContain("linear-gradient");
    expect([title.getBoundingClientRect().width, surface.getBoundingClientRect().height]).toEqual(
      before,
    );
  });
});
