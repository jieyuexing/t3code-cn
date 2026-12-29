// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import appCss from "../index.css?inline";
import { researchTagFor } from "@t3tools/client-runtime/state/research-threads";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { memoryLocalStorage } from "../../test/memoryLocalStorage.cn";
import { act, render } from "../../test/render";
import { makeThreadFixture } from "../test-fixtures";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import {
  readEnvironmentServerConfigLoaded,
  readThreadShells,
  useProjects,
  useQuietThreadShells,
  useServerConfigEnvironmentIds,
} from "../state/entities";
import { useConnectedEnvironmentIds } from "../state/environments";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentsWithScope,
} from "../state/session";
import { threadTriagePermitted, useOrchestrationCommand } from "../state/use-orchestration-command";
import type { Project } from "../types";
import { SidebarListOptionsSection } from "./settings/SidebarListOptionsSection.cn";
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
// 按住 Mod 才有跳转提示，测试环境没有服务端下发的快捷键。
vi.mock(import("../state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig(
    ([1, 2, 3, 4] as const).map((n) => ({ key: `mod+${n}`, command: `thread.jump.${n}` as const })),
  );
  return { ...(await original()), primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

// fork：固定目录（用户 12-28）。会话留在原位和原组，组内行缩进并用竖线连到组头。
const OFF_KEY = "t3code.cn.sidebarListOptionsOff";
const { useLocalStorage: realUseLocalStorage } = await vi.importActual<
  typeof import("../hooks/useLocalStorage")
>("../hooks/useLocalStorage");

const project = (id: string): Project => ({
  id: ProjectId.make(id),
  environmentId: EnvironmentId.make("local"),
  title: id,
  workspaceRoot: `/projects/${id}`,
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  scripts: [],
});
const notes = project("notes");
const device = project("device");

type Status = "idle" | "running" | "input" | "approval" | "done" | "failed";

const at = (day: number, minute = 0) =>
  `2026-12-${String(day).padStart(2, "0")}T10:${String(minute).padStart(2, "0")}:00.000Z`;

/** 一轮会话在某个状态下的 shell 字段；`sent` 是这轮的发送时间。 */
function statusFields(id: string, status: Status, sent: string) {
  if (status === "idle") return {};
  const runId = RunId.make(`${id}-run`);
  const settled = status === "done" || status === "failed";
  return {
    hasPendingUserInput: status === "input",
    hasPendingApprovals: status === "approval",
    latestUserAuthoredMessageAt: sent,
    lastVisitedAt: at(1),
    runtime: {
      status: settled ? ("idle" as const) : ("running" as const),
      activeRunId: settled ? null : runId,
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "codex",
      lastError: status === "failed" ? "boom" : null,
      updatedAt: sent,
    },
    latestRun: {
      runId,
      status:
        status === "done"
          ? ("completed" as const)
          : status === "failed"
            ? ("failed" as const)
            : ("running" as const),
      requestedAt: sent,
      startedAt: sent,
      completedAt: settled ? sent : null,
      assistantMessageId: null,
    },
  };
}

interface Spec {
  id: string;
  title?: string;
  project?: Project;
  group?: ThreadGroup;
  day: number;
  /** 子会话的内部标签。 */
  researchOf?: string;
  extra?: object;
}

const shell = (spec: Spec, status: Status = "idle", sent = at(spec.day, 30)) => {
  const thread = makeThreadFixture({
    environmentId: (spec.project ?? notes).environmentId,
    id: ThreadId.make(spec.id),
    projectId: (spec.project ?? notes).id,
    title: spec.title ?? `Thread ${spec.id}`,
    createdAt: at(spec.day),
    ...(spec.group ? { group: spec.group } : {}),
    ...statusFields(spec.id, status, sent),
    ...spec.extra,
  });
  if (!spec.researchOf) return thread;
  const tags = [researchTagFor(ThreadId.make(spec.researchOf))];
  return { ...thread, source: { ...thread.source, tags } };
};

async function renderSidebar(
  stack: DisposableStack,
  input: {
    threads: ReturnType<typeof shell>[];
    off?: string[];
    settings?: Partial<typeof DEFAULT_CLIENT_SETTINGS>;
    collapsedGroups?: string[];
    width?: number;
    projects?: Project[];
    route?: string;
    expandedShelves?: boolean;
  },
) {
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, ...input.settings });
  stack.use(
    memoryLocalStorage(realUseLocalStorage, {
      [OFF_KEY]: input.off ?? [],
      "t3code.cn.sidebarGroupFilter": { only: null, hidden: [] },
      "t3code:sidebar:collapsed-groups": input.collapsedGroups ?? [],
      "t3code:sidebar:snoozed-expanded": input.expandedShelves ?? false,
      "t3code:sidebar:settled-expanded": input.expandedShelves ?? false,
    }),
  );
  await page.viewport(1280, 900);
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  vi.mocked(useProjects).mockReturnValue(input.projects ?? [notes, device]);
  vi.mocked(useQuietThreadShells).mockReturnValue(input.threads);
  vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([notes.environmentId]));
  vi.mocked(useThreadRouteTarget).mockReturnValue(
    input.route
      ? {
          kind: "server",
          threadRef: {
            environmentId: notes.environmentId,
            threadId: ThreadId.make(input.route),
          },
        }
      : null,
  );
  vi.mocked(useNowMinute).mockReturnValue("2026-12-11T12:00");
  stack.defer(() => vi.mocked(useNowMinute).mockReset());
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: { environmentId: notes.environmentId, projectId: notes.id },
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn().mockResolvedValue(null),
    routeDraftId: null,
    routeThreadRef: null,
  });
  const routeReveal = { observedKey: null, pendingKey: null };
  const ui = () => (
    <SidebarProvider>
      <div
        data-testid="frame"
        className="flex h-[860px] min-w-0 flex-col overflow-hidden"
        style={{ width: input.width ?? 288 }}
      >
        <Sidebar routeReveal={routeReveal} />
      </div>
    </SidebarProvider>
  );
  const screen = await render(ui());
  const row = (id: string) =>
    screen.container.querySelector<HTMLElement>(`[data-thread-item$=":${id}"]`)!;
  const heading = (groupId: string) =>
    screen.container.querySelector<HTMLElement>(`[data-sidebar-row="group:active:${groupId}"]`)!;
  /** 从上到下的组头和会话行，会话带所在分区。 */
  const listed = () =>
    [
      ...screen.container.querySelectorAll<HTMLElement>(
        "[data-thread-item], [data-sidebar-row^='group:'], [data-sidebar-group-caption]",
      ),
    ].map((element) =>
      element.dataset.threadItem
        ? `${element.dataset.sidebarSection}:${element.dataset.threadItem.replace(/^.*:/, "")}`
        : (element.dataset.sidebarRow ?? element.dataset.sidebarGroupCaption)!.replace(/^.*:/, ""),
    );
  const update = async (threads: ReturnType<typeof shell>[]) => {
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    await screen.rerender(ui());
  };
  return { screen, row, heading, listed, update };
}

const mem = { id: "mem", name: "MEM" };
const handheld = { id: "hand", name: "Handheld devices" };

/** 每一轮把这串状态错开一格派给各会话，发送时间也跟着前进。 */
const STATUSES: Status[] = ["running", "input", "done", "failed", "approval", "idle"];
const phase = (specs: Spec[], turn: number) =>
  specs.map((spec, index) =>
    shell(spec, STATUSES[(index + turn) % STATUSES.length]!, at(10, turn * 7 + index)),
  );

const ORDER_SPECS: Spec[] = [
  { id: "solo-a", day: 9 },
  { id: "solo-b", day: 8 },
  { id: "eng", day: 7, group: mem },
  { id: "math", day: 6, group: mem },
  { id: "main", day: 5, group: handheld },
  { id: "planet", day: 4, group: handheld, project: device },
  { id: "radar", day: 3, group: handheld },
];

/** 让会话可以拖动，返回收到写操作的 mock。 */
function allowDrag(stack: DisposableStack, threads: ReturnType<typeof shell>[]) {
  const write = vi.fn(async (_call: { input?: { threadId: string; orderKey?: string } }) =>
    AsyncResult.success(undefined),
  );
  const online = [
    vi.mocked(readThreadShells).mockReturnValue(threads),
    vi.mocked(readEnvironmentScope).mockReturnValue(true),
    vi.mocked(threadTriagePermitted).mockReturnValue(true),
    vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true),
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([notes.environmentId]),
    vi.mocked(useEnvironmentScope).mockReturnValue(true),
    vi.mocked(useEnvironmentsWithScope).mockReturnValue(new Set([notes.environmentId])),
    vi.mocked(useOrchestrationCommand).mockReturnValue(write as never),
  ];
  stack.defer(() => online.forEach((mock) => mock.mockReset()));
  return write;
}

describe("固定目录：状态变化不挪位置", () => {
  it("在跑、等待、完成、出错轮换时整列顺序和所在的组不变，没有「工作中」分区", async () => {
    using stack = new DisposableStack();
    const shown = await renderSidebar(stack, { threads: ORDER_SPECS.map((spec) => shell(spec)) });
    await using _shown = shown.screen;
    const before = shown.listed();
    // 组内沿用原顺序：首条在前，新成员排尾。
    expect(before).toEqual([
      "active:solo-a",
      "active:solo-b",
      "mem",
      "active:math",
      "active:eng",
      "hand",
      "active:radar",
      "active:planet",
      "active:main",
    ]);
    for (let turn = 0; turn < STATUSES.length * 2; turn += 1) {
      await shown.update(phase(ORDER_SPECS, turn));
      expect(shown.listed(), `turn ${turn}`).toEqual(before);
      expect(
        shown.screen.container.querySelector("[data-testid=sidebar-working-header]"),
      ).toBeNull();
    }
  });

  it.each(["idle", "running"] as const)(
    "手动拖动 %s 的会话照旧可用，写回后状态变化不打回原位",
    async (status) => {
      using stack = new DisposableStack();
      const specs = ORDER_SPECS.slice(0, 2);
      const threads = specs.map((spec) => shell(spec, status));
      const write = allowDrag(stack, threads);
      const shown = await renderSidebar(stack, { threads });
      await using _shown = shown.screen;
      expect(shown.listed()).toEqual(["active:solo-a", "active:solo-b"]);
      const surface = (id: string) =>
        shown.row(id).querySelector<HTMLElement>("[data-sidebar-row]")!;
      await userEvent.dragAndDrop(surface("solo-b"), surface("solo-a"), { steps: 8 });
      const saved = () =>
        new Map(
          write.mock.calls.flatMap(([call]) =>
            call?.input?.orderKey ? [[call.input.threadId, call.input.orderKey] as const] : [],
          ),
        );
      await expect.poll(() => saved().size).toBeGreaterThan(0);
      // 把写下的排序键带回会话，拖放的临时顺序才会放手，后面看的是真实排序。
      const landed = (next: Status, sent: string) =>
        specs.map((spec) => {
          const orderKey = saved().get(spec.id);
          return shell(
            orderKey
              ? { ...spec, extra: { activeOrderKey: orderKey, activeOrderAt: at(11) } }
              : spec,
            next,
            sent,
          );
        });
      await shown.update(landed(status, at(11, 1)));
      await shown.update(landed("running", at(11, 5)));
      expect(shown.listed()).toEqual(["active:solo-b", "active:solo-a"]);
      await shown.update(landed("done", at(11, 9)));
      expect(shown.listed()).toEqual(["active:solo-b", "active:solo-a"]);
      // 不带写回的键就是原来的顺序，说明上面没有被临时顺序罩住。
      await shown.update(specs.map((spec) => shell(spec, "done", at(11, 10))));
      expect(shown.listed()).toEqual(["active:solo-a", "active:solo-b"]);
    },
  );

  it("项目文件夹视图里发新消息和状态变化也不重排", async () => {
    using stack = new DisposableStack();
    const specs = ORDER_SPECS.filter((spec) => !spec.project).map(
      ({ group: _group, ...spec }) => spec,
    );
    const shown = await renderSidebar(stack, {
      threads: specs.map((spec) => shell(spec)),
      settings: { boringSidebarEnabled: true },
    });
    await using _shown = shown.screen;
    const before = shown.listed();
    expect(before.length).toBeGreaterThan(3);
    for (let turn = 0; turn < STATUSES.length; turn += 1) {
      await shown.update(phase(specs, turn));
      expect(shown.listed(), `turn ${turn}`).toEqual(before);
    }
  });

  it("关掉开关后回到原来的行为：在跑的进「工作中」，组整组跟着走，没有竖线", async () => {
    using stack = new DisposableStack();
    const shown = await renderSidebar(stack, {
      threads: ORDER_SPECS.map((spec) => shell(spec, spec.id === "eng" ? "running" : "idle")),
      off: ["fixedTree"],
    });
    await using _shown = shown.screen;
    const toggle = shown.screen.getByRole("button", { name: /^Working/ });
    await userEvent.click(toggle);
    expect(shown.row("eng").dataset.sidebarSection).toBe("working");
    expect(shown.row("math").dataset.sidebarSection).toBe("working");
    expect(shown.screen.container.querySelector("[data-sidebar-tree-line]")).toBeNull();
  });

  it("收起的组头显示组内最要紧的状态", async () => {
    using stack = new DisposableStack();
    const shown = await renderSidebar(stack, {
      threads: [
        shell({ id: "c-run", day: 3, group: mem }, "running"),
        shell({ id: "c-ask", day: 2, group: mem }, "input"),
      ],
      collapsedGroups: ["mem"],
    });
    await using _shown = shown.screen;
    expect(shown.heading("mem").querySelector(".sr-only")?.textContent).toBe("Input");
    await shown.update([
      shell({ id: "c-run", day: 3, group: mem }, "running"),
      shell({ id: "c-ask", day: 2, group: mem }, "idle"),
    ]);
    expect(shown.heading("mem").querySelector(".sr-only")?.textContent).toBe("Working");
  });

  it("面板里固定目录默认开，只对「工作中」起作用的开关写明不生效", async () => {
    using stack = new DisposableStack();
    stack.use(memoryLocalStorage(realUseLocalStorage, { [OFF_KEY]: [] }));
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    await using screen = await render(<SidebarListOptionsSection />);
    const option = (id: string) =>
      screen.container.querySelector<HTMLElement>(`[data-sidebar-list-option="${id}"]`)!;
    expect(option("fixedTree").querySelector("[role=switch]")!.getAttribute("aria-checked")).toBe(
      "true",
    );
    for (const id of [
      "groupsJoinWorking",
      "workingSoloRow",
      "folderStatusOrder",
      "folderWorkingShelf",
    ]) {
      expect(option(id).textContent, id).toContain("No effect while Fixed directory is on.");
    }
    expect(option("ungroupedFirst").textContent).not.toContain("Fixed directory");
    const disabled = (id: string) =>
      option(id).querySelector("[role=switch]")!.hasAttribute("data-disabled");
    expect(disabled("workingSoloRow")).toBe(true);
    await userEvent.click(option("fixedTree").querySelector("[role=switch]")!);
    expect(disabled("workingSoloRow")).toBe(false);
  });
});

const rect = (element: Element) => element.getBoundingClientRect();
const centerX = (element: Element) => rect(element).left + rect(element).width / 2;
const headingParts = (heading: HTMLElement) => ({
  chevron: heading.querySelector("svg")!,
  name: heading.querySelector("span.truncate")!,
});
const titleOf = (row: HTMLElement, title: string) =>
  [...row.querySelectorAll<HTMLElement>("[data-sidebar-row] [dir]")].find(
    (element) => element.textContent === title,
  )!;

/** 某一层竖线实际画出来的纵向区间：content-visibility 的行会裁掉越出行框的部分。 */
function paintedSegments(container: Element, x: number) {
  return [...container.querySelectorAll<HTMLElement>("[data-sidebar-tree-line]")]
    .filter((line) => Math.abs(centerX(line) - x) < 1)
    .map((line) => {
      const own = rect(line);
      const item = line.closest("li")!;
      const clips = getComputedStyle(item).contentVisibility === "auto";
      return {
        top: clips ? Math.max(own.top, rect(item).top) : own.top,
        bottom: clips ? Math.min(own.bottom, rect(item).bottom) : own.bottom,
        width: own.width,
      };
    })
    .toSorted((left, right) => left.top - right.top);
}

/** 竖线对准组箭头中心，从组头下沿连到组里最靠下那一行的下沿，中间不断开。 */
function expectLine(container: Element, heading: HTMLElement, members: HTMLElement[]) {
  const x = centerX(headingParts(heading).chevron);
  const headingBottom = rect(heading.closest("li")!).bottom;
  const end = Math.max(...members.map((member) => rect(member).bottom));
  // 同一列上别的组也有线，只看本组范围内的几段。
  const segments = paintedSegments(container, x).filter(
    (segment) => segment.bottom > headingBottom && segment.top < end - 1,
  );
  expect(segments.length, "line segments").toBeGreaterThan(0);
  for (const segment of segments) {
    expect(segment.width).toBeGreaterThanOrEqual(1);
    expect(segment.width).toBeLessThanOrEqual(1.5);
  }
  expect(Math.abs(segments[0]!.top - headingBottom)).toBeLessThanOrEqual(1);
  let reached = segments[0]!.bottom;
  for (const segment of segments.slice(1)) {
    expect(segment.top - reached, "gap in the line").toBeLessThanOrEqual(0.5);
    reached = Math.max(reached, segment.bottom);
  }
  expect(Math.abs(reached - end)).toBeLessThanOrEqual(0.5);
}

const icon = { kind: "lucide", name: "gamepad-2", color: "blue" } as const;
const sub = { id: "sub", name: "Firmware", parents: [{ id: "hand", name: "Handheld devices" }] };
const deep = {
  id: "deep",
  name: "Boards",
  parents: [
    { id: "hand", name: "Handheld devices" },
    { id: "sub", name: "Firmware" },
  ],
};
const LONG = "A rather long thread title that cannot possibly fit in a narrow sidebar column";
const TREE_SPECS: Spec[] = [
  { id: "solo", day: 9 },
  { id: "eng", day: 8, group: mem },
  { id: "math", day: 7, group: mem, title: LONG },
  { id: "main", day: 6, group: handheld },
  {
    id: "note",
    day: 6,
    title: "Power draw notes",
    researchOf: "main",
  },
  { id: "planet", day: 5, group: handheld, project: device },
  { id: "boot", day: 4, group: sub },
  { id: "board", day: 3, group: deep, title: `${LONG} 2` },
  { id: "badge", day: 2, group: { id: "iconed", name: "Arcade", icon } },
];

describe("固定目录：缩进加竖线", () => {
  it.each([
    ["light", 288],
    ["light", 208],
    ["dark", 288],
    ["dark", 208],
  ] as const)("%s %ipx：竖线对准箭头、连续，组员标题比组名靠右 0–6px", async (theme, width) => {
    using stack = new DisposableStack();
    document.documentElement.classList.toggle("dark", theme === "dark");
    stack.defer(() => document.documentElement.classList.remove("dark"));
    const shown = await renderSidebar(stack, {
      threads: TREE_SPECS.map((spec) => shell(spec, spec.id === "math" ? "running" : "idle")),
      width,
    });
    await using _shown = shown.screen;
    const container = shown.screen.container;
    await vi.waitFor(() =>
      expect(shown.row("board").getBoundingClientRect().height).toBeGreaterThan(20),
    );

    const rows = (...ids: string[]) => ids.map(shown.row);
    expectLine(container, shown.heading("mem"), rows("eng", "math"));
    expectLine(container, shown.heading("hand"), rows("main", "planet", "boot", "board"));
    expectLine(container, shown.heading("sub"), rows("boot", "board"));
    expectLine(container, shown.heading("deep"), rows("board"));
    const line = container.querySelector<HTMLElement>("[data-sidebar-tree-line]")!;
    expect(getComputedStyle(line).borderInlineStartColor).not.toBe("rgba(0, 0, 0, 0)");

    for (const [groupId, id, title] of [
      ["mem", "eng", "Thread eng"],
      ["mem", "math", LONG],
      ["hand", "planet", "Thread planet"],
      ["sub", "boot", "Thread boot"],
      ["deep", "board", `${LONG} 2`],
    ] as const) {
      const text = titleOf(shown.row(id), title);
      const offset = rect(text).left - rect(headingParts(shown.heading(groupId)).name).left;
      expect(offset, `${id} title offset`).toBeGreaterThanOrEqual(0);
      expect(offset, `${id} title offset`).toBeLessThanOrEqual(6);
      expect(rect(text).width, `${id} title width`).toBeGreaterThan(60);
    }

    // 组头带图标时组员不再右移，和其他组的组员左对齐。
    const left = (id: string) => rect(titleOf(shown.row(id), `Thread ${id}`)).left;
    expect(headingParts(shown.heading("iconed")).name).toBeTruthy();
    expect(left("badge")).toBeCloseTo(left("eng"), 1);

    // 单项目的组不画项目图标；跨项目的组保留，且不落在组箭头那一列。
    const projectIcon = (id: string) => shown.row(id).querySelector("[data-sidebar-tree-icon]");
    expect(projectIcon("eng")).toBeNull();
    expect(projectIcon("math")).toBeNull();
    const arrow = rect(headingParts(shown.heading("hand")).chevron);
    for (const id of ["main", "planet"]) {
      const box = rect(projectIcon(id)!);
      expect(box.left, `${id} icon`).toBeGreaterThanOrEqual(arrow.right);
      const title = titleOf(shown.row(id), `Thread ${id}`);
      expect(box.right, `${id} icon`).toBeLessThanOrEqual(rect(title).left);
    }

    // 未分组的行不画线。
    expect(shown.row("solo").querySelector("[data-sidebar-tree-line]")).toBeNull();
    expect(shown.row("solo").querySelector("[data-sidebar-row]")!.getAttribute("data-testid")).toBe(
      "sidebar-row-card",
    );
  });

  it("刚抓起、还没换位置时，其他行一律不动", async () => {
    using stack = new DisposableStack();
    const threads = TREE_SPECS.map((spec) => shell(spec));
    allowDrag(stack, threads);
    const shown = await renderSidebar(stack, { threads });
    await using _shown = shown.screen;
    await vi.waitFor(() => expect(rect(shown.row("main")).height).toBeGreaterThan(20));
    const items = () => [
      ...shown.screen.container.querySelectorAll<HTMLElement>(
        "[data-thread-item], li:has(> [data-sidebar-row^='group:'])",
      ),
    ];
    const dragged = shown.row("eng");
    const surface = dragged.querySelector<HTMLElement>("[data-sidebar-row]")!;
    const { left, top } = rect(surface);
    const pointer = (type: string, y: number, buttons: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerId: 1,
        button: 0,
        buttons,
        clientX: left + 60,
        clientY: top + y,
      });
    await act(() => {
      surface.dispatchEvent(pointer("pointerdown", 10, 1));
    });
    for (const y of [16, 18, 20]) {
      await act(() => {
        document.dispatchEvent(pointer("pointermove", y, 1));
      });
    }
    // 抓起的行跟着指针走，确认拖动真的开始了。
    await vi.waitFor(() => expect(dragged.style.transform).not.toBe(""));
    const moved = items()
      .filter(
        (item) =>
          item !== dragged && !["", "translate3d(0px, 0px, 0px)"].includes(item.style.transform),
      )
      .map((item) => [item.dataset.threadItem, item.style.transform]);
    await act(() => {
      document.dispatchEvent(pointer("pointerup", 20, 0));
    });
    expect(moved).toEqual([]);
  });

  it("外层组收起时，留着的当前会话只连到看得见的组头", async () => {
    using stack = new DisposableStack();
    const shown = await renderSidebar(stack, {
      threads: TREE_SPECS.map((spec) => shell(spec)),
      collapsedGroups: ["hand"],
      route: "board",
    });
    await using _shown = shown.screen;
    expect(shown.heading("sub")).toBeNull();
    expect(shown.row("board").querySelectorAll("[data-sidebar-tree-line]")).toHaveLength(1);
  });

  it("悬停前后行高不变", async () => {
    using stack = new DisposableStack();
    const shown = await renderSidebar(stack, { threads: TREE_SPECS.map((spec) => shell(spec)) });
    await using _shown = shown.screen;
    for (const id of ["eng", "math", "planet", "board"]) {
      const surface = shown.row(id).querySelector<HTMLElement>("[data-sidebar-row]")!;
      const before = [rect(shown.row(id)).height, rect(surface).height];
      await userEvent.hover(surface);
      expect([rect(shown.row(id)).height, rect(surface).height], id).toEqual(before);
    }
  });
});

it.each([
  ["卡片与分组行", {}],
  ["单行", { boringSidebarEnabled: true, boringSidebarMultilineRows: false }],
  ["多行", { boringSidebarEnabled: true, boringSidebarMultilineRows: true }],
] as const)("%s：普通分组行改名时悬停按钮不出现、标题框不渐隐", async (_layout, settings) => {
  using stack = new DisposableStack();
  const threads = [shell({ id: "kept", day: 5, group: handheld, title: `${LONG} k` }, "input")];
  allowDrag(stack, threads);
  const shown = await renderSidebar(stack, { threads, width: 208, settings });
  await using _shown = shown.screen;
  const row = shown.row("kept");
  const surface = row.querySelector<HTMLElement>("[data-sidebar-row]")!;
  const shownControls = () =>
    [...surface.querySelectorAll("button")].filter((button) => {
      if (getComputedStyle(button).visibility === "hidden") return false;
      for (let node: HTMLElement | null = button; node && node !== row; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.opacity === "0" || style.display === "none") return false;
      }
      return true;
    });
  await userEvent.hover(surface, { position: { x: 4, y: 4 } });
  await expect.poll(() => shownControls().length).toBeGreaterThan(0);
  await act(() => surface.focus());
  await userEvent.keyboard("{F2}");
  await expect.poll(() => row.querySelector("input")).not.toBeNull();
  const input = row.querySelector("input")!;
  await userEvent.hover(surface, { position: { x: 4, y: 4 } });
  expect(shownControls()).toHaveLength(0);
  for (let node: HTMLElement | null = input; node && node !== row; node = node.parentElement) {
    expect(getComputedStyle(node).maskImage).toBe("none");
  }
  const box = rect(input);
  for (const x of [box.left + 3, box.left + box.width / 2, box.right - 3]) {
    expect(document.elementFromPoint(x, box.top + box.height / 2)).toBe(input);
  }
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => row.querySelector("input")).toBeNull();
});

it("只看一个组后，能从该组的菜单显示全部", async () => {
  using stack = new DisposableStack();
  const group = { id: "alpha", name: "Alpha" };
  const shown = await renderSidebar(stack, {
    threads: [shell({ id: "inside", day: 1, group }), shell({ id: "outside", day: 2 })],
    width: 208,
  });
  await using _shown = shown.screen;
  await page.elementLocator(shown.heading(group.id)).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Only show this group" }).click();
  expect(shown.listed()).toEqual(["alpha", "active:inside"]);
  await page.elementLocator(shown.heading(group.id)).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Show all groups" }).click();
  expect(shown.listed()).toContain("active:outside");
});

it("在 208px 侧栏显示两个隐藏组和待处理数，可单独恢复或一次恢复", async () => {
  using stack = new DisposableStack();
  const alpha = { id: "alpha", name: "Alpha" };
  const beta = { id: "beta", name: "Beta" };
  const shown = await renderSidebar(stack, {
    threads: [
      shell({ id: "outside", day: 5 }),
      shell({ id: "in-alpha", day: 4, group: alpha }, "approval"),
      shell({ id: "in-beta", day: 3, group: beta }, "input"),
      shell({ id: "nested", day: 2, group: beta, researchOf: "in-beta" }, "approval"),
    ],
    width: 208,
  });
  await using _shown = shown.screen;
  const summary = () =>
    shown.screen.container.querySelector<HTMLElement>("[data-sidebar-group-filter]")!;
  for (const group of [alpha, beta]) {
    await page.elementLocator(shown.heading(group.id)).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Hide this group" }).click();
  }
  await vi.waitFor(() => expect(shown.listed()).toEqual(["active:outside"]));
  expect(summary().textContent).toContain("2 hidden groups");
  expect(summary().textContent).toContain("3 need attention");
  const summaryLabel = summary().querySelector<HTMLElement>("[aria-live=polite]")!;
  expect(summaryLabel.scrollWidth).toBeLessThanOrEqual(summaryLabel.clientWidth);
  const bounds = summary().getBoundingClientRect();
  expect(bounds.width).toBeLessThanOrEqual(208);
  for (const part of summary().children) {
    expect(part.getBoundingClientRect().right).toBeLessThanOrEqual(bounds.right);
  }
  await shown.screen.getByRole("button", { name: "Restore" }).click();
  await page.getByRole("menuitem", { name: "Restore “Alpha”" }).click();
  await vi.waitFor(() =>
    expect(shown.listed()).toEqual(["active:outside", "alpha", "active:in-alpha"]),
  );
  expect(summary().textContent).toContain("2 need attention");
  await shown.screen.getByRole("button", { name: "Restore" }).click();
  expect(summary()).toBeNull();
  expect(shown.listed()).toContain("active:in-beta");
});

it.each([false, true])("按组过滤各分区，文件夹视图 %s", async (folders) => {
  using stack = new DisposableStack();
  const alpha = { id: "alpha", name: "Alpha" };
  const beta = { id: "beta", name: "Beta" };
  const parked = [
    { id: "pin", extra: { pinnedAt: at(1) } },
    { id: "active", extra: {} },
    { id: "snooze", extra: { snoozedAt: at(1), snoozedUntil: "2099-01-01T00:00:00.000Z" } },
    { id: "done", extra: { settledOverride: "settled", settledAt: at(1) } },
  ];
  const shown = await renderSidebar(stack, {
    threads: [alpha, beta].flatMap((group) =>
      parked.map(({ id, extra }) => shell({ id: `${id}-${group.id}`, day: 1, group, extra })),
    ),
    route: "active-beta",
    settings: { boringSidebarEnabled: folders },
    expandedShelves: true,
    collapsedGroups: ["snoozed:alpha", "settled:alpha", "snoozed:beta", "settled:beta"],
  });
  await using _shown = shown.screen;
  const heading = shown.screen.container.querySelector<HTMLElement>(
    '[data-sidebar-row="group:pinned:alpha"]',
  )!;
  await page.elementLocator(heading).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Only show this group" }).click();
  for (const id of ["pin", "active", "snooze", "done"])
    expect(shown.row(`${id}-alpha`)).not.toBeNull();
  for (const id of ["pin", "snooze", "done"]) expect(shown.row(`${id}-beta`)).toBeNull();
  expect(shown.row("active-beta")).not.toBeNull();
});

it("隐藏中间的组再拖动，只写可见会话的排序键", async () => {
  using stack = new DisposableStack();
  const root = { id: "root", name: "Root" };
  const hidden = { id: "beta", name: "Beta", parents: [root] };
  const specs = ["alpha", "beta", "gamma"].map((id, index) => ({
    id,
    day: 1,
    group: id === "beta" ? hidden : root,
    extra: { activeOrderKey: ["g", "m", "t"][index], activeOrderAt: at(2) },
  }));
  const threads = specs.map((spec) => shell(spec));
  const write = allowDrag(stack, threads);
  const shown = await renderSidebar(stack, { threads });
  await using _shown = shown.screen;
  await page.elementLocator(shown.heading("beta")).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Hide this group" }).click();
  const surface = (id: string) => shown.row(id).querySelector<HTMLElement>("[data-sidebar-row]")!;
  await vi.waitFor(() => expect(shown.listed()).toEqual(["root", "active:alpha", "active:gamma"]));
  await userEvent.dragAndDrop(surface("gamma"), surface("alpha"), { steps: 8 });
  const writes = () =>
    write.mock.calls.flatMap(([call]) => (call.input?.orderKey ? [call.input] : []));
  await expect.poll(writes).toEqual([expect.objectContaining({ threadId: "gamma" })]);
  expect(writes()[0]!.orderKey! < "g").toBe(true);
  await shown.update(
    specs.map((spec) =>
      shell(
        spec.id !== "gamma"
          ? spec
          : { ...spec, extra: { activeOrderKey: writes()[0]!.orderKey, activeOrderAt: at(3) } },
      ),
    ),
  );
  await shown.screen.getByRole("button", { name: "Restore" }).click();
  await vi.waitFor(() =>
    expect(shown.listed()).toEqual(["root", "active:gamma", "active:alpha", "beta", "active:beta"]),
  );
});

it("组过滤拖动：隐藏子组与父组一起移动并保留相对顺序", async () => {
  using stack = new DisposableStack();
  const parent = { id: "parent", name: "Parent" };
  const child = { id: "child", name: "Child", parents: [parent] };
  const other = { id: "other", name: "Other" };
  const specs: Spec[] = [
    { id: "p1", day: 5, group: parent, extra: { activeOrderKey: "g", activeOrderAt: at(2) } },
    { id: "c1", day: 4, group: child, extra: { activeOrderKey: "h", activeOrderAt: at(2) } },
    { id: "o1", day: 3, group: other, extra: { activeOrderKey: "m", activeOrderAt: at(2) } },
  ];
  const threads = specs.map((spec) => shell(spec));
  const write = allowDrag(stack, threads);
  const shown = await renderSidebar(stack, { threads });
  await using _shown = shown.screen;
  await page.elementLocator(shown.heading("child")).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Hide this group" }).click();
  const otherRow = shown.row("o1").querySelector<HTMLElement>("[data-sidebar-row]")!;
  await userEvent.dragAndDrop(shown.heading("parent"), otherRow, { steps: 10 });
  const orders = () =>
    new Map(
      write.mock.calls.flatMap(([{ input }]) =>
        input?.orderKey ? [[input.threadId, input.orderKey] as const] : [],
      ),
    );
  await expect.poll(() => [...orders().keys()].sort()).toEqual(["c1", "p1"]);
  expect(orders().get("p1")! > "m").toBe(true);
  expect(orders().get("c1")! > orders().get("p1")!).toBe(true);
  await shown.update(
    specs.map((spec) =>
      shell(
        orders().has(spec.id)
          ? { ...spec, extra: { activeOrderKey: orders().get(spec.id)!, activeOrderAt: at(3) } }
          : spec,
      ),
    ),
  );
  expect(shown.listed()).toEqual(["other", "active:o1", "parent", "active:p1"]);
  await shown.screen.getByRole("button", { name: "Restore" }).click();
  expect(shown.listed()).toEqual([
    "other",
    "active:o1",
    "parent",
    "active:p1",
    "child",
    "active:c1",
  ]);
});

it("组过滤置顶：带上隐藏的组员，不带已搞定和稍后处理的", async () => {
  using stack = new DisposableStack();
  const parent = { id: "parent", name: "Parent" };
  const child = { id: "child", name: "Child", parents: [parent] };
  const threads = [
    shell({ id: "p1", day: 5, group: parent }),
    shell({ id: "c1", day: 4, group: child }),
    shell({
      id: "done",
      day: 3,
      group: parent,
      extra: { settledOverride: "settled", settledAt: at(3) },
    }),
    shell({
      id: "later",
      day: 2,
      group: parent,
      extra: { snoozedAt: at(2), snoozedUntil: "2099-01-01T00:00:00.000Z" },
    }),
  ];
  const write = allowDrag(stack, threads);
  const shown = await renderSidebar(stack, { threads });
  await using _shown = shown.screen;
  await page.elementLocator(shown.heading("child")).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Hide this group" }).click();
  await page.elementLocator(shown.heading("parent")).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Pin group" }).click();
  // 从最后一个开始置顶；子组排在直接会话前面，和不过滤时一致。
  await expect
    .poll(() => write.mock.calls.map(([{ input }]) => input?.threadId))
    .toEqual(["p1", "c1"]);
});

it("组过滤置顶：工作中分区的组头只管直属会话", async () => {
  using stack = new DisposableStack();
  const parent = { id: "parent", name: "Parent" };
  const child = { id: "child", name: "Child", parents: [parent] };
  const threads = [
    shell({ id: "w1", day: 6, group: parent }, "running"),
    shell({ id: "w2", day: 5, group: child }, "running"),
    shell({ id: "o1", day: 4, group: { id: "other", name: "Other" } }),
  ];
  const write = allowDrag(stack, threads);
  const shown = await renderSidebar(stack, {
    threads,
    off: ["fixedTree"],
    settings: { sidebarWorkingShelfEnabled: true },
  });
  await using screen = shown.screen;
  const shelf = screen.container.querySelector<HTMLElement>('[data-sidebar-row="shelf:working"]')!;
  if (shelf.getAttribute("aria-expanded") === "false") await act(() => shelf.click());
  await page
    .elementLocator(screen.container.querySelector('[data-sidebar-row="group:active:other"]')!)
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Hide this group" }).click();
  const actions = screen.container.querySelector<HTMLElement>(
    '[data-sidebar-action-for="group:working:parent"]',
  )!;
  await act(() => actions.click());
  await page.getByRole("menuitem", { name: "Pin group" }).click();
  await expect.poll(() => write.mock.calls.map(([{ input }]) => input?.threadId)).toEqual(["w1"]);
});

it("组过滤拖动：唯一的置顶成员在隐藏子组里时，父组仍能移动", async () => {
  using stack = new DisposableStack();
  const parent = { id: "parent", name: "Parent" };
  const child = { id: "child", name: "Child", parents: [parent] };
  const pinned = (pinOrderKey: string) => ({ pinnedAt: at(1), pinOrderKey });
  const threads = [
    shell({ id: "p1", day: 5, group: parent }),
    shell({ id: "c1", day: 4, group: child, extra: pinned("g") }),
    shell({ id: "o1", day: 3, group: { id: "other", name: "Other" }, extra: pinned("m") }),
  ];
  const write = allowDrag(stack, threads);
  const shown = await renderSidebar(stack, { threads });
  await using screen = shown.screen;
  const heading = (id: string) =>
    screen.container.querySelector<HTMLElement>(`[data-sidebar-row="group:pinned:${id}"]`)!;
  await page.elementLocator(heading("child")).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Hide this group" }).click();
  await userEvent.dragAndDrop(
    heading("parent"),
    shown.row("o1").querySelector<HTMLElement>("[data-sidebar-row]")!,
    { steps: 10 },
  );
  await expect.poll(() => write.mock.calls.map(([{ input }]) => input?.threadId)).toEqual(["c1"]);
  expect(write.mock.calls[0]![0].input!.orderKey! > "m").toBe(true);
  await vi.waitFor(() =>
    expect(shown.listed()).toEqual(["other", "pinned:o1", "parent", "pinned:p1"]),
  );
});

it("组过滤待处理数：同组的已搞定关联会话不计入，待审批成员仍计入", async () => {
  using stack = new DisposableStack();
  const work = { id: "work", name: "Work" };
  const threads = [
    shell({ id: "outside", day: 5 }),
    shell({ id: "main", day: 4, group: work }),
    shell({ id: "pending", day: 2, group: work, researchOf: "main" }, "approval"),
    shell(
      {
        id: "finished",
        day: 3,
        group: work,
        researchOf: "main",
        extra: { settledOverride: "settled", settledAt: at(4) },
      },
      "approval",
    ),
  ];
  const shown = await renderSidebar(stack, {
    threads,
    expandedShelves: true,
    collapsedGroups: ["settled:work"],
  });
  await using screen = shown.screen;
  expect(shown.row("finished").dataset.sidebarSection).toBe("settled");
  expect(shown.row("pending").dataset.sidebarSection).toBe("active");
  await page.elementLocator(shown.heading("work")).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Hide this group" }).click();
  await expect.poll(shown.listed).toEqual(["active:outside"]);
  await expect.element(screen.getByText("1 needs attention")).toBeVisible();
});

it("组内拖动固定在组首的会话，不改其他会话的顺序", async () => {
  using stack = new DisposableStack();
  const work = { id: "work", name: "Work" };
  const order = (activeOrderKey: string) => ({ activeOrderKey, activeOrderAt: at(15) });
  const threads = [
    shell({ id: "lead", day: 3, group: work, extra: { ...order("g"), groupLeadId: work.id } }),
    shell({ id: "first", day: 5, group: work, extra: order("m") }),
    shell({ id: "next", day: 4, group: work, extra: order("s") }),
  ];
  const write = allowDrag(stack, threads);
  const shown = await renderSidebar(stack, { threads });
  await using _shown = shown.screen;
  const surface = (id: string) => shown.row(id).querySelector<HTMLElement>("[data-sidebar-row]")!;
  await userEvent.dragAndDrop(surface("lead"), surface("first"), { steps: 8 });
  expect(write).not.toHaveBeenCalled();
  expect(shown.listed()).toEqual(["work", "active:lead", "active:first", "active:next"]);
});

it("lists old manual links only in their actual group or as ungrouped rows", async () => {
  using stack = new DisposableStack();
  const work = { id: "work", name: "Work" };
  const other = { id: "other", name: "Other" };
  const sub = { id: "sub", name: "Subgroup", parents: [work] };
  const remote = { ...project("remote-notes"), environmentId: EnvironmentId.make("remote") };
  const order = (activeOrderKey: string) => ({ activeOrderKey, activeOrderAt: at(15) });
  const shown = await renderSidebar(stack, {
    projects: [notes, device, remote],
    threads: [
      shell({ id: "sub-member", day: 10, group: sub, extra: order("g") }),
      shell({ id: "work-member", day: 9, group: work, extra: order("h") }),
      shell({ id: "work-member", day: 8, project: remote, group: work, extra: order("i") }),
      shell({ id: "cross-link", day: 7, group: other, researchOf: "main" }),
      shell({ id: "other-member", day: 6, group: other }),
      shell({ id: "loose-link", day: 5, researchOf: "main" }),
      shell({ id: "missing-parent", day: 4, researchOf: "missing" }),
      shell({ id: "main", day: 2, group: work, extra: { ...order("y"), groupLeadId: work.id } }),
      shell({
        id: "main",
        day: 1,
        project: remote,
        group: work,
        extra: { ...order("z"), groupLeadId: work.id },
      }),
    ],
  });
  await using screen = shown.screen;
  const rowIds = () =>
    Array.from(screen.container.querySelectorAll<HTMLElement>("[data-thread-item]")).map(
      (row) => row.dataset.threadItem,
    );
  expect([...rowIds()].sort()).toEqual([
    "local:cross-link",
    "local:loose-link",
    "local:main",
    "local:missing-parent",
    "local:other-member",
    "local:sub-member",
    "local:work-member",
    "remote:main",
    "remote:work-member",
  ]);
  const workRows = [
    "local:main",
    "remote:main",
    "local:sub-member",
    "local:work-member",
    "remote:work-member",
  ];
  expect(rowIds().filter((id) => workRows.includes(id!))).toEqual(workRows);
  const leads = [...screen.container.querySelectorAll("[data-group-lead]")].map((badge) => ({
    key: badge.closest<HTMLElement>("[data-thread-item]")?.dataset.threadItem,
    label: badge.textContent,
  }));
  expect(leads).toEqual([
    { key: "local:main", label: "Group lead" },
    { key: "remote:main", label: "Group lead" },
  ]);
  expect(
    screen.container.querySelector("[data-research-toggle], [data-research-summary]"),
  ).toBeNull();
  const list = shown.row("main").closest("ul")!;
  // 淡出的会话副本没有 data-thread-item，但动画结束前仍会出现在截图中。
  const waitForListMotion = () =>
    expect
      .poll(() => ({
        exiting: list.querySelectorAll(':scope > [inert][aria-hidden="true"]').length,
        moving: Array.from(list.children).some((row) =>
          row.getAnimations().some(({ playState, pending }) => pending || playState === "running"),
        ),
      }))
      .toEqual({ exiting: 0, moving: false });

  await waitForListMotion();
  await page.elementLocator(shown.heading("work")).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Only show this group" }).click();
  await expect.poll(rowIds).toEqual(workRows);
  await waitForListMotion();
  expect(rowIds()).toEqual(workRows);
  expect(
    Array.from(list.querySelectorAll("[data-sidebar-row^='group:']")).map((row) =>
      row.getAttribute("data-sidebar-row"),
    ),
  ).toEqual(["group:active:work", "group:active:sub"]);
  expect(list.textContent).not.toMatch(/Other|cross-link|loose-link|missing-parent|other-member/);
  const heading = shown.heading("work").getBoundingClientRect();
  const lead = shown.row("main").getBoundingClientRect();
  const member = shown.row("work-member").getBoundingClientRect();
  expect(heading.height).toBeGreaterThan(0);
  expect(lead.height).toBeGreaterThan(0);
  expect(member.height).toBeGreaterThan(0);
  expect(heading.bottom).toBeLessThanOrEqual(lead.top);
  expect(lead.bottom).toBeLessThanOrEqual(member.top);
});

it.each([
  { label: "未手排 a1 下移", action: "down", pinned: false, hasLead: true },
  { label: "未手排 a2 上移", action: "up", pinned: false, hasLead: true },
  { label: "无组主对照", action: "down", pinned: false, hasLead: false },
  { label: "有手排 B 移到 A 前", action: "group", pinned: false, hasLead: true },
  { label: "置顶组不计未置顶组主", action: "up", pinned: true, hasLead: true },
  { label: "置顶 B 移到 A 前", action: "group", pinned: true, hasLead: true },
])("组主与真实排序键：$label", async ({ action, pinned, hasLead }) => {
  using stack = new DisposableStack();
  const groups = ["z", "a", "b"].map((id) => ({ id, name: id.toUpperCase() }));
  const [z, a, b] = groups as [ThreadGroup, ThreadGroup, ThreadGroup];
  const order = (key: string) =>
    pinned ? { pinnedAt: at(1), pinOrderKey: key } : { activeOrderKey: key, activeOrderAt: at(15) };
  const keyed = action === "group" || pinned;
  const threads = [
    shell({ id: "z1", day: 12, group: z, extra: keyed ? order("c") : {} }),
    shell({ id: "a1", day: 3, group: a, extra: keyed ? order("g") : {} }),
    shell({ id: "a2", day: 8, group: a, extra: keyed ? order("j") : {} }),
    ...(hasLead
      ? [
          shell({
            id: "aL",
            day: 6,
            group: a,
            extra: { activeOrderKey: "y", activeOrderAt: at(15), groupLeadId: a.id },
          }),
        ]
      : []),
    shell({ id: "b1", day: 1, group: b, extra: keyed ? order("p") : {} }),
  ];
  const write = allowDrag(stack, threads);
  const shown = await renderSidebar(stack, { threads });
  await using screen = shown.screen;
  const section = pinned ? "pinned" : "active";
  const row = (id: string) => `${section}:${id}`;
  const heading = (id: string) =>
    screen.container.querySelector<HTMLElement>(`[data-sidebar-row="group:${section}:${id}"]`)!;
  const surface = (id: string) => shown.row(id).querySelector<HTMLElement>("[data-sidebar-row]")!;
  const lead = hasLead ? [row("aL")] : [];
  expect(shown.listed()).toEqual([
    "z",
    row("z1"),
    "a",
    ...lead,
    row("a1"),
    row("a2"),
    "b",
    row("b1"),
  ]);
  const [from, to] =
    action === "group"
      ? [heading("b"), heading("a")]
      : [surface(action === "up" ? "a2" : "a1"), surface(action === "up" ? "a1" : "a2")];
  await userEvent.dragAndDrop(from, to, { steps: 8 });
  const writes = () => write.mock.calls.flatMap(([{ input }]) => (input?.orderKey ? [input] : []));
  const expectedWrites = action === "group" ? ["b1"] : action === "up" ? ["a2"] : ["a1", "a2"];
  await expect
    .poll(() =>
      writes()
        .map(({ threadId }) => threadId)
        .sort(),
    )
    .toEqual(expectedWrites);
  const keys = new Map(writes().map(({ threadId, orderKey }) => [threadId, orderKey!]));
  await shown.update(
    threads.map((thread) => {
      const key = keys.get(thread.id);
      return key === undefined ? thread : { ...thread, ...order(key) };
    }),
  );
  expect(shown.listed()).toEqual(
    action === "group"
      ? ["z", row("z1"), "b", row("b1"), "a", ...lead, row("a1"), row("a2")]
      : ["z", row("z1"), "a", ...lead, row("a2"), row("a1"), "b", row("b1")],
  );
  await shown.update(threads);
  expect(shown.listed()).toEqual([
    "z",
    row("z1"),
    "a",
    ...lead,
    row("a1"),
    row("a2"),
    "b",
    row("b1"),
  ]);
});
