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
import { useNowMinute } from "../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import {
  useProjects,
  useQuietThreadShells,
  useServerConfigEnvironmentIds,
} from "../state/entities";
import type { Project } from "../types";
import { SIDEBAR_EXCLUDED_TAGS_KEY } from "../cn/sidebarTabs/sidebarTabs.logic";
import Sidebar from "./Sidebar";
import type { SidebarListOptionId } from "./sidebar/sidebarListOptions.cn";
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

// fork：「侧边栏线程行」面板里每个新选项，默认等于原来的行为，切换后侧栏跟着变（用户 12-11）。
// 验「工作中」分区的用例要关掉默认打开的固定目录（用户 12-28）。
const OFF_KEY = "t3code.cn.sidebarListOptionsOff";
const { useLocalStorage: realUseLocalStorage } = await vi.importActual<
  typeof import("../hooks/useLocalStorage")
>("../hooks/useLocalStorage");
const proj: Project = {
  id: ProjectId.make("t3code"),
  environmentId: EnvironmentId.make("local"),
  title: "t3code",
  workspaceRoot: "/projects/t3code",
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  scripts: [],
};

function running(id: string, at = "2026-06-20T00:00:00.000Z") {
  return {
    runtime: {
      status: "running" as const,
      activeRunId: RunId.make(id),
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "codex",
      lastError: null,
      updatedAt: at,
    },
    latestRun: {
      runId: RunId.make(id),
      status: "running" as const,
      requestedAt: at,
      startedAt: at,
      completedAt: null,
      assistantMessageId: null,
    },
  };
}

const thread = (id: string, extra: object = {}) =>
  makeThreadFixture({
    environmentId: proj.environmentId,
    id: ThreadId.make(id),
    projectId: proj.id,
    title: `Thread ${id}`,
    createdAt: "2026-06-20T00:00:00.000Z",
    ...extra,
  });

async function renderSidebar(
  stack: DisposableStack,
  input: {
    threads: ReturnType<typeof thread>[];
    off?: SidebarListOptionId[];
    settings?: Partial<typeof DEFAULT_CLIENT_SETTINGS>;
    excludedTags?: string[];
    collapsedGroups?: string[];
  },
) {
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, ...input.settings });
  stack.use(
    memoryLocalStorage(realUseLocalStorage, {
      [OFF_KEY]: input.off ?? [],
      [SIDEBAR_EXCLUDED_TAGS_KEY]: input.excludedTags ?? [],
      "t3code:sidebar:collapsed-groups": input.collapsedGroups ?? [],
    }),
  );
  await page.viewport(1280, 900);
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  vi.mocked(useProjects).mockReturnValue([proj]);
  vi.mocked(useQuietThreadShells).mockReturnValue(input.threads);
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
  const toggle = [...screen.container.querySelectorAll<HTMLElement>("button")].find((button) =>
    /^Working/.test(button.textContent ?? ""),
  );
  if (toggle?.getAttribute("aria-expanded") === "false") await userEvent.click(toggle);
  const row = (id: string) =>
    screen.container.querySelector<HTMLElement>(`[data-thread-item$=":${id}"]`)!;
  return { screen, row };
}

describe("侧栏行里的「活动日期」「标签」是面板里的布局项", () => {
  // 项目名也带 dir，按标题文字找标题。
  const titleOf = (row: HTMLElement, id: string) =>
    [...row.querySelectorAll<HTMLElement>("[dir]")].find(
      (element) => element.textContent === `Thread ${id}`,
    )!;

  it("默认在标题下一行先日期后标签；拖进「已隐藏」就不显示，拖到顶部就到顶行", async () => {
    using stack = new DisposableStack();
    const tagged = thread("layout-tagged", { tags: ["bugfix"] });
    const shown = await renderSidebar(stack, { threads: [tagged] });
    await using _shown = shown.screen;
    const row = shown.row("layout-tagged");
    const date = row.querySelector<HTMLElement>("[data-sidebar-thread-active-date]")!;
    const tags = row.querySelector<HTMLElement>("[data-sidebar-thread-tags]")!;
    const title = titleOf(row, "layout-tagged");
    expect(date.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      title.getBoundingClientRect().bottom - 1,
    );
    expect(date.getBoundingClientRect().right).toBeLessThanOrEqual(
      tags.getBoundingClientRect().left,
    );

    await shown.screen[Symbol.asyncDispose]();
    using hiddenStack = new DisposableStack();
    const hidden = await renderSidebar(hiddenStack, {
      threads: [thread("layout-hidden", { tags: ["bugfix"] })],
      settings: { sidebarRowLayout: { hidden: ["branch:wide", "activeDate", "tags"] } },
    });
    await using _hidden = hidden.screen;
    expect(hidden.row("layout-hidden").querySelector("[data-sidebar-thread-tags]")).toBeNull();
    expect(
      hidden.row("layout-hidden").querySelector("[data-sidebar-thread-active-date]"),
    ).toBeNull();

    await hidden.screen[Symbol.asyncDispose]();
    using topStack = new DisposableStack();
    const top = await renderSidebar(topStack, {
      threads: [thread("layout-top", { tags: ["bugfix"] })],
      settings: {
        sidebarRowLayout: { top: ["projectIcon", "projectName", "tags", "spacer", "time"] },
      },
    });
    await using _top = top.screen;
    const topRow = top.row("layout-top");
    const topTags = topRow.querySelector<HTMLElement>("[data-sidebar-thread-tags]")!;
    const topTitle = titleOf(topRow, "layout-top");
    expect(topTags.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      topTitle.getBoundingClientRect().top + 1,
    );
  });
});

describe("「列表与分组」的开关", () => {
  it("「工作中」里的单个会话：默认紧凑行，关掉后是整张卡片", async () => {
    using stack = new DisposableStack();
    const on = await renderSidebar(stack, {
      threads: [thread("solo-on", running("solo-on"))],
      off: ["fixedTree"],
    });
    await using _on = on.screen;
    expect(on.row("solo-on").dataset.sidebarSection).toBe("working");
    expect(on.row("solo-on").querySelector<HTMLElement>("[data-sidebar-row]")!.dataset.testid).toBe(
      "sidebar-row-outline",
    );
    await on.screen[Symbol.asyncDispose]();

    using offStack = new DisposableStack();
    const off = await renderSidebar(offStack, {
      threads: [thread("solo-off", running("solo-off"))],
      off: ["fixedTree", "workingSoloRow"],
    });
    await using _off = off.screen;
    expect(off.row("solo-off").dataset.sidebarSection).toBe("working");
    expect(
      off.row("solo-off").querySelector<HTMLElement>("[data-sidebar-row]")!.dataset.testid,
    ).toBe("sidebar-row-card");
  });

  it("分组跟着在跑的成员整组进工作中：关掉后分组留在原位", async () => {
    using stack = new DisposableStack();
    const group = { id: "gj", name: "Group gj" };
    const threads = (suffix: string) => [
      thread(`gj-a-${suffix}`, { group, ...running(`gj-a-${suffix}`) }),
      thread(`gj-b-${suffix}`, { group }),
      thread(`gj-solo-${suffix}`),
    ];
    const on = await renderSidebar(stack, {
      threads: threads("on"),
      off: ["fixedTree"],
      excludedTags: ["bugfix"],
    });
    await using _on = on.screen;
    expect(on.row("gj-a-on").dataset.sidebarSection).toBe("working");
    expect(on.row("gj-b-on").dataset.sidebarSection).toBe("working");
    expect(on.row("gj-solo-on").dataset.sidebarSection).not.toBe("working");
    // 整组只有一个组头。
    const captions = on.screen.container.querySelectorAll(
      "[data-sidebar-group-caption], [data-sidebar-row^='group:']",
    );
    expect([...captions].map((caption) => caption.textContent)).toEqual(["Group gj · 2"]);
    expect(on.row("gj-a-on").querySelector<HTMLElement>("[data-sidebar-row]")!.dataset.testid).toBe(
      "sidebar-row-outline",
    );
    await on.screen[Symbol.asyncDispose]();

    // 「工作中」用紧凑行关掉：组员是整张卡片，组标题仍是小灰字。
    using cardStack = new DisposableStack();
    const cards = await renderSidebar(cardStack, {
      threads: threads("card"),
      off: ["fixedTree", "workingSoloRow"],
    });
    await using _cards = cards.screen;
    expect(
      cards.row("gj-a-card").querySelector<HTMLElement>("[data-sidebar-row]")!.dataset.testid,
    ).toBe("sidebar-row-card");
    expect(cards.screen.container.querySelector("[data-sidebar-group-caption]")?.textContent).toBe(
      "Group gj · 2",
    );
    await cards.screen[Symbol.asyncDispose]();

    using offStack = new DisposableStack();
    const off = await renderSidebar(offStack, {
      threads: threads("off"),
      off: ["fixedTree", "groupsJoinWorking"],
    });
    await using _off = off.screen;
    expect(off.row("gj-a-off").dataset.sidebarSection).not.toBe("working");
    expect(off.row("gj-b-off").dataset.sidebarSection).not.toBe("working");
    expect(off.screen.container.querySelector("[data-sidebar-group-caption]")).toBeNull();
  });

  it("在 Active 里折起过的组，整组进 Working 后成员仍然可见；旧版留下的 Working 折叠记录不会把它藏起来", async () => {
    using stack = new DisposableStack();
    const group = { id: "gc", name: "Group gc" };
    const threads = [
      thread("gc-run", { group, ...running("gc-run") }),
      thread("gc-idle", { group }),
    ];
    const collapsed = await renderSidebar(stack, {
      threads,
      off: ["fixedTree"],
      excludedTags: ["bugfix"],
      collapsedGroups: ["gc", "group:working:gc"],
    });
    await using _collapsed = collapsed.screen;
    for (const id of ["gc-run", "gc-idle"]) {
      expect(collapsed.row(id).dataset.sidebarSection).toBe("working");
      expect(collapsed.row(id).getBoundingClientRect().height).toBeGreaterThan(0);
    }
  });

  it("未分组在前：默认单个会话排在分组前，关掉后按原来的顺序穿插", async () => {
    using stack = new DisposableStack();
    const group = { id: "uf", name: "Group uf" };
    // 常规区按 order key 排：组成员的 key 在单个会话之前。
    const threads = (suffix: string) => [
      thread(`uf-g-${suffix}`, { group, activeOrderKey: "a0" }),
      thread(`uf-solo-${suffix}`, { activeOrderKey: "a1" }),
    ];
    const order = (screen: Awaited<ReturnType<typeof renderSidebar>>["screen"]) =>
      [...screen.container.querySelectorAll<HTMLElement>("[data-thread-item]")].map((item) =>
        item.dataset.threadItem!.replace(/^.*:uf-/, ""),
      );
    const on = await renderSidebar(stack, { threads: threads("on"), excludedTags: ["bugfix"] });
    await using _on = on.screen;
    expect(order(on.screen)).toEqual(["solo-on", "g-on"]);
    await on.screen[Symbol.asyncDispose]();

    using offStack = new DisposableStack();
    const off = await renderSidebar(offStack, { threads: threads("off"), off: ["ungroupedFirst"] });
    await using _off = off.screen;
    expect(order(off.screen)).toEqual(["g-off", "solo-off"]);
  });

  it("简洁侧栏：状态图标、按状态排序、工作中抽屉都能单独关掉", async () => {
    using stack = new DisposableStack();
    const boring = { boringSidebarEnabled: true };
    // 发送序里 plain 比 asks 新；按状态排序时需要处理的 asks 排前面。
    // 固定“现在”：线程时间离它太远会被自动结案，从而移出要比的区段。
    const now = Date.parse("2026-12-11T12:00:00.000Z");
    vi.mocked(useNowMinute).mockReturnValue("2026-12-11T12:00");
    stack.defer(() => vi.mocked(useNowMinute).mockReset());
    const hoursAgo = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
    const threads = (suffix: string) => [
      thread(`fs-plain-${suffix}`, { latestUserAuthoredMessageAt: hoursAgo(3) }),
      thread(`fs-asks-${suffix}`, {
        latestUserAuthoredMessageAt: hoursAgo(5),
        hasPendingUserInput: true,
      }),
      thread(`fs-run-${suffix}`, {
        latestUserAuthoredMessageAt: hoursAgo(4),
        ...running(`fs-run-${suffix}`, hoursAgo(4)),
      }),
    ];
    const order = (screen: Awaited<ReturnType<typeof renderSidebar>>["screen"]) =>
      [...screen.container.querySelectorAll<HTMLElement>("[data-thread-item]")]
        .filter((item) => item.dataset.sidebarSection !== "working")
        .map((item) => item.dataset.threadItem!.replace(/^.*:fs-/, "").replace(/-\w+$/, ""));
    // 行里除了标题、日期和标签之外的字：状态只显示图标时为空。
    const statusText = (row: HTMLElement, title: string) =>
      row
        .querySelector("[data-sidebar-row]")!
        .textContent!.replace(title, "")
        .replace(/\d{2}-\d{2}/, "")
        .replace(/#\w+/g, "")
        .trim();
    const on = await renderSidebar(stack, {
      threads: threads("on"),
      settings: boring,
      off: ["fixedTree"],
    });
    await using _on = on.screen;
    expect(order(on.screen)).toEqual(["asks", "plain"]);
    expect(on.row("fs-run-on").dataset.sidebarSection).toBe("working");
    expect(statusText(on.row("fs-asks-on"), "Thread fs-asks-on")).toBe("");
    await on.screen[Symbol.asyncDispose]();

    using offStack = new DisposableStack();
    const off = await renderSidebar(offStack, {
      threads: threads("off"),
      settings: boring,
      off: ["fixedTree", "folderStatusOrder", "folderWorkingShelf", "folderStatusIconOnly"],
    });
    await using _off = off.screen;
    expect(order(off.screen)).toEqual(["plain", "run", "asks"]);
    expect(off.row("fs-run-off").dataset.sidebarSection).not.toBe("working");
    expect(statusText(off.row("fs-asks-off"), "Thread fs-asks-off")).not.toBe("");
  });

  it("标签过滤条：默认显示并按排除项过滤，关掉后不显示也不过滤", async () => {
    using stack = new DisposableStack();
    const threads = (suffix: string) => [
      thread(`tf-tagged-${suffix}`, { tags: ["bugfix"] }),
      thread(`tf-plain-${suffix}`),
    ];
    const on = await renderSidebar(stack, { threads: threads("on"), excludedTags: ["bugfix"] });
    await using _on = on.screen;
    expect(on.screen.container.querySelector("[data-thread-item$=':tf-tagged-on']")).toBeNull();
    expect(on.screen.container.textContent).toContain("#bugfix");
    await on.screen[Symbol.asyncDispose]();

    using offStack = new DisposableStack();
    const off = await renderSidebar(offStack, {
      threads: threads("off"),
      off: ["tagFilterBar"],
      excludedTags: ["bugfix"],
    });
    await using _off = off.screen;
    expect(off.row("tf-tagged-off")).not.toBeNull();
    expect(off.screen.getByRole("button", { name: "给当前会话打标签" }).query()).toBeNull();
  });
});
