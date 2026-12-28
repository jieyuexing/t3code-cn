// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import appCss from "../index.css?inline";
import { researchTagFor } from "@t3tools/client-runtime/state/research-threads";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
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
import { useComposerDraftStore } from "../composerDraftStore";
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
    environmentId: notes.environmentId,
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
    /** 收起了子会话的主会话。 */
    collapsedChildren?: string[];
    width?: number;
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
      "t3code:sidebar:collapsed-research": (input.collapsedChildren ?? []).map(
        (id) => `local:${id}`,
      ),
    }),
  );
  await page.viewport(1280, 900);
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  vi.mocked(useProjects).mockReturnValue([notes, device]);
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
        "[data-thread-item], [data-sidebar-row^='group:'], [data-sidebar-group-caption], [data-testid='research-thread-row']",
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

    // 跨项目组里带子会话的行：箭头占留白，项目图标排到它后面，只有这种行的标题右让。
    expect(rect(titleOf(shown.row("main"), "Thread main")).left).toBeGreaterThan(
      rect(titleOf(shown.row("planet"), "Thread planet")).left,
    );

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

    // 子会话再缩一层：它的线和标题都比主会话靠右。
    const research = shown
      .row("main")
      .querySelector<HTMLElement>("[data-testid=research-threads]")!;
    expect(rect(research).left).toBeGreaterThan(rect(line).left + 8);
    const researchTitle = [...research.querySelectorAll("span")].find(
      (span) => span.textContent === "Power draw notes",
    )!;
    expect(rect(researchTitle).left).toBeGreaterThan(
      rect(titleOf(shown.row("main"), "Thread main")).left,
    );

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
    // 行画出来之前只占预留高度，带子会话的那行画完会变高，等它定下来再量。
    await vi.waitFor(() => expect(rect(shown.row("main")).height).toBeGreaterThan(80));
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

// fork：子会话直接列在主会话行下面，收起箭头固定在主会话标题左边（用户 12-28）。
const cross = { id: "cross", name: "Cross" };
const CHILD_SPECS: Spec[] = [
  { id: "lead", day: 8, title: LONG },
  { id: "ask", day: 8, researchOf: "lead" },
  { id: "build", day: 7, researchOf: "lead" },
  { id: "main", day: 6, group: handheld, title: `${LONG} 3` },
  { id: "note", day: 6, researchOf: "main" },
  { id: "kept", day: 5, group: handheld, title: `${LONG} k` },
  // 跨项目的组：组员行带项目图标。
  { id: "xmain", day: 4, group: cross, title: `${LONG} x` },
  { id: "xnote", day: 4, researchOf: "xmain" },
  { id: "xkept", day: 3, group: cross, project: device, title: `${LONG} y` },
  { id: "solo", day: 2, title: `${LONG} s` },
];
const MAINS = [
  ["lead", LONG],
  ["main", `${LONG} 3`],
  ["xmain", `${LONG} x`],
] as const;
const childThreads = (statuses: Record<string, Status> = {}) =>
  CHILD_SPECS.map((spec) => shell(spec, statuses[spec.id] ?? "idle"));

const LAYOUTS = {
  卡片与分组行: {},
  单行: { boringSidebarEnabled: true, boringSidebarMultilineRows: false },
  多行: { boringSidebarEnabled: true, boringSidebarMultilineRows: true },
  标题在首行的卡片: {
    sidebarRowLayout: { top: ["title", "spacer", "time"], middle: ["projectName"] },
  },
  标题在末行的卡片: { sidebarRowLayout: { top: ["projectName", "time"], bottom: ["title"] } },
  标题换两行: { sidebarRowLayout: { top: ["projectIcon", "title:wrap", "time"] } },
} as const;
const LAYOUT_NAMES = Object.keys(LAYOUTS) as (keyof typeof LAYOUTS)[];

const surfaceOf = (row: HTMLElement) => row.querySelector<HTMLElement>("[data-sidebar-row]")!;
const toggleOf = (row: HTMLElement) =>
  row.querySelector<HTMLButtonElement>("[data-research-toggle]")!;
const summaryOf = (row: HTMLElement) => row.querySelector<HTMLElement>("[data-research-summary]");
const childRowsOf = (row: HTMLElement) => [
  ...row.querySelectorAll<HTMLElement>("[data-testid=research-thread-row]"),
];
const titleElement = (row: HTMLElement, title: string) =>
  [...surfaceOf(row).querySelectorAll<HTMLElement>("[dir]")].find(
    (element) => element.textContent === title,
  )!;
const overlaps = (a: DOMRect, b: DOMRect) =>
  a.left < b.right - 0.5 &&
  b.left < a.right - 0.5 &&
  a.top < b.bottom - 0.5 &&
  b.top < a.bottom - 0.5;
/** 自己和到行为止的祖先都没有被藏起来。 */
function isShown(element: Element, row: Element) {
  if (getComputedStyle(element).visibility === "hidden") return false;
  for (let at: Element | null = element; at && at !== row; at = at.parentElement) {
    const style = getComputedStyle(at);
    if (style.opacity === "0" || style.display === "none") return false;
  }
  return true;
}
/** 悬停时浮出来、真正看得见的按钮。 */
const shownControls = (row: HTMLElement) =>
  [...surfaceOf(row).querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => !button.hasAttribute("data-research-toggle") && isShown(button, row),
  );

/** 视口坐标上的真实鼠标操作。点在不动的外框上，不让 Playwright 因命中检查而改点别处。 */
const atPoint = (frame: HTMLElement, x: number, y: number) => ({
  position: { x: x - rect(frame).left, y: y - rect(frame).top },
});
const centerOf = (element: Element) => {
  const box = rect(element);
  return [box.left + box.width / 2, box.top + box.height / 2] as const;
};
const frameOf = (container: HTMLElement) =>
  container.querySelector<HTMLElement>("[data-testid=frame]")!;
const unhover = (container: HTMLElement) =>
  userEvent.hover(frameOf(container), { position: { x: 4, y: 850 } });
const MODIFIER = /mac/i.test(navigator.platform) ? "Meta" : "Control";
async function withModifier(run: () => Promise<void>) {
  await userEvent.keyboard(`{${MODIFIER}>}`);
  try {
    await run();
  } finally {
    await userEvent.keyboard(`{/${MODIFIER}}`);
  }
}
async function closeMenu() {
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() =>
    expect(document.querySelector('[role="menu"], [data-base-ui-inert]')).toBeNull(),
  );
}
async function startRename(row: HTMLElement) {
  await act(() => surfaceOf(row).focus());
  await userEvent.keyboard("{F2}");
  await vi.waitFor(() => expect(row.querySelector("input")).not.toBeNull());
}

/** 标题里没被渐隐遮掉的宽度。 */
function visibleTitle(row: HTMLElement, name: HTMLElement) {
  let masked: HTMLElement = name;
  while (masked !== surfaceOf(row) && getComputedStyle(masked).maskImage === "none") {
    masked = masked.parentElement!;
  }
  const stop = /rgba\(0, 0, 0, 0\) ([\d.]+)px/.exec(getComputedStyle(masked).maskImage);
  const text = rect(name);
  return Math.min(text.right, rect(masked).right - Number(stop?.[1] ?? 0)) - text.left;
}

describe("子会话行", () => {
  it.each(LAYOUT_NAMES.flatMap((layout) => [[layout, "开"] as const, [layout, "关"] as const]))(
    "%s、固定目录%s：没有标题行，竖线从箭头中心连到最后一条",
    async (layout, fixed) => {
      using stack = new DisposableStack();
      const shown = await renderSidebar(stack, {
        threads: childThreads(),
        settings: LAYOUTS[layout],
        off: fixed === "开" ? [] : ["fixedTree"],
      });
      await using _shown = shown.screen;
      const container = shown.screen.container;
      expect(container.querySelector("[data-sidebar-row^='research:']")).toBeNull();
      expect(container.querySelector('[aria-label="Summarize child threads…"]')).toBeNull();
      expect(toggleOf(shown.row("kept"))).toBeNull();
      for (const [id] of MAINS) {
        const row = shown.row(id);
        const children = childRowsOf(row);
        expect(children).toHaveLength(id === "lead" ? 2 : 1);
        const list = children[0]!.parentElement!;
        await vi.waitFor(() => expect(rect(list).height).toBeGreaterThan(20));
        expect(parseFloat(getComputedStyle(list).borderInlineStartWidth)).toBeGreaterThan(0);
        expect(
          Math.abs(rect(list).left + 0.5 - centerOf(toggleOf(row))[0]),
          `${id} line under arrow`,
        ).toBeLessThanOrEqual(1);
        expect(rect(list).top - rect(surfaceOf(row)).bottom, `${id} line top`).toBeCloseTo(0, 0);
        expect(rect(children[0]!).top - rect(surfaceOf(row)).bottom, `${id} gap`).toBeLessThan(1.5);
        expect(rect(list).bottom).toBeGreaterThanOrEqual(rect(children.at(-1)!).bottom);
        for (const child of children) expect(child.dataset.sidebarParent).toBe(`local:${id}`);
      }
    },
  );

  it.each(
    LAYOUT_NAMES.flatMap((layout) =>
      [288, 208].flatMap((width) => [
        [layout, width, "开"] as const,
        [layout, width, "关"] as const,
      ]),
    ),
  )(
    "%s %ipx 固定目录%s：箭头大小和位置不随状态变化，按钮不挨着它",
    async (layout, width, fixed) => {
      using stack = new DisposableStack();
      const threads = childThreads({ lead: "input", main: "input" });
      allowDrag(stack, threads);
      const shown = await renderSidebar(stack, {
        threads,
        width,
        settings: LAYOUTS[layout],
        off: fixed === "开" ? [] : ["fixedTree"],
      });
      await using _shown = shown.screen;
      const container = shown.screen.container;
      for (const [id, title] of MAINS) {
        const row = shown.row(id);
        const toggle = toggleOf(row);
        await unhover(container);
        await vi.waitFor(() => expect(rect(toggle).width).toBeGreaterThan(0));
        const box = () => {
          const own = rect(toggle);
          const origin = rect(surfaceOf(row));
          return [own.left - origin.left, own.top - origin.top, own.width, own.height];
        };
        const before = box();
        expect(before.slice(2)).toEqual([16, 24]);
        const check = (state: string) => {
          const label = `${id} ${state}`;
          const name = surfaceOf(row).querySelector("input") ?? titleElement(row, title);
          const text = rect(name);
          const arrow = rect(toggle);
          expect(box(), label).toEqual(before);
          expect(arrow.right, `${label} before title`).toBeLessThanOrEqual(text.left + 0.5);
          // 和标题第一行对齐。
          const firstLine = text.top + Math.min(text.height, 20) / 2;
          expect(Math.abs(centerOf(toggle)[1] - firstLine), `${label} first line`).toBeLessThan(2);
          for (const button of shownControls(row)) {
            const control = rect(button);
            expect(overlaps(control, arrow), `${label} ${button.ariaLabel}`).toBe(false);
            if (control.top < text.bottom && text.top < control.bottom) {
              expect(control.left - arrow.right, `${label} title start`).toBeGreaterThanOrEqual(12);
            }
          }
        };
        for (const expanded of ["true", "false"]) {
          if (toggle.getAttribute("aria-expanded") !== expanded) await userEvent.click(toggle);
          await unhover(container);
          const phase = expanded === "true" ? "展开" : "收起";
          check(`${phase} rest`);
          await userEvent.hover(surfaceOf(row), { position: { x: 40, y: 10 } });
          check(`${phase} hover`);
          await userEvent.hover(toggle);
          check(`${phase} hover arrow`);
          await unhover(container);
          await act(() => toggle.focus());
          // 键盘停在箭头上不会换出按钮，状态照常显示。
          await vi.waitFor(() => expect(shownControls(row), `${id} arrow focus`).toHaveLength(0));
          check(`${phase} focus arrow`);
          await userEvent.tab();
          check(`${phase} focus next`);
          await act(() => (document.activeElement as HTMLElement).blur());
          await withModifier(async () => check(`${phase} mod`));
        }
        await userEvent.hover(surfaceOf(row), { position: { x: 40, y: 10 } });
        const snooze = shownControls(row).find((button) => button.ariaHasPopup === "menu");
        if (snooze) {
          await userEvent.click(snooze);
          await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
          check("menu");
          await closeMenu();
        }
        await startRename(row);
        check("rename");
        await userEvent.keyboard("{Escape}");
        await vi.waitFor(() => expect(row.querySelector("input")).toBeNull());
      }
    },
  );

  it.each(["开", "关"] as const)("固定目录%s：只有带图标的子会话主行标题往右让", async (fixed) => {
    using stack = new DisposableStack();
    const shown = await renderSidebar(stack, {
      threads: childThreads(),
      off: fixed === "开" ? [] : ["fixedTree"],
    });
    await using _shown = shown.screen;
    const left = (id: string, title: string) => rect(titleElement(shown.row(id), title)).left;
    await vi.waitFor(() => expect(rect(toggleOf(shown.row("xmain"))).width).toBeGreaterThan(0));
    // 同一组里：固定目录开时不带图标，带子会话与否标题左缘一致；其余情况图标排在箭头后面。
    const shift = left("main", `${LONG} 3`) - left("kept", `${LONG} k`);
    if (fixed === "开") expect(shift).toBeCloseTo(0, 0);
    else expect(shift).toBeGreaterThan(0);
    // 标题和条数外面套了一层，图标是它的前一个兄弟。
    const icon = titleElement(shown.row("xmain"), `${LONG} x`).parentElement!
      .previousElementSibling!;
    expect(rect(icon).left).toBeGreaterThanOrEqual(rect(toggleOf(shown.row("xmain"))).right - 0.5);
    expect(rect(icon).right).toBeLessThanOrEqual(left("xmain", `${LONG} x`));
    expect(left("xmain", `${LONG} x`)).toBeGreaterThan(left("xkept", `${LONG} y`));
    // 未分组的行箭头占排版，标题右让一点。
    expect(left("lead", LONG) - left("solo", `${LONG} s`)).toBeGreaterThan(12);
  });

  it.each(LAYOUT_NAMES)("%s：从箭头按下到松开，整次手势都归箭头", async (layout) => {
    using stack = new DisposableStack();
    const threads = childThreads({ lead: "input", main: "input", ask: "running" });
    const write = allowDrag(stack, threads);
    const shown = await renderSidebar(stack, { threads, width: 208, settings: LAYOUTS[layout] });
    await using _shown = shown.screen;
    const navigate = vi.spyOn(shown.screen.router!, "navigate").mockResolvedValue(undefined);
    const frame = frameOf(shown.screen.container);
    const leaks: string[] = [];
    for (const [id] of MAINS.slice(0, 2)) {
      const row = shown.row(id);
      const toggle = toggleOf(row);
      const expanded = () => toggle.getAttribute("aria-expanded");
      const settle = (label: string, toggled: boolean, before: string | null) => {
        const found = [
          navigate.mock.calls.length > 0 && "打开",
          write.mock.calls.length > 0 && "写操作",
          row.querySelector("input") !== null && "改名",
          document.querySelector('[role="menu"]') !== null && "菜单",
          String(window.getSelection()) !== "" && "划选",
          (expanded() !== before) !== toggled && (toggled ? "没有收起展开" : "误收起展开"),
        ].filter(Boolean);
        if (found.length > 0) leaks.push(`${id} ${label}: ${found.join("、")}`);
      };
      await userEvent.hover(toggle);
      const box = rect(toggle);
      const [cx, cy] = centerOf(toggle);
      for (const x of [box.left + 1, cx, box.right - 1]) {
        let before = expanded();
        await userEvent.click(frame, atPoint(frame, x, cy));
        settle(`click ${x - box.left}`, true, before);
        before = expanded();
        await userEvent.dblClick(frame, atPoint(frame, x, cy));
        settle(`dblclick ${x - box.left}`, false, before);
      }
      const press = async (dx: number, dy: number) => {
        const inside = toggle.contains(document.elementFromPoint(cx + dx, cy + dy));
        const before = expanded();
        await userEvent.dragAndDrop(frame, frame, {
          sourcePosition: atPoint(frame, cx, cy).position,
          targetPosition: atPoint(frame, cx + dx, cy + dy).position,
          steps: 4,
        });
        settle(`move ${dx},${dy}`, inside, before);
      };
      for (const step of [3, 7, 12]) {
        await press(step, 0);
        await press(-step, 0);
        await press(0, step);
        await press(0, -step);
      }
      // 双击的第二下按住后挪开再松开。
      for (const step of [7, 9]) {
        await userEvent.click(frame, atPoint(frame, cx, cy));
        await press(0, step);
        await userEvent.click(frame, atPoint(frame, cx, cy));
        await press(step, 0);
      }
    }
    expect(leaks).toEqual([]);
    // 正向对照：点主会话标题确实会打开会话。
    await userEvent.click(titleElement(shown.row("lead"), LONG), { position: { x: 4, y: 4 } });
    expect(navigate).toHaveBeenCalled();
  });

  it.each([
    ["原地松开", 0],
    ["往下拖再松开", 50],
  ] as const)("列表滚到底时双击箭头，第二下%s，不落到别的行上", async (_name, dy) => {
    using stack = new DisposableStack();
    const specs: Spec[] = [
      ...Array.from({ length: 14 }, (_, index) => ({ id: `s${index}`, day: 20 - index })),
      { id: "lead", day: 2 },
      ...Array.from({ length: 6 }, (_, index) => ({
        id: `c${index}`,
        day: 2,
        researchOf: "lead",
      })),
    ];
    const threads = specs.map((spec) => shell(spec));
    const write = allowDrag(stack, threads);
    const shown = await renderSidebar(stack, { threads });
    await using _shown = shown.screen;
    const navigate = vi.spyOn(shown.screen.router!, "navigate").mockResolvedValue(undefined);
    const frame = frameOf(shown.screen.container);
    const row = shown.row("lead");
    const toggle = toggleOf(row);
    // 滚到底；行画出来之后内容还会变高，多滚几次直到停住。
    await vi.waitFor(() => {
      toggle.scrollIntoView({ block: "center" });
      let scroller = row.parentElement!;
      while (scroller.scrollHeight <= scroller.clientHeight + 4) scroller = scroller.parentElement!;
      const before = scroller.scrollTop;
      scroller.scrollTop = scroller.scrollHeight;
      expect(scroller.scrollTop - before).toBeLessThan(1);
    });
    const top = rect(toggle).top;
    const [x, y] = centerOf(toggle);
    if (dy === 0) {
      await userEvent.dblClick(frame, atPoint(frame, x, y));
    } else {
      await userEvent.click(frame, atPoint(frame, x, y));
      await userEvent.dragAndDrop(frame, frame, {
        sourcePosition: atPoint(frame, x, y).position,
        targetPosition: atPoint(frame, x, y + dy).position,
        steps: 6,
      });
    }
    // 正向对照：收起后箭头确实离开了原处。
    expect(rect(toggle).top - top).toBeGreaterThan(24);
    expect(navigate).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(shown.screen.container.querySelector("[data-thread-item] input")).toBeNull();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    // 紧接着的一次独立单击照常生效。
    await userEvent.click(frame, atPoint(frame, x, y));
    expect(navigate).toHaveBeenCalled();
  });

  it("箭头没离开原处时，点完紧挨着它就能拖动主会话", async () => {
    using stack = new DisposableStack();
    const threads = [
      shell({ id: "lead", day: 5 }),
      shell({ id: "ask", day: 5, researchOf: "lead" }),
      shell({ id: "s1", day: 4 }),
      shell({ id: "s2", day: 3 }),
    ];
    const write = allowDrag(stack, threads);
    const shown = await renderSidebar(stack, { threads });
    await using _shown = shown.screen;
    const frame = frameOf(shown.screen.container);
    const toggle = toggleOf(shown.row("lead"));
    const { right } = rect(toggle);
    const y = centerOf(toggle)[1];
    await userEvent.click(frame, atPoint(frame, right - 2, y));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await userEvent.dragAndDrop(frame, frame, {
      sourcePosition: atPoint(frame, right + 2, y).position,
      targetPosition: atPoint(frame, right + 2, y + 90).position,
      steps: 6,
    });
    await vi.waitFor(() => expect(write).toHaveBeenCalled());
  });

  it("收起后条数和最要紧的状态是行尾不可点的内容，悬停和按住 ⌘ 时让位", async () => {
    using stack = new DisposableStack();
    const threads = childThreads({ ask: "input", build: "running" });
    allowDrag(stack, threads);
    const shown = await renderSidebar(stack, { threads, collapsedChildren: ["lead", "main"] });
    await using _shown = shown.screen;
    const container = shown.screen.container;
    for (const id of ["lead", "main"]) {
      const row = shown.row(id);
      const toggle = toggleOf(row);
      const summary = summaryOf(row)!;
      expect(childRowsOf(row)).toHaveLength(0);
      expect(toggle.textContent).toBe("");
      expect(summary.textContent).toBe(id === "lead" ? "2" : "1");
      expect(summary.getAttribute("aria-hidden")).toBe("true");
      await unhover(container);
      await vi.waitFor(() => expect(isShown(summary, row)).toBe(true));
      // 只是文字和图标：指针落在上面时，能接住点击的只有主会话行。
      expect(summary.querySelector("button, a, [role=button]")).toBeNull();
      expect(summary.closest("button, a, [role=button]")).toBe(surfaceOf(row));
      await userEvent.hover(surfaceOf(row));
      await vi.waitFor(() => expect(isShown(summary, row), `${id} hover`).toBe(false));
      await unhover(container);
      await withModifier(() =>
        vi.waitFor(() => expect(isShown(summary, row), `${id} mod`).toBe(false)),
      );
    }
    const row = shown.row("lead");
    const toggle = toggleOf(row);
    expect(toggle.getAttribute("aria-label")).toBe(
      `Child threads of ${LONG}: 2, child thread status: Input`,
    );
    expect(summaryOf(row)!.querySelector("svg")).not.toBeNull();
    await shown.update(childThreads({ build: "running" }));
    expect(toggle.getAttribute("aria-label")).toContain("child thread status: Working");
    await shown.update(childThreads());
    expect(toggle.getAttribute("aria-label")).toBe(`Child threads of ${LONG}: 2`);
    expect(summaryOf(row)!.querySelector("svg")).toBeNull();
    await userEvent.click(toggle);
    expect(summaryOf(row)).toBeNull();
  });

  it("收起时正在看的子会话仍然列着", async () => {
    using stack = new DisposableStack();
    const shown = await renderSidebar(stack, {
      threads: childThreads(),
      collapsedChildren: ["lead"],
      route: "build",
    });
    await using _shown = shown.screen;
    expect(childRowsOf(shown.row("lead")).map((child) => child.dataset.sidebarRow)).toEqual([
      "local:build",
    ]);
  });

  it("方向键：主会话行收起展开，上下进出子会话，左键回到主会话", async () => {
    using stack = new DisposableStack();
    const shown = await renderSidebar(stack, { threads: childThreads() });
    await using _shown = shown.screen;
    const navigate = vi.spyOn(shown.screen.router!, "navigate").mockResolvedValue(undefined);
    const row = shown.row("lead");
    const surface = surfaceOf(row);
    const toggle = toggleOf(row);
    const focused = () => (document.activeElement as HTMLElement).dataset.sidebarRow;
    await act(() => surface.focus());
    await userEvent.keyboard("{ArrowRight}");
    expect(focused()).toMatch(/^local:(ask|build)$/);
    await userEvent.keyboard("{ArrowLeft}");
    expect(focused()).toBe("local:lead");
    await userEvent.keyboard("{ArrowLeft}");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(focused()).toBe("local:lead");
    await userEvent.keyboard("{ArrowRight}");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(focused()).toBe("local:lead");
    await userEvent.keyboard("{ArrowDown}");
    expect(focused()).toMatch(/^local:(ask|build)$/);
    await userEvent.keyboard("{ArrowUp}");
    expect(focused()).toBe("local:lead");

    await act(() => toggle.focus());
    expect(document.activeElement).toBe(toggle);
    await userEvent.keyboard("{Enter}");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await userEvent.keyboard(" ");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("子会话行：窄栏与行尾", () => {
  it.each(LAYOUT_NAMES)(
    "208px %s：有草稿、待输入时，悬停和按住 ⌘ 标题开头不比没有子会话时少",
    async (layout) => {
      using stack = new DisposableStack();
      const statuses = { lead: "input", main: "input", ask: "running", note: "running" } as const;
      const threads = childThreads(statuses);
      allowDrag(stack, threads);
      for (const id of ["lead", "main"]) {
        const ref = scopeThreadRef(notes.environmentId, ThreadId.make(id));
        useComposerDraftStore.getState().setPrompt(ref, "draft");
        stack.defer(() => useComposerDraftStore.getState().clearComposerContent(ref));
      }
      const shown = await renderSidebar(stack, {
        threads,
        width: 208,
        settings: LAYOUTS[layout],
        collapsedChildren: ["lead", "main"],
      });
      await using _shown = shown.screen;
      const container = shown.screen.container;
      const measure = async () => {
        const widths: Record<string, number> = {};
        for (const [id, title] of MAINS.slice(0, 2)) {
          const row = shown.row(id);
          const name = titleElement(row, title);
          await userEvent.hover(surfaceOf(row), { position: { x: 40, y: 10 } });
          await vi.waitFor(() => expect(shownControls(row).length).toBeGreaterThan(0));
          widths[`${id} hover`] = visibleTitle(row, name);
          await unhover(container);
          await withModifier(async () => {
            await vi.waitFor(() => expect(row.querySelector("[data-jump-hint]")).not.toBeNull());
            const hint = rect(row.querySelector("[data-jump-hint]")!);
            expect(hint.left, `${id} hint`).toBeGreaterThanOrEqual(rect(surfaceOf(row)).left);
            expect(hint.right, `${id} hint`).toBeLessThanOrEqual(rect(surfaceOf(row)).right);
            widths[`${id} mod`] = visibleTitle(row, name);
          });
        }
        return widths;
      };
      const withChildren = await measure();
      // 箭头占排版的行，标题本来就少一个箭头的宽度。
      const advance = (id: string) =>
        surfaceOf(shown.row(id)).dataset.testid === "sidebar-row-card" ? 20 : 0;
      const advances = { lead: advance("lead"), main: advance("main") };
      await shown.update(threads.filter((thread) => !["ask", "build", "note"].includes(thread.id)));
      const without = await measure();
      for (const [key, width] of Object.entries(without)) {
        const id = key.split(" ")[0] as keyof typeof advances;
        expect(withChildren[key], `${key} at least a few letters`).toBeGreaterThanOrEqual(12);
        expect(withChildren[key], key).toBeGreaterThanOrEqual(
          Math.min(width - advances[id], 1000) - 0.5,
        );
      }
    },
  );

  it.each([
    ["7m", "2026-12-11T10:07:00.000Z"],
    ["8h19m", "2026-12-11T18:19:00.000Z"],
    ["10h29m", "2026-12-11T20:29:00.000Z"],
  ] as const)("208px 固定目录关、主会话工作中 %s：时长不裁，按钮不挡箭头", async (_, now) => {
    using stack = new DisposableStack();
    vi.setSystemTime(now);
    stack.defer(() => void vi.useRealTimers());
    const started = "2026-12-11T10:00:00.000Z";
    const threads = CHILD_SPECS.map((spec) =>
      shell(spec, spec.id === "main" || spec.id === "note" ? "running" : "idle", started),
    );
    const write = allowDrag(stack, threads);
    const ref = scopeThreadRef(notes.environmentId, ThreadId.make("main"));
    useComposerDraftStore.getState().setPrompt(ref, "draft");
    stack.defer(() => useComposerDraftStore.getState().clearComposerContent(ref));
    const shown = await renderSidebar(stack, { threads, width: 208, off: ["fixedTree"] });
    await using _shown = shown.screen;
    const navigate = vi.spyOn(shown.screen.router!, "navigate").mockResolvedValue(undefined);
    const container = shown.screen.container;
    const folded = '[data-sidebar-row*="working"][aria-expanded=false]';
    for (const header of container.querySelectorAll<HTMLElement>(folded)) {
      await act(() => header.click());
    }
    const row = shown.row("main");
    expect(row.dataset.sidebarSection).toBe("working");
    const duration = () =>
      [...surfaceOf(row).querySelectorAll<HTMLElement>("span[aria-hidden].text-xs")].find((span) =>
        /\d+[smh]/.test(span.textContent),
      )!;
    const right = () => rect(duration()).right - rect(surfaceOf(row)).right;
    await shown.update(threads.filter((thread) => thread.id !== "note"));
    await unhover(container);
    const without = right();
    expect(without, "inside row").toBeLessThan(0);
    await shown.update(threads);
    for (const state of ["expanded", "collapsed", "expanded again"]) {
      await unhover(container);
      expect(right(), `${state} duration`).toBeCloseTo(without, 0);
      if (state !== "expanded again") await userEvent.click(toggleOf(row));
    }
    const toggle = toggleOf(row);
    await userEvent.hover(surfaceOf(row), { position: { x: 80, y: 12 } });
    await vi.waitFor(() => expect(shownControls(row).length).toBeGreaterThan(0));
    for (const button of shownControls(row)) {
      expect(overlaps(rect(button), rect(toggle)), button.ariaLabel!).toBe(false);
    }
    const box = rect(toggle);
    const frame = frameOf(container);
    for (const x of [box.left + 1, centerOf(toggle)[0], box.right - 1]) {
      const before = toggle.getAttribute("aria-expanded");
      await userEvent.click(frame, atPoint(frame, x, centerOf(toggle)[1]));
      expect(toggle.getAttribute("aria-expanded")).not.toBe(before);
      expect(document.querySelector('[role="menu"]')).toBeNull();
    }
    expect(write).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each(["卡片与分组行", "单行", "多行"] as const)(
    "%s：非卡片行改名时悬停按钮不出现、标题框不渐隐",
    async (layout) => {
      using stack = new DisposableStack();
      const threads = childThreads({ main: "input", kept: "input" });
      allowDrag(stack, threads);
      const shown = await renderSidebar(stack, { threads, width: 208, settings: LAYOUTS[layout] });
      await using _shown = shown.screen;
      for (const id of ["main", "kept"]) {
        const row = shown.row(id);
        await startRename(row);
        const input = row.querySelector("input")!;
        await userEvent.hover(surfaceOf(row), { position: { x: 4, y: 4 } });
        expect(shownControls(row), id).toHaveLength(0);
        for (let at: HTMLElement | null = input; at && at !== row; at = at.parentElement) {
          expect(getComputedStyle(at).maskImage, id).toBe("none");
        }
        const box = rect(input);
        for (const x of [box.left + 3, box.left + box.width / 2, box.right - 3]) {
          expect(document.elementFromPoint(x, box.top + box.height / 2), id).toBe(input);
        }
        await userEvent.keyboard("{Escape}");
        await vi.waitFor(() => expect(row.querySelector("input")).toBeNull());
      }
    },
  );

  it("已搞定的单行：箭头在标题左边，取消搞定按钮不挨着它", async () => {
    using stack = new DisposableStack();
    const settled = { settledOverride: "settled", settledAt: at(9) };
    const threads = [
      shell({ id: "done", day: 8, title: LONG, extra: settled }),
      shell({ id: "done-a", day: 7, researchOf: "done", extra: settled }),
    ];
    allowDrag(stack, threads);
    const shown = await renderSidebar(stack, { threads, width: 208 });
    await using _shown = shown.screen;
    const shelf = shown.screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:settled"]',
    )!;
    if (shelf.getAttribute("aria-expanded") === "false") await act(() => shelf.click());
    const row = shown.row("done");
    expect(surfaceOf(row).dataset.testid).toBe("sidebar-row-slim");
    const toggle = toggleOf(row);
    await userEvent.hover(shelf);
    const before = [rect(toggle).left, rect(toggle).width];
    expect(rect(toggle).right).toBeLessThanOrEqual(rect(titleElement(row, LONG)).left);
    await userEvent.hover(surfaceOf(row));
    await vi.waitFor(() => expect(shownControls(row).length).toBeGreaterThan(0));
    expect([rect(toggle).left, rect(toggle).width]).toEqual(before);
    for (const button of shownControls(row)) {
      expect(overlaps(rect(button), rect(toggle))).toBe(false);
    }
  });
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
      shell({ id: "nested", day: 2, researchOf: "in-beta" }, "approval"),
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

it("组过滤待处理数：已搞定的研究子会话不计入", async () => {
  using stack = new DisposableStack();
  const threads = [
    shell({ id: "outside", day: 5 }),
    shell({ id: "main", day: 4, group: { id: "work", name: "Work" } }),
    shell(
      {
        id: "finished",
        day: 3,
        researchOf: "main",
        extra: { settledOverride: "settled", settledAt: at(4) },
      },
      "approval",
    ),
  ];
  const shown = await renderSidebar(stack, { threads });
  await using _shown = shown.screen;
  await page.elementLocator(shown.heading("work")).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Hide this group" }).click();
  expect(shown.screen.container.querySelector("[data-sidebar-filter-pending]")).toBeNull();
});
