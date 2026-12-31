// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import appCss from "../index.css?inline";
import { THREAD_LIST_SETTLED_INITIAL_COUNT } from "@t3tools/client-runtime/state/thread-list";
import { researchTagFor } from "@t3tools/client-runtime/state/research-threads";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Cause from "effect/Cause";
import { describe, expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import { memoryLocalStorage } from "../../test/memoryLocalStorage.cn";
import { act, render } from "../../test/render";
import { makeThreadFixture } from "../test-fixtures";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { readLocalApi } from "../localApi";
import {
  readEnvironmentServerConfigLoaded,
  readEnvironmentThreadGroupNesting,
  readThreadShells,
  useProjects,
  useQuietThreadShells,
  useServerConfigEnvironmentIds,
} from "../state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironmentIdentities,
  usePrimaryEnvironmentId,
} from "../state/environments";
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
import { toastManager } from "./ui/toast";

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
  const own = (spec.extra as { tags?: string[] } | undefined)?.tags ?? [];
  const research = spec.researchOf ? [researchTagFor(ThreadId.make(spec.researchOf))] : [];
  const tags = [...own, ...research];
  return tags.length === 0 ? thread : { ...thread, source: { ...thread.source, tags } };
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

it.each(["after", "inside"] as const)("子组可以拖到另一个子组的 %s 区域", async (placement) => {
  using stack = new DisposableStack();
  const parent = { id: "parent", name: "Parent" };
  const left = { id: "left", name: "Left", parents: [parent] };
  const right = { id: "right", name: "Right", parents: [parent] };
  const threads = [
    shell({
      id: "root",
      day: 5,
      group: parent,
      extra: { activeOrderKey: "g", activeOrderAt: at(6) },
    }),
    shell({ id: "a", day: 4, group: left, extra: { activeOrderKey: "h", activeOrderAt: at(6) } }),
    shell({ id: "b", day: 3, group: right, extra: { activeOrderKey: "m", activeOrderAt: at(6) } }),
  ];
  const write = allowDrag(stack, threads);
  vi.mocked(readEnvironmentThreadGroupNesting).mockReturnValue(true);
  stack.defer(() => vi.mocked(readEnvironmentThreadGroupNesting).mockReset());
  const shown = await renderSidebar(stack, { threads });
  await using _shown = shown.screen;
  const target = shown.heading("right");
  await userEvent.dragAndDrop(shown.heading("left"), target, {
    steps: 8,
    targetPosition: {
      x: 60,
      y: placement === "after" ? target.offsetHeight - 2 : target.offsetHeight / 2,
    },
  });
  await vi.waitFor(() =>
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining(
          placement === "after"
            ? { threadId: "a", orderKey: expect.any(String) }
            : {
                threadId: "a",
                group: expect.objectContaining({
                  id: "left",
                  parents: [parent, { id: right.id, name: right.name }],
                }),
              },
        ),
      }),
    ),
  );
});

it.each(["parent", "order"] as const)(
  "拖回顶层时 %s 写入失败会报告，父级优先保存",
  async (failure) => {
    using stack = new DisposableStack();
    const root = { id: "root", name: "Root" };
    const sub = { id: "sub", name: "Subgroup", parents: [root] };
    const target = { id: "target", name: "Target" };
    const order = (activeOrderKey: string) => ({ activeOrderKey, activeOrderAt: at(6) });
    const threads = [
      shell({ id: "root", day: 5, group: root, extra: order("b") }),
      shell({ id: "moved", day: 4, group: sub, extra: order("d") }),
      shell({ id: "behind", day: 3, group: sub, extra: order("f") }),
      shell({ id: "target", day: 2, group: target, extra: order("h") }),
    ];
    const write = allowDrag(stack, threads);
    vi.mocked(readEnvironmentThreadGroupNesting).mockReturnValue(true);
    stack.defer(() => vi.mocked(readEnvironmentThreadGroupNesting).mockReset());
    write.mockImplementation(async ({ input }) =>
      (failure === "parent" ? !input?.orderKey && input?.threadId === "behind" : !!input?.orderKey)
        ? (AsyncResult.failure(Cause.fail(new Error("Test write failed"))) as never)
        : AsyncResult.success(undefined),
    );
    const toast = vi.spyOn(toastManager, "add").mockReturnValue("group-drag-failure");
    stack.defer(() => toast.mockRestore());
    const shown = await renderSidebar(stack, { threads });
    await using _shown = shown.screen;
    const to = shown.heading("target");
    await userEvent.dragAndDrop(shown.heading("sub"), to, {
      steps: 8,
      targetPosition: { x: 60, y: to.offsetHeight - 2 },
    });
    await vi.waitFor(() => expect(toast).toHaveBeenCalled());
    expect(
      write.mock.calls.map(([call]) => [call.input?.threadId, !!call.input?.orderKey]),
    ).toEqual(
      failure === "parent"
        ? [
            ["moved", false],
            ["behind", false],
          ]
        : [
            ["moved", false],
            ["behind", false],
            ["moved", true],
          ],
    );
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining(
        failure === "parent"
          ? {
              title: "Some threads could not be updated",
              actionProps: expect.objectContaining({ children: "Retry" }),
            }
          : { title: "Failed to reorder active threads", description: "Test write failed" },
      ),
    );
  },
);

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
  const leads = [...screen.container.querySelectorAll("[data-group-lead]")].map((surface) => ({
    key: surface.closest<HTMLElement>("[data-thread-item]")?.dataset.threadItem,
    description: surface.getAttribute("aria-description"),
  }));
  expect(leads).toEqual([
    { key: "local:main", description: "Group lead" },
    { key: "remote:main", description: "Group lead" },
  ]);
  // 角色只留给读屏，行里不再画字样。
  expect(screen.container.textContent).not.toContain("Group lead");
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
  await userEvent.dragAndDrop(from, to, {
    steps: 8,
    ...(action === "group" ? { targetPosition: { x: 60, y: 2 } } : {}),
  });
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

const ZH_LONG = "这是一条很长的中文子会话标题，窄侧栏里一定放不下，需要用省略号截断并让出行尾按钮";
const EN_LONG =
  "An English child thread title that keeps going well past what a narrow sidebar can show";
const care = { id: "care", name: "Care" };
const side = { id: "side", name: "Side" };
const DENSITY_SPECS: Spec[] = [
  {
    id: "lead",
    day: 11,
    group: care,
    title: "价值调研与选型进展汇总",
    extra: { groupLeadId: "care" },
  },
  { id: "zh", day: 12, group: care, title: ZH_LONG, researchOf: "lead" },
  { id: "en", day: 13, group: care, title: EN_LONG, researchOf: "lead" },
  { id: "plain", day: 14, group: care, title: `普通组员 ${ZH_LONG}` },
  { id: "host", day: 5, group: side, title: "普通主会话" },
  { id: "kid", day: 6, group: side, title: "挂在普通会话下", researchOf: "host" },
];

const surfaceOf = (row: HTMLElement) => row.querySelector<HTMLElement>("[data-sidebar-row]")!;
const mountLine = (row: HTMLElement) =>
  row.querySelector<HTMLElement>("[data-sidebar-mount-line]")?.dataset.sidebarMountLine ?? null;
const painted = (element: Element, root: Element) => {
  for (let node: Element | null = element; node && node !== root; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.opacity === "0" || style.visibility === "hidden" || style.display === "none") {
      return false;
    }
  }
  return true;
};
const actionButtons = (row: HTMLElement) =>
  [
    ...surfaceOf(row).querySelectorAll<HTMLButtonElement>("button:not([data-company-shield])"),
  ].filter((button) => painted(button, row));
const hitAt = (x: number, y: number) =>
  document.elementFromPoint(x, y)?.closest("[data-thread-item]") ?? null;

describe("固定目录：分组组头统计", () => {
  const inFlow = (heading: HTMLElement) =>
    [...heading.children].filter((part) => getComputedStyle(part).position !== "absolute");

  it("展开隐藏统计，折叠用状态或会话数，读屏仍可读取六个 PR", async () => {
    using stack = new DisposableStack();
    const group = { id: "t3-prs", name: "T3,X,Github" };
    const threads = (status: Status = "idle") =>
      Array.from({ length: 4 }, (_, index) =>
        shell(
          {
            id: "group-member-" + index,
            title: "Session " + (index + 1),
            group,
            day: index + 1,
            extra: {
              ...(index === 0 && status === "done" ? { runtime: null } : {}),
              pullRequests: Array.from({ length: index < 2 ? 2 : 1 }, (_, offset) => {
                const number = index * 2 + offset + 1;
                return {
                  host: "github.com",
                  repository: "example/demo",
                  number,
                  url: `https://github.com/example/demo/pull/${number}`,
                  source: "manual",
                  linkedAt: at(1),
                  snapshot: null,
                  stack: null,
                };
              }),
            },
          },
          index === 0 ? status : "idle",
        ),
      );
    const shown = await renderSidebar(stack, { threads: threads() });
    await using _screen = shown.screen;
    const heading = shown.heading(group.id);
    const prLabel = /Pull requests:\s*6/;
    await expect.element(heading).toHaveAttribute("aria-expanded", "true");
    await expect.element(heading).toHaveAccessibleName(prLabel);
    expect(inFlow(heading)).toHaveLength(2);
    expect(heading.querySelectorAll("svg")).toHaveLength(1);
    expect(shown.listed().filter((row) => row.startsWith("active:"))).toHaveLength(4);

    await userEvent.click(heading);
    await commands.resetPointer();
    await expect.element(heading).toHaveAttribute("aria-expanded", "false");
    await expect.element(heading).toHaveAccessibleName(prLabel);
    expect(inFlow(heading).at(-1)?.textContent).toBe("4");
    expect(heading.querySelectorAll("svg")).toHaveLength(1);
    for (const [status, label] of [
      ["input", "Input"],
      ["approval", "Approval"],
      ["running", "Working"],
      ["done", "Done"],
    ] as const) {
      await shown.update(threads(status));
      const indicator = inFlow(heading).at(-1);
      expect(indicator?.textContent).toBe(label);
      expect(indicator?.querySelector("svg")).not.toBeNull();
      await expect.element(heading).toHaveAccessibleName(new RegExp(`${label}$`));
      expect(heading.querySelectorAll("svg")).toHaveLength(2);
    }
  });

  it("折叠的部分加载分组保留会话数的加号", async () => {
    using stack = new DisposableStack();
    const group = { id: "partial", name: "Partially loaded" };
    const threads = Array.from({ length: THREAD_LIST_SETTLED_INITIAL_COUNT + 1 }, (_, index) =>
      shell({
        id: `settled-${index}`,
        day: 1,
        group,
        extra: { settledOverride: "settled", settledAt: at(2) },
      }),
    );
    const shown = await renderSidebar(stack, { threads, expandedShelves: true });
    await using screen = shown.screen;
    const heading = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="group:settled:partial"]',
    )!;
    await expect.element(heading).toHaveAttribute("aria-expanded", "false");
    expect(inFlow(heading).at(-1)?.textContent).toBe(`${THREAD_LIST_SETTLED_INITIAL_COUNT}+`);
    await expect
      .element(heading)
      .toHaveAccessibleName(`Partially loaded ${THREAD_LIST_SETTLED_INITIAL_COUNT}+`);
  });

  it("窄栏里嵌套分组的长标题和操作各自可点，菜单也可用键盘打开", async () => {
    using stack = new DisposableStack();
    const parent = { id: "parent", name: "Parent" };
    const group = {
      id: "nested",
      name: "A long nested group title that runs past the available sidebar width",
      parents: [parent],
    };
    const shown = await renderSidebar(stack, {
      width: 200,
      threads: [
        shell({ id: "parent", day: 1, group: parent }),
        shell({ id: "nested", day: 2, group }),
      ],
    });
    await using _screen = shown.screen;
    const heading = shown.heading(group.id);
    const title = heading.querySelector<HTMLElement>("span[dir]")!;
    const row = heading.closest("li")!;
    const actions = row.querySelector<HTMLButtonElement>("[data-sidebar-action-for]")!;

    await expect.element(heading).toHaveAttribute("aria-expanded", "true");
    await expect.element(heading).toHaveAccessibleName(`${group.name} 1`);
    expect(inFlow(heading)).toHaveLength(2);
    expect(getComputedStyle(title).textOverflow).toBe("ellipsis");
    expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);
    expect(rect(heading).left).toBeGreaterThan(rect(shown.heading(parent.id)).left);
    await userEvent.hover(title);
    await expect.poll(() => painted(actions, row)).toBe(true);
    expect(rect(title).right).toBeLessThanOrEqual(rect(actions).left);
    await userEvent.click(actions);
    await expect.element(page.getByRole("menuitem", { name: "Hide this group" })).toBeVisible();
    await expect.element(heading).toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();

    await userEvent.click(title);
    await expect.element(heading).toHaveAttribute("aria-expanded", "false");
    await commands.resetPointer();
    await userEvent.tab();
    expect(document.activeElement).toBe(actions);
    await expect.poll(() => painted(actions, row)).toBe(true);
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("menuitem", { name: "Hide this group" })).toBeVisible();
    await expect.element(heading).toHaveAttribute("aria-expanded", "false");
  });
});

describe("固定目录：紧凑行和手动挂载线", () => {
  it.each([
    ["light", 288],
    ["light", 208],
    ["dark", 288],
    ["dark", 208],
  ] as const)("%s %ipx：三档行高字号、子会话多缩 9px、直角线只连子会话", async (theme, width) => {
    using stack = new DisposableStack();
    document.documentElement.classList.toggle("dark", theme === "dark");
    stack.defer(() => document.documentElement.classList.remove("dark"));
    const shown = await renderSidebar(stack, {
      threads: DENSITY_SPECS.map((spec) => shell(spec, spec.id === "en" ? "running" : "idle")),
      width,
    });
    await using _shown = shown.screen;
    await vi.waitFor(() => expect(rect(shown.row("zh")).height).toBeGreaterThan(20));
    expect(shown.listed()).toEqual([
      "care",
      "active:lead",
      "active:zh",
      "active:en",
      "active:plain",
      "side",
      "active:host",
      "active:kid",
    ]);

    expect(rect(shown.heading("care")).height).toBeCloseTo(28, 1);
    const headingStyle = getComputedStyle(shown.heading("care"));
    expect([headingStyle.fontSize, headingStyle.fontWeight]).toEqual(["14px", "500"]);
    // 组之间只有留白，没有分割线。
    const nextHeading = shown.heading("side");
    expect(rect(nextHeading).top - rect(surfaceOf(shown.row("plain"))).bottom).toBeCloseTo(7, 1);
    expect(getComputedStyle(nextHeading.closest("li")!).borderTopWidth).toBe("0px");

    const title = (id: string) =>
      titleOf(shown.row(id), DENSITY_SPECS.find((spec) => spec.id === id)!.title!);
    const metrics = (id: string) => {
      const style = getComputedStyle(title(id));
      return [rect(surfaceOf(shown.row(id))).height, style.fontSize, style.fontWeight];
    };
    expect(metrics("lead")).toEqual([30, "16px", "400"]);
    for (const id of ["zh", "en", "kid"]) expect(metrics(id), id).toEqual([22, "13px", "400"]);
    for (const id of ["plain", "host"]) {
      expect(metrics(id).slice(0, 2), id).toEqual([26, "14px"]);
    }
    for (const id of ["zh", "en"]) {
      expect(rect(title(id)).left - rect(title("lead")).left, id).toBeCloseTo(9, 1);
    }
    expect(rect(title("kid")).left - rect(title("host")).left).toBeCloseTo(9, 1);
    expect(rect(title("plain")).left).toBeCloseTo(rect(title("lead")).left, 1);
    for (const id of ["zh", "en", "plain"]) {
      expect(title(id).scrollWidth, id).toBeGreaterThan(title(id).clientWidth);
      expect(rect(title(id)).width, id).toBeGreaterThan(60);
    }

    expect(
      Object.fromEntries(DENSITY_SPECS.map(({ id }) => [id, mountLine(shown.row(id))])),
    ).toEqual({ lead: "start", zh: "through", en: "end", plain: null, host: "start", kid: "end" });
    const x = rect(title("lead")).left;
    for (const id of ["lead", "zh", "en", "host", "kid"]) {
      const line = shown.row(id).querySelector("[data-sidebar-mount-line]")!;
      expect(rect(line).left, id).toBeCloseTo(x, 1);
      expect(getComputedStyle(line).borderInlineStartWidth, id).toBe("1px");
      expect(getComputedStyle(line).borderInlineStartColor, id).not.toBe("rgba(0, 0, 0, 0)");
    }
    for (const id of ["zh", "en", "kid"]) {
      const elbow = shown.row(id).querySelector("[data-sidebar-mount-elbow]")!;
      const box = rect(surfaceOf(shown.row(id)));
      expect(getComputedStyle(elbow).borderTopWidth, id).toBe("1px");
      expect(Math.abs(rect(elbow).top + 0.5 - (box.top + box.height / 2)), id).toBeLessThanOrEqual(
        0.5,
      );
      expect(rect(elbow).right, id).toBeLessThan(rect(title(id)).left);
    }
    // 上一段竖线接到下一行的上沿，中间没有缝。
    const bottomOf = (id: string) =>
      rect(shown.row(id).querySelector("[data-sidebar-mount-line]")!).bottom;
    expect(bottomOf("lead")).toBeCloseTo(rect(shown.row("zh")).top, 1);
    expect(bottomOf("zh")).toBeCloseTo(rect(shown.row("en")).top, 1);

    // 默认布局：行尾是淡化的推进日期，没有第二行。
    const date = shown
      .row("plain")
      .querySelector<HTMLElement>("[data-sidebar-thread-active-date]")!;
    expect(date.textContent).toBe("12-14");
    expect(
      Math.abs(rect(date).top + rect(date).height / 2 - rect(title("plain")).top - 10),
    ).toBeLessThan(2);
    expect(shown.row("en").querySelector(".text-info-foreground svg")).not.toBeNull();

    // 行从上到下不重叠。
    const boxes = DENSITY_SPECS.map(({ id }) => rect(surfaceOf(shown.row(id))));
    for (let index = 1; index < boxes.length; index += 1) {
      expect(boxes[index]!.top).toBeGreaterThanOrEqual(boxes[index - 1]!.bottom);
    }

    expect(surfaceOf(shown.row("zh")).getAttribute("aria-description")).toBe(
      "Child thread of “价值调研与选型进展汇总”",
    );
    expect(surfaceOf(shown.row("zh")).getAttribute("aria-label")).toContain(ZH_LONG);
    expect(surfaceOf(shown.row("plain")).getAttribute("aria-description")).toBeNull();
  });

  it.each([208, 288])(
    "%ipx：连续两个 22px 子会话的边缘点击、悬停按钮和相邻行互不干扰",
    async (width) => {
      using stack = new DisposableStack();
      const threads = DENSITY_SPECS.map((spec) => shell(spec));
      const write = allowDrag(stack, threads);
      const menu = vi.spyOn(readLocalApi()!.contextMenu, "show").mockResolvedValue(null);
      stack.defer(() => menu.mockRestore());
      const shown = await renderSidebar(stack, { threads, width });
      await using screen = shown.screen;
      await vi.waitFor(() => expect(rect(shown.row("zh")).height).toBeGreaterThan(20));
      const opened = () => screen.router!.state.location.pathname.split("/").at(-1);
      const home = async () => {
        await act(() => screen.router!.navigate({ to: "/" }));
      };
      const layout = () =>
        DENSITY_SPECS.map(({ id }) => {
          const box = rect(surfaceOf(shown.row(id)));
          return [box.top, box.height];
        });

      for (const id of ["lead", "zh", "en", "plain"]) {
        const surface = surfaceOf(shown.row(id));
        const { height, width: rowWidth, left, top } = rect(surface);
        for (const y of [1, height / 2, height - 1]) {
          await home();
          expect(hitAt(left + 80, top + y), `${id} hit ${y}`).toBe(shown.row(id));
          await userEvent.click(surface, { position: { x: Math.min(80, rowWidth / 2), y } });
          await expect.poll(opened, { message: `${id} click ${y}` }).toBe(id);
        }
      }
      await home();
      await userEvent.hover(shown.heading("side"));

      for (const id of ["zh", "en", "lead", "plain"]) {
        const row = shown.row(id);
        const surface = surfaceOf(row);
        const text = titleOf(row, DENSITY_SPECS.find((spec) => spec.id === id)!.title!);
        const before = {
          layout: layout(),
          title: [rect(text).left, rect(text).width, text.scrollWidth, text.clientWidth],
        };
        await expect.poll(() => actionButtons(row).length, { message: `${id} rest` }).toBe(0);
        await userEvent.hover(surface, { position: { x: 60, y: rect(surface).height / 2 } });
        await expect.poll(() => actionButtons(row).length, { message: id }).toBe(2);
        expect(layout(), `${id} heights`).toEqual(before.layout);
        for (let node: HTMLElement | null = text; node && node !== row; node = node.parentElement) {
          expect(getComputedStyle(node).maskImage, `${id} mask`).toBe("none");
        }
        expect([rect(text).left, rect(text).width, text.scrollWidth, text.clientWidth]).toEqual(
          before.title,
        );
        const box = rect(surface);
        for (const button of actionButtons(row)) {
          const own = rect(button);
          const name = `${id} ${button.getAttribute("aria-label")}`;
          expect(own.top, name).toBeGreaterThanOrEqual(box.top);
          expect(own.bottom, name).toBeLessThanOrEqual(box.bottom);
          expect(own.right, name).toBeLessThanOrEqual(box.right);
          // 按钮只盖时间区，不压标题。
          expect(own.left, name).toBeGreaterThanOrEqual(rect(text).right - 0.5);
          expect(own.width, name).toBeGreaterThanOrEqual(20);
          expect(own.height, name).toBeGreaterThanOrEqual(22);
          for (const y of [own.top + 1, own.top + own.height / 2, own.bottom - 1]) {
            const hit = document.elementFromPoint(own.left + own.width / 2, y);
            expect(button.contains(hit), `${name} ${y}`).toBe(true);
          }
        }
        const [first, second] = actionButtons(row).map(rect);
        expect(first!.right).toBeLessThanOrEqual(second!.left + 0.5);
        // 悬停着这一行时，上下相邻行的边缘仍归它们自己，按钮也不出现。
        for (const other of DENSITY_SPECS.map((spec) => shown.row(spec.id))) {
          if (other === row) continue;
          // 按钮淡出有过渡，等它停下来再看。
          const message = `${id} hovered, ${other.dataset.threadItem}`;
          await expect.poll(() => actionButtons(other).length, { message }).toBe(0);
          const near = rect(surfaceOf(other));
          expect(hitAt(near.right - 20, near.top + 1)).toBe(other);
          expect(hitAt(near.right - 20, near.bottom - 1)).toBe(other);
        }
        await userEvent.hover(shown.heading("side"));
        await expect.poll(() => actionButtons(row).length, { message: `${id} leave` }).toBe(0);
        expect(layout()).toEqual(before.layout);
      }

      // 28px 组头：上下沿都能折叠展开，组菜单按钮不越出组头。
      const heading = shown.heading("care");
      for (const y of [1, 27]) {
        await userEvent.click(heading, { position: { x: 40, y } });
        await expect.poll(() => heading.getAttribute("aria-expanded")).toBe("false");
        await userEvent.click(heading, { position: { x: 40, y } });
        await expect.poll(() => heading.getAttribute("aria-expanded")).toBe("true");
      }
      const actions = screen.container.querySelector<HTMLElement>(
        '[data-sidebar-action-for="group:active:care"]',
      )!;
      await userEvent.hover(heading);
      await expect.poll(() => painted(actions, heading.closest("li")!)).toBe(true);
      expect(rect(actions).top).toBeGreaterThanOrEqual(rect(heading).top);
      expect(rect(actions).bottom).toBeLessThanOrEqual(rect(heading).bottom);
      await userEvent.click(actions);
      await expect.element(page.getByRole("menuitem", { name: "Hide this group" })).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.poll(() => document.querySelector("[role=menu]")).toBeNull();

      const zh = shown.row("zh");
      const pointAt = { x: 60, y: 11 };
      await home();
      await userEvent.hover(surfaceOf(zh), { position: pointAt });
      const snooze = zh.querySelector<HTMLElement>('button[aria-label="Snooze thread"]')!;
      await userEvent.click(snooze);
      await expect.element(page.getByRole("menu")).toBeVisible();
      expect(opened()).toBe("");
      await userEvent.keyboard("{Escape}");
      await expect.poll(() => document.querySelector("[role=menu]")).toBeNull();

      await userEvent.click(surfaceOf(zh), {
        button: "right",
        position: { x: 60, y: rect(surfaceOf(zh)).height - 1 },
      });
      await expect.poll(() => menu.mock.calls.length).toBe(1);
      expect(JSON.stringify(menu.mock.calls[0]![0])).toContain("Remove from main thread");
      expect(opened()).toBe("");

      await act(() => surfaceOf(shown.row("en")).focus());
      await userEvent.keyboard("{Enter}");
      await expect.poll(opened).toBe("en");
      await userEvent.keyboard("{F2}");
      const en = shown.row("en");
      await expect.poll(() => en.querySelector("input")).not.toBeNull();
      const input = rect(en.querySelector("input")!);
      const enBox = rect(surfaceOf(en));
      expect(enBox.height).toBe(22);
      expect(input.top).toBeGreaterThanOrEqual(enBox.top);
      expect(input.bottom).toBeLessThanOrEqual(enBox.bottom);
      await userEvent.keyboard("{Escape}");
      await expect.poll(() => en.querySelector("input")).toBeNull();

      await home();
      await userEvent.hover(surfaceOf(zh), { position: pointAt });
      const settle = zh.querySelector<HTMLElement>('button[aria-label="Settle thread"]')!;
      await userEvent.click(settle);
      await expect.poll(() => write.mock.calls.length).toBeGreaterThan(0);
      expect(write.mock.calls.map(([call]) => call.input?.threadId)).toEqual(["zh"]);
      expect(opened()).toBe("");
    },
  );

  it("收拢同组挂载，跨组、主会话看不见时不连线", async () => {
    using stack = new DisposableStack();
    const other = { id: "other", name: "Other" };
    const specs: Spec[] = [
      { id: "main", day: 21, group: care },
      { id: "between", day: 22, group: care },
      { id: "split", day: 23, group: care, researchOf: "main" },
      { id: "away", day: 14, group: other, researchOf: "main" },
      { id: "orphan", day: 15, group: other, researchOf: "missing" },
      { id: "folded", day: 6, group: side },
      { id: "inside", day: 7, group: side, researchOf: "folded" },
    ];
    const shown = await renderSidebar(stack, {
      threads: specs.map((spec) => shell(spec)),
      collapsedGroups: ["side"],
      route: "inside",
    });
    await using screen = shown.screen;
    await vi.waitFor(() => expect(rect(shown.row("split")).height).toBeGreaterThan(20));
    expect(shown.listed()).toEqual([
      "care",
      "active:main",
      "active:split",
      "active:between",
      "other",
      "active:away",
      "active:orphan",
      "side",
      "active:inside",
    ]);
    expect(mountLine(shown.row("main"))).toBe("start");
    expect(mountLine(shown.row("split"))).toBe("end");
    expect(screen.container.querySelectorAll("[data-sidebar-mount-line]")).toHaveLength(2);
    const left = (id: string) => rect(titleOf(shown.row(id), `Thread ${id}`)).left;
    expect(left("split") - left("between")).toBeCloseTo(9, 1);
    for (const id of ["away", "orphan", "inside"]) {
      expect(left(id), id).toBeCloseTo(left("between"), 1);
    }
    for (const id of ["split", "away", "inside"]) {
      expect(rect(surfaceOf(shown.row(id))).height, id).toBe(22);
    }
    // 关联失效就按普通组员显示。
    expect(rect(surfaceOf(shown.row("orphan"))).height).toBe(26);
  });

  it("拖动不改挂载关系，写回的键重新加载后顺序一致；解挂和改挂后行按新关系排列", async () => {
    const inner: ThreadGroup = { id: "inner", name: "Inner", parents: [care] };
    let specs: Spec[] = [
      // 子会话最早，占着整组的位置。
      { id: "first", day: 1, group: care, researchOf: "main" },
      { id: "plain", day: 2, group: care },
      { id: "main", day: 3, group: care },
      { id: "tail", day: 4, group: care },
      { id: "second", day: 5, group: care, researchOf: "main" },
      { id: "nested", day: 6, group: inner },
      { id: "nested-child", day: 7, group: inner, researchOf: "nested" },
    ];
    /** 每次都从头渲染，只靠会话数据里的键和标签排列。 */
    const open = async (stack: DisposableStack) => {
      const threads = specs.map((spec) => shell(spec));
      const write = allowDrag(stack, threads);
      const shown = await renderSidebar(stack, { threads });
      const order = () =>
        shown.listed().flatMap((key) => (key.startsWith("active:") ? [key.slice(7)] : []));
      return { shown, write, order };
    };
    const reload = async () => {
      using stack = new DisposableStack();
      const { shown, order } = await open(stack);
      await using _shown = shown.screen;
      return { order: order(), second: mountLine(shown.row("second")) };
    };
    const drag = async (from: string, to: string) => {
      using stack = new DisposableStack();
      const { shown, write, order } = await open(stack);
      await using _shown = shown.screen;
      const surface = (id: string) =>
        shown.row(id).querySelector<HTMLElement>("[data-sidebar-row]")!;
      await userEvent.dragAndDrop(surface(from), surface(to), { steps: 8 });
      const held = order();
      const saved = new Map(
        write.mock.calls.flatMap(([{ input }]) =>
          input?.orderKey ? [[input.threadId, input.orderKey] as const] : [],
        ),
      );
      specs = specs.map((spec) =>
        saved.has(spec.id)
          ? {
              ...spec,
              extra: { activeOrderKey: saved.get(spec.id), activeOrderAt: at(20) },
            }
          : spec,
      );
      return { held, writes: write.mock.calls.length };
    };
    const nested = ["nested", "nested-child"];
    const start = [...nested, "plain", "main", "first", "second", "tail"];
    expect((await reload()).order).toEqual(start);
    expect(await drag("first", "tail")).toEqual({ held: start, writes: 0 });
    for (const [from, to, expected] of [
      ["first", "second", [...nested, "plain", "main", "second", "first", "tail"]],
      ["main", "plain", [...nested, "main", "second", "first", "plain", "tail"]],
      ["main", "tail", [...nested, "plain", "tail", "main", "second", "first"]],
      ["tail", "second", [...nested, "plain", "main", "second", "first", "tail"]],
    ] as const) {
      expect((await drag(from, to)).held, `${from} → ${to}`).toEqual(expected);
      expect((await reload()).order, `${from} → ${to}`).toEqual(expected);
    }

    const relink = (id: string, researchOf?: string) => {
      specs = specs.map((spec) => {
        if (spec.id !== id) return spec;
        const { researchOf: _previous, ...rest } = spec;
        return researchOf === undefined ? rest : { ...rest, researchOf };
      });
    };
    relink("second", "plain");
    expect(await reload()).toEqual({
      order: [...nested, "plain", "second", "main", "first", "tail"],
      second: "end",
    });
    relink("second");
    // 解挂后是普通组员，按自己的键排，可以单独拖走。
    expect(await reload()).toEqual({
      order: [...nested, "second", "plain", "main", "first", "tail"],
      second: null,
    });
    const apart = [...nested, "plain", "main", "first", "tail", "second"];
    expect((await drag("second", "tail")).held).toEqual(apart);
    expect((await reload()).order).toEqual(apart);
  });

  it("拖动时收起挂载线，缩进和行高不动", async () => {
    using stack = new DisposableStack();
    const threads = DENSITY_SPECS.map((spec) => shell(spec));
    allowDrag(stack, threads);
    const shown = await renderSidebar(stack, { threads });
    await using screen = shown.screen;
    await vi.waitFor(() => expect(rect(shown.row("zh")).height).toBeGreaterThan(20));
    const surface = surfaceOf(shown.row("plain"));
    const { left, top } = rect(surface);
    const offset = () => rect(titleOf(shown.row("zh"), ZH_LONG)).left;
    const before = offset();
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
    await expect.poll(() => screen.container.querySelector("[data-sidebar-mount-line]")).toBeNull();
    expect(offset()).toBe(before);
    expect(rect(surfaceOf(shown.row("zh"))).height).toBe(22);
    await act(() => {
      document.dispatchEvent(pointer("pointerup", 20, 0));
    });
    await expect.poll(() => mountLine(shown.row("zh"))).toBe("through");
  });

  it("用户改过的行布局和两行标题照旧，旧布局里的标签项被忽略，紧凑高度只是下限", async () => {
    using stack = new DisposableStack();
    const specs: Spec[] = [
      { id: "lead", day: 1, group: care, extra: { groupLeadId: "care" } },
      { id: "tagged", day: 2, group: care, researchOf: "lead", extra: { tags: ["bugfix"] } },
      { id: "long", day: 3, group: care, researchOf: "lead", title: ZH_LONG },
      { id: "tail", day: 4, group: care },
    ];
    const shown = await renderSidebar(stack, {
      threads: specs.map((spec) => shell(spec)),
      width: 208,
      settings: {
        sidebarRowLayout: {
          middle: ["title:wrap"],
          bottom: ["activeDate", "tags", "agents"],
          keep: ["bottom"],
        },
      },
    });
    await using _shown = shown.screen;
    const box = (id: string) => rect(surfaceOf(shown.row(id)));
    // content-visibility 首帧按估算高度占位，等长标题那行的外框装下内容再量。
    await vi.waitFor(() =>
      expect(rect(shown.row("long")).bottom).toBeGreaterThanOrEqual(box("long").bottom),
    );
    const inside = (element: Element, id: string) => {
      expect(rect(element).top).toBeGreaterThanOrEqual(box(id).top);
      expect(rect(element).bottom).toBeLessThanOrEqual(box(id).bottom);
    };
    expect(shown.row("tagged").textContent).not.toContain("bugfix");
    for (const id of ["tagged", "tail"]) {
      const date = shown.row(id).querySelectorAll("[data-sidebar-thread-active-date]");
      expect(date, id).toHaveLength(1);
      inside(date[0]!, id);
    }
    const long = titleOf(shown.row("long"), ZH_LONG);
    expect(rect(long).height).toBeGreaterThan(30);
    inside(long, "long");
    expect(box("tagged").height).toBeGreaterThan(30);
    const ids = specs.map((spec) => spec.id);
    for (let index = 1; index < ids.length; index += 1) {
      expect(box(ids[index]!).top).toBeGreaterThanOrEqual(box(ids[index - 1]!).bottom);
    }
    const before = ids.map((id) => box(id).height);
    await userEvent.hover(surfaceOf(shown.row("long")), { position: { x: 60, y: 8 } });
    await expect.poll(() => actionButtons(shown.row("long")).length).toBe(2);
    expect(ids.map((id) => box(id).height)).toEqual(before);
  });

  it("默认布局里本机不写机器名，别的机器只在行上留一个图标", async () => {
    using stack = new DisposableStack();
    const environments = [
      vi.mocked(usePrimaryEnvironmentId).mockReturnValue(notes.environmentId),
      vi.mocked(useEnvironmentIdentities).mockReturnValue([
        { environmentId: notes.environmentId, label: "This Mac" },
        { environmentId: EnvironmentId.make("remote"), label: "Desk PC" },
      ] as never),
    ];
    stack.defer(() => environments.forEach((mock) => mock.mockReset()));
    const remote = { ...project("notes"), environmentId: EnvironmentId.make("remote") };
    const shown = await renderSidebar(stack, {
      projects: [notes, remote],
      threads: [
        shell({ id: "here", day: 1, group: care }),
        shell({ id: "there", day: 2, group: care, project: remote }),
      ],
    });
    await using _shown = shown.screen;
    await vi.waitFor(() => expect(rect(shown.row("here")).height).toBeGreaterThan(20));
    expect(shown.row("here").querySelector('[role="img"][aria-label="This Mac"]')).toBeNull();
    expect(shown.row("there").querySelector('[role="img"][aria-label="Desk PC"]')).not.toBeNull();
    for (const id of ["here", "there"]) {
      expect(rect(surfaceOf(shown.row(id))).height, id).toBe(26);
    }
  });

  /** 带公司标记的同一组行：长标题、运行、审批、完成各占一行；`en` 和 `host` 是普通会话。 */
  const COMPANY_SPECS: Spec[] = [
    { ...DENSITY_SPECS[0]!, extra: { groupLeadId: "care", tags: ["ETECH"] } },
    { ...DENSITY_SPECS[1]!, extra: { tags: ["cn:company", "游戏"] } },
    { ...DENSITY_SPECS[2]!, extra: { tags: ["总仓"] } },
    { ...DENSITY_SPECS[3]!, extra: { tags: ["cn:auto-visible:etech"] } },
    DENSITY_SPECS[4]!,
    { ...DENSITY_SPECS[5]!, extra: { tags: ["cn:auto:etech"] } },
  ];
  const COMPANY_IDS = new Set(["lead", "zh", "plain", "kid"]);
  const COMPANY_HEIGHTS = { lead: 30, zh: 22, en: 22, plain: 26, host: 26, kid: 22 };
  const companyThreads = () =>
    COMPANY_SPECS.map((spec) =>
      shell(spec, spec.id === "zh" ? "running" : spec.id === "plain" ? "approval" : "idle"),
    );
  const companyTitle = (row: HTMLElement, id: string) =>
    titleOf(row, COMPANY_SPECS.find((spec) => spec.id === id)!.title!);
  const shields = (row: HTMLElement) =>
    [...row.querySelectorAll<HTMLElement>("[data-company-shield]")].filter((shield) =>
      painted(shield, row),
    );
  const dates = (row: HTMLElement) =>
    [...row.querySelectorAll<HTMLElement>("[data-sidebar-thread-active-date]")].filter((date) =>
      painted(date, row),
    );

  /** 一行里从左到右：小盾牌、标题、时间，谁也不压谁，都在行框里。 */
  function expectSingleLine(row: HTMLElement, id: string, title: HTMLElement) {
    const box = rect(surfaceOf(row));
    const parts = [...shields(row), title, ...dates(row)].map(rect);
    for (const [index, part] of parts.entries()) {
      expect(part.top, `${id} part ${index} top`).toBeGreaterThanOrEqual(box.top);
      expect(part.bottom, `${id} part ${index} bottom`).toBeLessThanOrEqual(box.bottom);
      expect(part.right, `${id} part ${index} right`).toBeLessThanOrEqual(box.right);
      if (index > 0) {
        expect(part.left, `${id} part ${index} left`).toBeGreaterThanOrEqual(
          parts[index - 1]!.right - 0.5,
        );
      }
    }
    // 窄到标题放不下几个字就算挤坏了。
    expect(rect(title).width, `${id} title`).toBeGreaterThanOrEqual(48);
  }

  it.each([
    ["light", 208],
    ["dark", 208],
    ["light", 256],
    ["light", 288],
    ["dark", 288],
    ["light", 340],
    ["dark", 340],
  ] as const)("%s %ipx：默认布局里公司会话仍是单行 30/22/26", async (theme, width) => {
    using stack = new DisposableStack();
    document.documentElement.classList.toggle("dark", theme === "dark");
    stack.defer(() => document.documentElement.classList.remove("dark"));
    const shown = await renderSidebar(stack, { threads: companyThreads(), width });
    await using _shown = shown.screen;
    await vi.waitFor(() => expect(rect(shown.row("zh")).height).toBeGreaterThan(20));
    expect(
      Object.fromEntries(
        COMPANY_SPECS.map(({ id }) => [id, rect(surfaceOf(shown.row(id))).height]),
      ),
    ).toEqual(COMPANY_HEIGHTS);
    for (const { id } of COMPANY_SPECS) {
      const row = shown.row(id);
      const company = COMPANY_IDS.has(id);
      expect(shields(row), id).toHaveLength(company ? 1 : 0);
      for (const shield of shields(row)) {
        expect(rect(shield).width, id).toBe(14);
        expect(rect(companyTitle(row, id)).left - rect(shield).right, `${id} gap`).toBeCloseTo(
          4,
          0,
        );
      }
      expectSingleLine(row, id, companyTitle(row, id));
      if (width >= 288) expect(dates(row), `${id} date`).toHaveLength(1);
      expect(surfaceOf(row).getAttribute("aria-label")!.includes("Company data"), id).toBe(company);
      expect(surfaceOf(row).textContent, id).not.toContain("Group lead");
      expect(surfaceOf(row).textContent, id).not.toContain("总仓");
    }
    // 状态图标照样画得出来，连线和缩进不变。
    expect(shown.row("zh").querySelector(".text-info-foreground svg")).not.toBeNull();
    expect(mountLine(shown.row("zh"))).toBe("through");
    const boxes = COMPANY_SPECS.map(({ id }) => rect(surfaceOf(shown.row(id))));
    for (let index = 1; index < boxes.length; index += 1) {
      expect(boxes[index]!.top).toBeGreaterThanOrEqual(boxes[index - 1]!.bottom);
    }
  });

  it.each([208, 288, 340])(
    "%ipx：公司会话的连续 22px 行，点击、悬停、焦点和菜单都不串行不跳动",
    async (width) => {
      using stack = new DisposableStack();
      const threads = companyThreads();
      allowDrag(stack, threads);
      const menu = vi.spyOn(readLocalApi()!.contextMenu, "show").mockResolvedValue(null);
      stack.defer(() => menu.mockRestore());
      const shown = await renderSidebar(stack, { threads, width });
      await using screen = shown.screen;
      await vi.waitFor(() => expect(rect(shown.row("zh")).height).toBeGreaterThan(20));
      const opened = () => screen.router!.state.location.pathname.split("/").at(-1);
      const home = async () => {
        await act(() => screen.router!.navigate({ to: "/" }));
      };
      const layout = () =>
        COMPANY_SPECS.map(({ id }) => {
          const box = rect(surfaceOf(shown.row(id)));
          return [box.top, box.height];
        });
      const wide = width >= 340;

      for (const id of ["lead", "zh", "en", "plain"]) {
        const surface = surfaceOf(shown.row(id));
        const { height, left, top } = rect(surface);
        for (const y of [1, height / 2, height - 1]) {
          await home();
          expect(hitAt(left + 80, top + y), `${id} hit ${y}`).toBe(shown.row(id));
          await userEvent.click(surface, { position: { x: 80, y } });
          await expect.poll(opened, { message: `${id} click ${y}` }).toBe(id);
        }
        if (!COMPANY_IDS.has(id)) continue;
        // 点小盾牌只弹说明，不打开会话。
        await home();
        await userEvent.hover(shown.heading("side"));
        await expect.poll(() => shields(shown.row(id)).length, { message: id }).toBe(1);
        await userEvent.click(shields(shown.row(id))[0]!);
        await expect.element(page.getByRole("dialog")).toBeVisible();
        expect(opened(), `${id} shield`).not.toBe(id);
        await userEvent.keyboard("{Escape}");
        await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
      }

      for (const id of ["zh", "en", "lead", "plain"]) {
        const row = shown.row(id);
        const surface = surfaceOf(row);
        const text = companyTitle(row, id);
        const measure = () => [
          rect(text).left,
          rect(text).width,
          text.scrollWidth,
          text.clientWidth,
        ];
        for (const enter of ["hover", "focus"] as const) {
          await home();
          await userEvent.hover(shown.heading("side"));
          await act(() => (document.activeElement as HTMLElement | null)?.blur());
          await expect.poll(() => actionButtons(row).length, { message: `${id} rest` }).toBe(0);
          const before = { layout: layout(), title: measure() };
          if (enter === "hover") {
            await userEvent.hover(surface, { position: { x: 60, y: rect(surface).height / 2 } });
          } else {
            // 行本身得焦点什么都不动，Tab 进行尾按钮时按钮才出现。
            await act(() => surface.focus());
            expect(measure(), `${id} row focus title`).toEqual(before.title);
            await userEvent.tab();
            expect(surface.contains(document.activeElement), `${id} tab`).toBe(true);
            // 公司会话的第一站是小盾牌，再按一次才到行尾按钮。
            if (COMPANY_IDS.has(id)) {
              expect(document.activeElement, `${id} tab shield`).toBe(shields(row)[0]);
              await userEvent.tab();
            }
          }
          // 等审批的会话不能贪睡，只有「完成」一枚。
          await expect
            .poll(() => actionButtons(row).length, { message: `${id} ${enter}` })
            .toBe(id === "plain" ? 1 : 2);
          expect(layout(), `${id} ${enter} heights`).toEqual(before.layout);
          expect(measure(), `${id} ${enter} title`).toEqual(before.title);
          const box = rect(surface);
          // 小盾牌和时间不让位，按钮只出现在它们右边的预留区。
          if (wide) expect(dates(row), `${id} ${enter} date`).toHaveLength(1);
          expect(shields(row), `${id} ${enter}`).toHaveLength(COMPANY_IDS.has(id) ? 1 : 0);
          for (const button of actionButtons(row)) {
            const own = rect(button);
            const name = `${id} ${enter} ${button.getAttribute("aria-label")}`;
            expect(own.top, name).toBeGreaterThanOrEqual(box.top);
            expect(own.bottom, name).toBeLessThanOrEqual(box.bottom);
            expect(own.right, name).toBeLessThanOrEqual(box.right);
            expect(own.left, name).toBeGreaterThanOrEqual(rect(text).right - 0.5);
            for (const part of [...shields(row), ...dates(row)]) {
              expect(own.left, name).toBeGreaterThanOrEqual(rect(part).right - 0.5);
            }
            for (const y of [own.top + 1, own.top + own.height / 2, own.bottom - 1]) {
              const hit = document.elementFromPoint(own.left + own.width / 2, y);
              expect(button.contains(hit), `${name} ${y}`).toBe(true);
            }
          }
        }
        await userEvent.hover(shown.heading("side"));
        await act(() => (document.activeElement as HTMLElement | null)?.blur());
        await expect.poll(() => actionButtons(row).length, { message: `${id} restored` }).toBe(0);
        expect(shields(row), `${id} restored`).toHaveLength(COMPANY_IDS.has(id) ? 1 : 0);
      }

      // 行的悬停卡也写明保护已启用。
      await home();
      await userEvent.hover(surfaceOf(shown.row("zh")), { position: { x: 60, y: 11 } });
      await expect
        .poll(() => document.body.querySelector("[data-company-shield-note]")?.textContent, {
          timeout: 4000,
        })
        .toContain("Company data protection is on");
      await userEvent.hover(shown.heading("side"));

      const zh = surfaceOf(shown.row("zh"));
      const snooze = async () => {
        await userEvent.hover(zh, { position: { x: 60, y: 11 } });
        await userEvent.click(zh.querySelector('button[aria-label="Snooze thread"]')!);
        await expect.element(page.getByRole("menu")).toBeVisible();
        await userEvent.keyboard("{Escape}");
        await expect.poll(() => document.querySelector("[role=menu]")).toBeNull();
      };
      await snooze();
      await userEvent.click(zh, { button: "right", position: { x: 60, y: 11 } });
      await expect.poll(() => menu.mock.calls.length).toBe(1);
      expect(JSON.stringify(menu.mock.calls[0]![0])).toContain("Remove from main thread");
    },
  );

  it.each([
    [14, 208],
    [20, 260],
    [20, 360],
  ] as const)("界面字号 %ipx、侧栏 %ipx：公司会话随字号等比单行", async (size, width) => {
    using stack = new DisposableStack();
    const previous = document.documentElement.style.fontSize;
    document.documentElement.style.fontSize = `${size}px`;
    stack.defer(() => {
      document.documentElement.style.fontSize = previous;
    });
    const shown = await renderSidebar(stack, { threads: companyThreads(), width });
    await using _shown = shown.screen;
    await vi.waitFor(() => expect(rect(shown.row("zh")).height).toBeGreaterThan(size));
    for (const { id } of COMPANY_SPECS) {
      const row = shown.row(id);
      const expected = (COMPANY_HEIGHTS[id as keyof typeof COMPANY_HEIGHTS] / 16) * size;
      expect(rect(surfaceOf(row)).height, id).toBeCloseTo(expected, 0);
      expectSingleLine(row, id, companyTitle(row, id));
    }
  });

  it("跨项目、别的机器和已完成的公司会话行也是单行", async () => {
    using stack = new DisposableStack();
    const environments = [
      vi.mocked(usePrimaryEnvironmentId).mockReturnValue(notes.environmentId),
      vi.mocked(useEnvironmentIdentities).mockReturnValue([
        { environmentId: notes.environmentId, label: "This Mac" },
        { environmentId: EnvironmentId.make("remote"), label: "Desk PC" },
      ] as never),
    ];
    stack.defer(() => environments.forEach((mock) => mock.mockReset()));
    const remote = { ...project("notes"), environmentId: EnvironmentId.make("remote") };
    const specs: Spec[] = [
      { id: "lead", day: 1, group: care, extra: { groupLeadId: "care" } },
      {
        id: "there",
        day: 2,
        group: care,
        project: remote,
        title: ZH_LONG,
        extra: { tags: ["ETECH", "游戏"] },
      },
      {
        id: "away",
        day: 3,
        group: care,
        project: device,
        title: EN_LONG,
        researchOf: "lead",
        extra: { tags: ["cn:company"] },
      },
      {
        id: "done",
        day: 4,
        group: care,
        researchOf: "lead",
        extra: {
          tags: ["cn:auto-visible:etech"],
          settledOverride: "settled",
          settledAt: at(4, 30),
        },
      },
    ];
    const shown = await renderSidebar(stack, {
      projects: [notes, device, remote],
      threads: specs.map((spec) => shell(spec)),
      width: 208,
      expandedShelves: true,
    });
    await using screen = shown.screen;
    // Settled 里的组默认收着。
    await userEvent.click(
      screen.container.querySelector<HTMLElement>('[data-sidebar-row="group:settled:care"]')!,
    );
    await vi.waitFor(() => expect(rect(shown.row("done")).height).toBeGreaterThan(20));
    expect(
      Object.fromEntries(specs.map(({ id }) => [id, rect(surfaceOf(shown.row(id))).height])),
    ).toEqual({ lead: 30, there: 26, away: 22, done: 22 });
    expect(shown.row("done").dataset.sidebarSection).toBe("settled");
    for (const id of ["there", "away", "done"]) {
      const spec = specs.find((candidate) => candidate.id === id)!;
      const row = shown.row(id);
      expect(shields(row), id).toHaveLength(1);
      expectSingleLine(row, id, titleOf(row, spec.title ?? `Thread ${id}`));
    }
    expect(shown.row("there").querySelector('[role="img"][aria-label="Desk PC"]')).not.toBeNull();
  });

  it("有第二行内容时，小盾牌仍在标题行", async () => {
    using stack = new DisposableStack();
    const specs: Spec[] = [
      { id: "lead", day: 1, group: care, extra: { groupLeadId: "care" } },
      {
        id: "busy",
        day: 2,
        group: care,
        researchOf: "lead",
        extra: { tags: ["ETECH"], runningSubagentCount: 2 },
      },
    ];
    const shown = await renderSidebar(stack, { threads: specs.map((spec) => shell(spec)) });
    await using _shown = shown.screen;
    await vi.waitFor(() => expect(rect(shown.row("busy")).height).toBeGreaterThan(20));
    const row = shown.row("busy");
    expect(rect(surfaceOf(row)).height).toBe(44);
    const [shield] = shields(row);
    const title = rect(titleOf(row, "Thread busy"));
    expect(rect(shield!).right).toBeLessThanOrEqual(title.left);
    expect(Math.abs(centerX(shield!) - title.left)).toBeLessThan(20);
    expect(rect(shield!).top).toBeLessThan(title.bottom);
    expect(dates(row)).toHaveLength(1);
  });

  const buttonAt = (x: number, y: number) => document.elementFromPoint(x, y)?.closest("button");

  it.each([208, 256, 288, 340])(
    "%ipx：从组头直接点到标题、时间或状态上，只打开这一行，没有写操作",
    async (width) => {
      using stack = new DisposableStack();
      const threads = [
        shell({ id: "main", day: 1, group: care, extra: { groupLeadId: "care" } }),
        shell(
          {
            id: "kid",
            day: 2,
            group: care,
            researchOf: "main",
            title: ZH_LONG,
            extra: { tags: ["游戏"] },
          },
          "running",
        ),
        shell(
          {
            id: "work",
            day: 3,
            group: care,
            researchOf: "main",
            title: EN_LONG,
            extra: { tags: ["开源", "游戏", "ETECH"] },
          },
          "approval",
        ),
        shell({ id: "bare", day: 4, group: care, title: ZH_LONG }),
      ];
      const write = allowDrag(stack, threads);
      const shown = await renderSidebar(stack, { threads, width });
      await using screen = shown.screen;
      await vi.waitFor(() => expect(rect(shown.row("kid")).height).toBeGreaterThan(20));
      const opened = () => screen.router!.state.location.pathname.split("/").at(-1);

      for (const id of ["kid", "work", "bare", "main"]) {
        const row = shown.row(id);
        const surface = surfaceOf(row);
        const targets = [
          ...dates(row),
          ...surface.querySelectorAll("[data-sidebar-row-status]"),
          row.querySelector("span[dir]")!,
        ];
        for (const [index, target] of targets.entries()) {
          for (const at of ["left", "center", "right"] as const) {
            await act(() => screen.router!.navigate({ to: "/" }));
            await userEvent.hover(shown.heading("care"));
            await expect.poll(() => actionButtons(row).length).toBe(0);
            const box = rect(surface);
            const part = rect(target);
            const x =
              at === "left" ? part.left + 1 : at === "right" ? part.right - 1 : centerX(target);
            const y = part.top + part.height / 2;
            const name = `${id} target ${index} ${at}`;
            // 看不见的按钮不接点击。
            expect(buttonAt(x, y), name).toBeFalsy();
            await userEvent.click(surface, { position: { x: x - box.left, y: y - box.top } });
            expect(write, name).not.toHaveBeenCalled();
            await expect.poll(opened, { message: name }).toBe(id);
          }
        }
      }
    },
  );

  it.each([208, 256, 288, 340])(
    "%ipx：三级组、别的机器、置顶、稍后处理和已完成的行不出框不重叠，按钮点一次写一次",
    async (width) => {
      using stack = new DisposableStack();
      const remote = { ...project("desk"), environmentId: EnvironmentId.make("remote") };
      const environments = [notes.environmentId, remote.environmentId];
      const mocks = [
        vi.mocked(usePrimaryEnvironmentId).mockReturnValue(notes.environmentId),
        vi.mocked(useEnvironmentIdentities).mockReturnValue([
          { environmentId: notes.environmentId, label: "This Mac" },
          { environmentId: remote.environmentId, label: "Desk PC" },
        ] as never),
      ];
      stack.defer(() => mocks.forEach((mock) => mock.mockReset()));
      const tags = ["开源", "游戏", "ETECH"];
      const later = "2099-01-01T00:00:00.000Z";
      const specs: Spec[] = [
        { id: "D", day: 11, group: deep, project: remote, extra: { groupLeadId: "deep" } },
        { id: "E", day: 12, group: deep, project: remote, researchOf: "D", extra: { tags } },
        { id: "F", day: 13, group: deep, project: remote, researchOf: "D", extra: { tags } },
        { id: "G", day: 14, group: deep, project: device, extra: { tags } },
        { id: "P", day: 18, group: care, extra: { tags, pinnedAt: at(1) } },
        { id: "S", day: 1, group: care, extra: { tags, snoozedAt: at(1), snoozedUntil: later } },
        { id: "T", day: 2, group: care, extra: { snoozedAt: at(2), snoozedUntil: later } },
        { id: "U", day: 3, group: care, extra: { tags, settledOverride: "settled" } },
      ].map((spec) => ({ ...spec, title: `${spec.id} ${ZH_LONG}` }));
      const status: Record<string, Status> = {
        E: "approval",
        F: "running",
        G: "running",
        P: "approval",
      };
      const threads = specs.map((spec) => shell(spec, status[spec.id]));
      const write = allowDrag(stack, threads);
      vi.mocked(useEnvironmentsWithScope).mockReturnValue(new Set(environments));
      vi.mocked(useConnectedEnvironmentIds).mockReturnValue(environments);
      const shown = await renderSidebar(stack, {
        threads,
        width,
        projects: [notes, device, remote],
        expandedShelves: true,
        collapsedGroups: ["snoozed:care", "settled:care"],
      });
      await using screen = shown.screen;
      vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set(environments));
      await shown.update([...threads]);
      await vi.waitFor(() => expect(rect(shown.row("U")).height).toBeGreaterThan(20));
      const home = async () => {
        await act(() => screen.router!.navigate({ to: "/" }));
        await userEvent.hover(shown.heading("deep"));
        await act(() => (document.activeElement as HTMLElement | null)?.blur());
      };

      /** 行面里看得见的东西：都在框内，左右互不重叠。 */
      const expectBoxed = (row: HTMLElement, label: string) => {
        const surface = surfaceOf(row);
        const box = rect(surface);
        const parts = [
          ...surface.querySelectorAll("svg, span[dir], [data-sidebar-thread-active-date], button"),
        ].filter(
          (part) =>
            painted(part, row) &&
            rect(part).width > 0 &&
            // 图标跟着它所在的按钮算。
            !part.parentElement?.closest("button"),
        );
        for (const [index, part] of parts.entries()) {
          const own = rect(part);
          const name = `${label} ${part.getAttribute("aria-label") ?? part.tagName} ${index}`;
          expect(own.left, name).toBeGreaterThanOrEqual(box.left - 0.5);
          expect(own.right, name).toBeLessThanOrEqual(box.right + 0.5);
          for (const other of parts.slice(index + 1)) {
            const there = rect(other);
            const overlap = Math.min(own.right, there.right) - Math.max(own.left, there.left);
            expect(overlap, `${name} / ${other.tagName}`).toBeLessThanOrEqual(0.5);
          }
        }
      };
      const click = async (row: HTMLElement, label: string) => {
        await home();
        write.mockClear();
        await userEvent.hover(surfaceOf(row), { position: { x: 60, y: 10 } });
        await userEvent.click(row.querySelector<HTMLElement>(`button[aria-label="${label}"]`)!);
      };
      const writtenTo = async (id: string, label: string) => {
        await expect
          .poll(() => write.mock.calls.map(([call]) => call.input?.threadId), { message: label })
          .toEqual([id]);
        expect(screen.router!.state.location.pathname).toBe("/");
      };

      for (const { id } of specs) {
        await home();
        const row = shown.row(id);
        const surface = surfaceOf(row);
        await expect
          .poll(() => actionButtons(row).filter((b) => b.ariaLabel !== "Unpin thread"), {
            message: id,
          })
          .toHaveLength(0);
        const title = row.querySelector<HTMLElement>("span[dir]")!;
        const measure = () => [rect(surface).height, rect(title).left, rect(title).width];
        const before = measure();
        // 标题至少露得出两三个字。
        expect(rect(title).width, `${id} title`).toBeGreaterThanOrEqual(36);
        expectBoxed(row, `${id} rest`);
        const company = specs.find((spec) => spec.id === id)!.extra;
        expect(shields(row), id).toHaveLength(company && "tags" in company ? 1 : 0);
        await userEvent.hover(surface, { position: { x: 60, y: rect(surface).height / 2 } });
        const own = () => actionButtons(row).filter((b) => b.ariaLabel !== "Unpin thread");
        await expect.poll(() => own().length, { message: id }).toBeGreaterThan(0);
        expect(measure(), `${id} hover`).toEqual(before);
        expectBoxed(row, `${id} hover`);
        for (const button of actionButtons(row)) {
          const spot = rect(button);
          for (const x of [spot.left + 1, centerX(button), spot.right - 1]) {
            expect(
              button.contains(document.elementFromPoint(x, spot.top + spot.height / 2)),
              `${id} ${button.ariaLabel} ${x - spot.left}`,
            ).toBe(true);
          }
        }
      }

      for (const [id, label] of [
        ["E", "Settle thread"],
        ["F", "Settle thread"],
        ["G", "Settle thread"],
        ["P", "Settle thread"],
        ["P", "Unpin thread"],
        ["S", "Wake thread now"],
        ["T", "Wake thread now"],
        ["U", "Un-settle thread"],
      ] as const) {
        await click(shown.row(id), label);
        await writtenTo(id, `${id} ${label}`);
      }
      // 「稍后」先开菜单，选中时间才写一次。
      for (const id of ["F", "G"]) {
        await click(shown.row(id), "Snooze thread");
        await expect.element(page.getByRole("menu")).toBeVisible();
        expect(write).not.toHaveBeenCalled();
        await userEvent.click(page.getByRole("menuitem").first());
        await writtenTo(id, `${id} snooze`);
      }
    },
  );
});
