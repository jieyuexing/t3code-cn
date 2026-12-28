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
  },
) {
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, ...input.settings });
  stack.use(
    memoryLocalStorage(realUseLocalStorage, {
      [OFF_KEY]: input.off ?? [],
      "t3code:sidebar:collapsed-groups": input.collapsedGroups ?? [],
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
      ["hand", "main", "Thread main"],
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

// fork：子会话直接列在主会话行下面，收起箭头在主会话行上（用户 12-28）。
const CHILD_SPECS: Spec[] = [
  { id: "lead", day: 8, title: LONG },
  { id: "ask", day: 8, researchOf: "lead" },
  { id: "build", day: 7, researchOf: "lead" },
  { id: "main", day: 6, group: handheld, title: `${LONG} 3` },
  { id: "note", day: 6, researchOf: "main" },
  { id: "kept", day: 5, group: handheld },
];
const childThreads = (statuses: Record<string, Status> = {}) =>
  CHILD_SPECS.map((spec) => shell(spec, statuses[spec.id] ?? "idle"));

const LAYOUTS = {
  卡片与分组行: {},
  单行: { boringSidebarEnabled: true, boringSidebarMultilineRows: false },
  多行: { boringSidebarEnabled: true, boringSidebarMultilineRows: true },
  标题在首行的卡片: {
    sidebarRowLayout: { top: ["title", "spacer", "time"], middle: ["projectName"] },
  },
} as const;

const surfaceOf = (row: HTMLElement) => row.querySelector<HTMLElement>("[data-sidebar-row]")!;
const toggleOf = (row: HTMLElement) =>
  row.querySelector<HTMLButtonElement>("[data-research-toggle]")!;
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
/** 悬停时浮出来、真正看得见的按钮。 */
const shownControls = (row: HTMLElement) =>
  [...surfaceOf(row).querySelectorAll<HTMLButtonElement>("button")].filter((button) => {
    if (button.hasAttribute("data-research-toggle")) return false;
    if (getComputedStyle(button).visibility === "hidden") return false;
    for (let at: HTMLElement | null = button; at && at !== row; at = at.parentElement) {
      if (getComputedStyle(at).opacity === "0") return false;
    }
    return true;
  });
const isTopmost = (element: HTMLElement) => {
  const box = rect(element);
  return element.contains(
    document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2),
  );
};

describe("子会话行", () => {
  it.each([
    ["卡片与分组行", "开"],
    ["卡片与分组行", "关"],
    ["单行", "开"],
    ["单行", "关"],
    ["多行", "开"],
    ["多行", "关"],
  ] as const)("%s、固定目录%s：没有标题行，竖线从主会话行连到最后一条", async (layout, fixed) => {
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
    for (const id of ["lead", "main"]) {
      const row = shown.row(id);
      const children = childRowsOf(row);
      expect(children).toHaveLength(id === "lead" ? 2 : 1);
      const list = children[0]!.parentElement!;
      await vi.waitFor(() => expect(rect(list).height).toBeGreaterThan(20));
      expect(parseFloat(getComputedStyle(list).borderInlineStartWidth)).toBeGreaterThan(0);
      expect(rect(list).top - rect(surfaceOf(row)).bottom, `${id} line top`).toBeCloseTo(0, 0);
      expect(rect(children[0]!).top - rect(surfaceOf(row)).bottom, `${id} gap`).toBeLessThan(1.5);
      expect(rect(list).bottom).toBeGreaterThanOrEqual(rect(children.at(-1)!).bottom);
      for (const child of children) expect(child.dataset.sidebarParent).toBe(`local:${id}`);
    }
  });

  it.each(
    (Object.keys(LAYOUTS) as (keyof typeof LAYOUTS)[]).flatMap((layout) => [
      ...(["light", "dark"] as const).flatMap((theme) =>
        [288, 208].map((width) => [layout, theme, width, "开"] as const),
      ),
      [layout, "light", 208, "关"] as const,
    ]),
  )("%s %s %ipx 固定目录%s：箭头常显，悬停不跳、不遮挡", async (layout, theme, width, fixed) => {
    using stack = new DisposableStack();
    document.documentElement.classList.toggle("dark", theme === "dark");
    stack.defer(() => document.documentElement.classList.remove("dark"));
    const threads = childThreads({ lead: "input", main: "input" });
    allowDrag(stack, threads);
    const shown = await renderSidebar(stack, {
      threads,
      width,
      settings: LAYOUTS[layout],
      off: fixed === "开" ? [] : ["fixedTree"],
    });
    await using _shown = shown.screen;
    await userEvent.unhover(shown.screen.container);
    for (const [id, title] of [
      ["lead", LONG],
      ["main", `${LONG} 3`],
    ] as const) {
      for (const collapsed of [false, true]) {
        const row = shown.row(id);
        const surface = surfaceOf(row);
        const toggle = toggleOf(row);
        if (collapsed) await userEvent.click(toggle);
        expect(toggle.getAttribute("aria-expanded")).toBe(String(!collapsed));
        await userEvent.hover(shown.screen.container.querySelector("[data-testid=frame]")!, {
          position: { x: 4, y: 850 },
        });
        const name = titleElement(row, title);
        await vi.waitFor(() => expect(rect(toggle).width).toBeGreaterThan(0));
        const measure = () => ({
          surface: rect(surface).height,
          title: rect(name).width,
          toggle: [rect(toggle).left, rect(toggle).top].map(Math.round),
        });
        const before = measure();
        const onTitleLine = () => {
          const box = rect(toggle);
          const text = rect(name);
          expect(box.top + box.height / 2, `${id} on title line`).toBeGreaterThan(text.top);
          expect(box.top + box.height / 2, `${id} on title line`).toBeLessThan(text.bottom);
          expect(box.left, `${id} right of title`).toBeGreaterThanOrEqual(text.right - 0.5);
          expect(box.right).toBeLessThanOrEqual(rect(surface).right);
        };
        onTitleLine();
        // 和状态同在一行时（单行、分组行、首行放标题的卡片），状态在箭头右边，悬停时照常显示。
        const card = surface.dataset.testid === "sidebar-row-card";
        const status = toggle.nextElementSibling as HTMLElement | null;
        const inSlot = !card || layout === "标题在首行的卡片";
        if (inSlot) {
          // 卡片的时间和状态可以排在标题那一行，状态槽是空的。
          if (!card) expect(status!.querySelector("svg"), `${id} status icon`).not.toBeNull();
          expect(rect(toggle).right, `${id} status`).toBeLessThanOrEqual(rect(status!).left + 0.5);
        }
        await userEvent.hover(toggle);
        const after = measure();
        expect(after.surface, `${id} height`).toBe(before.surface);
        expect(after, `${id} hover`).toEqual(before);
        await vi.waitFor(() => expect(shownControls(row).length, id).toBeGreaterThan(0));
        for (const button of shownControls(row)) {
          expect(overlaps(rect(button), rect(toggle)), `${id} controls`).toBe(false);
        }
        expect(isTopmost(toggle), `${id} covered`).toBe(true);
        if (inSlot) expect(getComputedStyle(status!).opacity, `${id} status`).toBe("1");
        if (collapsed) await userEvent.click(toggle);
      }
    }
  });

  it("没有子会话的行没有任何变化", async () => {
    using stack = new DisposableStack();
    const shown = await renderSidebar(stack, { threads: childThreads() });
    await using _shown = shown.screen;
    expect(toggleOf(shown.row("kept"))).toBeNull();
    expect(childRowsOf(shown.row("kept"))).toHaveLength(0);
  });

  it("点箭头只收起展开：不打开会话、不拖动、不改名", async () => {
    using stack = new DisposableStack();
    const threads = childThreads();
    allowDrag(stack, threads);
    const shown = await renderSidebar(stack, { threads });
    await using _shown = shown.screen;
    const navigate = vi.spyOn(shown.screen.router!, "navigate").mockResolvedValue(undefined);
    const row = shown.row("lead");
    const toggle = toggleOf(row);
    expect(toggle.getAttribute("aria-label")).toBe(`Child threads of ${LONG}`);

    await userEvent.click(toggle);
    expect(childRowsOf(row)).toHaveLength(0);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(toggle);
    expect(childRowsOf(row)).toHaveLength(2);
    await userEvent.dblClick(toggle);
    expect(row.querySelector("input")).toBeNull();
    expect(navigate).not.toHaveBeenCalled();

    const box = rect(toggle);
    const pointer = (type: string, y: number, buttons: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerId: 1,
        button: 0,
        buttons,
        clientX: box.left + 4,
        clientY: box.top + y,
      });
    await act(() => {
      toggle.dispatchEvent(pointer("pointerdown", 4, 1));
    });
    for (const y of [16, 30, 44]) {
      await act(() => {
        document.dispatchEvent(pointer("pointermove", y, 1));
      });
    }
    expect(row.style.transform).toBe("");
    await act(() => {
      document.dispatchEvent(pointer("pointerup", 44, 0));
    });

    // 正向对照：点主会话行本身确实会打开会话。
    await userEvent.click(titleElement(row, LONG));
    expect(navigate).toHaveBeenCalled();
  });

  it("收起后显示条数和最要紧的子会话状态，已收起的保持收起，正在看的那条保留", async () => {
    using stack = new DisposableStack();
    const shown = await renderSidebar(stack, {
      threads: childThreads({ ask: "input", build: "running" }),
      collapsedChildren: ["lead"],
    });
    await using _shown = shown.screen;
    const row = shown.row("lead");
    const toggle = toggleOf(row);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(childRowsOf(row)).toHaveLength(0);
    expect(toggle.textContent).toBe("2");
    expect(toggle.getAttribute("aria-label")).toBe(
      `Child threads of ${LONG}: 2, child thread status: Input`,
    );
    // 一个箭头加一个状态图标。
    expect(toggle.querySelectorAll("svg")).toHaveLength(2);
    await shown.update(childThreads({ build: "running" }));
    expect(toggle.getAttribute("aria-label")).toContain("child thread status: Working");
    await shown.update(childThreads());
    expect(toggle.getAttribute("aria-label")).toBe(`Child threads of ${LONG}: 2`);
    expect(toggle.querySelectorAll("svg")).toHaveLength(1);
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

describe("子会话行：其他状态下的行尾", () => {
  it.each([288, 208])("已搞定的单行 %ipx：箭头不被取消搞定按钮盖住", async (width) => {
    using stack = new DisposableStack();
    const settled = { settledOverride: "settled", settledAt: at(9) };
    const threads = [
      shell({ id: "done", day: 8, title: LONG, extra: settled }),
      shell({ id: "done-a", day: 7, researchOf: "done", extra: settled }),
    ];
    allowDrag(stack, threads);
    const shown = await renderSidebar(stack, { threads, width });
    await using _shown = shown.screen;
    const shelf = shown.screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:settled"]',
    )!;
    if (shelf.getAttribute("aria-expanded") === "false") await act(() => shelf.click());
    const row = shown.row("done");
    const surface = surfaceOf(row);
    expect(surface.dataset.testid).toBe("sidebar-row-slim");
    const toggle = toggleOf(row);
    const name = titleElement(row, LONG);
    await userEvent.hover(shelf);
    const measure = () => [rect(surface).height, rect(name).width, rect(toggle).left];
    const before = measure();
    await userEvent.hover(toggle);
    expect(measure()).toEqual(before);
    await vi.waitFor(() => expect(shownControls(row).length).toBeGreaterThan(0));
    for (const button of shownControls(row)) {
      expect(overlaps(rect(button), rect(toggle))).toBe(false);
    }
    expect(isTopmost(toggle)).toBe(true);
  });

  it("按住 ⌘ 出现跳转提示时，箭头还在原处", async () => {
    using stack = new DisposableStack();
    const threads = childThreads({ main: "input" });
    allowDrag(stack, threads);
    const shown = await renderSidebar(stack, { threads });
    await using _shown = shown.screen;
    const row = shown.row("main");
    const toggle = toggleOf(row);
    const name = titleElement(row, `${LONG} 3`);
    const measure = () => [rect(name).width, rect(toggle).left];
    const before = measure();
    const modifier = /mac/i.test(navigator.platform) ? "Meta" : "Control";
    await userEvent.keyboard(`{${modifier}>}`);
    try {
      await vi.waitFor(() => expect(row.querySelector("[data-jump-hint]")).not.toBeNull());
      expect(getComputedStyle(toggle).visibility).toBe("visible");
      expect(isTopmost(toggle)).toBe(true);
      const hint = row.querySelector("[data-jump-hint]")!;
      expect(overlaps(rect(hint), rect(toggle))).toBe(false);
      // 提示比状态图标宽，标题会为它让位，和没有子会话的行一样。
      expect(measure()[1]).toBeLessThanOrEqual(before[1]!);
    } finally {
      await userEvent.keyboard(`{/${modifier}}`);
    }
  });

  it("键盘停在行尾按钮上时，按钮不盖住箭头", async () => {
    using stack = new DisposableStack();
    const threads = childThreads({ main: "input" });
    allowDrag(stack, threads);
    const shown = await renderSidebar(stack, { threads });
    await using _shown = shown.screen;
    const row = shown.row("main");
    const toggle = toggleOf(row);
    await act(() => toggle.focus());
    await userEvent.tab();
    const focused = document.activeElement as HTMLButtonElement;
    expect(row.contains(focused) && focused !== toggle).toBe(true);
    await vi.waitFor(() => expect(shownControls(row)).toContain(focused));
    for (const button of shownControls(row)) {
      expect(overlaps(rect(button), rect(toggle))).toBe(false);
    }
  });
});

/** 视口坐标上的真实鼠标操作。点在不动的外框上，行内控件换了位置也照样打在原处。 */
const atPoint = (frame: HTMLElement, x: number, y: number) => ({
  position: { x: x - rect(frame).left, y: y - rect(frame).top },
});
const centerOf = (element: Element) => {
  const box = rect(element);
  return [box.left + box.width / 2, box.top + box.height / 2] as const;
};
const frameOf = (container: HTMLElement) =>
  container.querySelector<HTMLElement>("[data-testid=frame]")!;

/** 悬停时标题开头还看得清，按钮只压在淡出的那段上。 */
function expectReadableUnderControls(row: HTMLElement, name: HTMLElement, label: string) {
  let masked: HTMLElement = name;
  while (masked !== surfaceOf(row) && getComputedStyle(masked).maskImage === "none") {
    masked = masked.parentElement!;
  }
  const stops = /rgba\(0, 0, 0, 0\) ([\d.]+)px, rgb\(0, 0, 0\) ([\d.]+)px/.exec(
    getComputedStyle(masked).maskImage,
  );
  const [transparent, opaque] = stops ? [Number(stops[1]), Number(stops[2])] : [0, 0];
  const text = rect(name);
  const visibleRight = Math.min(text.right, rect(masked).right - transparent);
  expect(visibleRight - text.left, `${label} readable`).toBeGreaterThanOrEqual(12);
  for (const button of shownControls(row)) {
    const box = rect(button);
    if (!overlaps(box, text)) continue;
    expect(box.left, `${label} ${button.ariaLabel} on solid text`).toBeGreaterThanOrEqual(
      rect(masked).right - opaque - 0.5,
    );
  }
}

describe("子会话行：双击、改名与窄栏", () => {
  it.each(Object.keys(LAYOUTS) as (keyof typeof LAYOUTS)[])(
    "%s：双击箭头不会打开、改名、搞定或稍后处理，下一次单击照常",
    async (layout) => {
      using stack = new DisposableStack();
      const threads = childThreads({ lead: "input", main: "input", ask: "running" });
      const write = allowDrag(stack, threads);
      const shown = await renderSidebar(stack, {
        threads,
        settings: LAYOUTS[layout],
        width: 208,
      });
      await using _shown = shown.screen;
      const navigate = vi.spyOn(shown.screen.router!, "navigate").mockResolvedValue(undefined);
      const frame = frameOf(shown.screen.container);
      const leaks: string[] = [];
      for (const [id, title] of [
        ["lead", LONG],
        ["main", `${LONG} 3`],
      ] as const) {
        for (const expanded of ["true", "false"]) {
          for (const at of ["left", "center", "right"]) {
            const row = shown.row(id);
            const toggle = toggleOf(row);
            if (toggle.getAttribute("aria-expanded") !== expanded) await userEvent.click(toggle);
            await userEvent.hover(toggle);
            const box = rect(toggle);
            const x = { left: box.left + 2, center: centerOf(toggle)[0], right: box.right - 2 }[
              at
            ]!;
            navigate.mockClear();
            write.mockClear();
            await userEvent.dblClick(frame, atPoint(frame, x, centerOf(toggle)[1]));
            const found = [
              navigate.mock.calls.length > 0 && "打开",
              write.mock.calls.length > 0 && "写操作",
              row.querySelector("input") !== null && "改名",
              document.querySelector('[role="menu"]') !== null && "菜单",
            ].filter(Boolean);
            const label = `${id} expanded=${expanded} ${at}`;
            if (found.length > 0) leaks.push(`${label}: ${found.join("、")}`);
            if (row.querySelector("input") || document.querySelector('[role="menu"]')) {
              await userEvent.keyboard("{Escape}");
              await vi.waitFor(() =>
                expect(document.querySelector('[role="menu"], [data-base-ui-inert]')).toBeNull(),
              );
            }
            // 紧接着的一次独立单击照常生效。
            navigate.mockClear();
            const text = rect(titleElement(row, title));
            await userEvent.click(frame, atPoint(frame, text.left + 4, text.top + text.height / 2));
            if (navigate.mock.calls.length === 0) leaks.push(`${label}: 下一次单击无效`);
          }
        }
      }
      expect(leaks).toEqual([]);
    },
  );

  it.each([288, 208])(
    "标题在首行的卡片 %ipx：悬停、聚焦按钮、打开稍后处理菜单时箭头和标题不动",
    async (width) => {
      using stack = new DisposableStack();
      // `solo` 是没有子会话的卡片（分组里的 `kept` 是分组行）。
      const threads = [...childThreads({ lead: "input" }), shell({ id: "solo", day: 4 })];
      allowDrag(stack, threads);
      const shown = await renderSidebar(stack, {
        threads,
        width,
        settings: LAYOUTS.标题在首行的卡片,
      });
      await using _shown = shown.screen;
      const frame = frameOf(shown.screen.container);
      const row = shown.row("lead");
      const toggle = toggleOf(row);
      const name = titleElement(row, LONG);
      const measure = () => [rect(toggle).left, rect(toggle).top, rect(name).width];
      await userEvent.hover(frame, { position: { x: 4, y: 850 } });
      const before = measure();
      const check = async (label: string) => {
        await vi.waitFor(() => expect(shownControls(row).length, label).toBeGreaterThan(1));
        expect(measure(), label).toEqual(before);
        for (const button of shownControls(row)) {
          expect(overlaps(rect(button), rect(toggle)), `${label} overlap`).toBe(false);
        }
        // 打开菜单时整页盖着菜单的遮罩层，只能看有没有压到按钮。
        if (label !== "menu") expect(isTopmost(toggle), `${label} covered`).toBe(true);
        expectReadableUnderControls(row, name, label);
      };

      await userEvent.hover(frame, atPoint(frame, ...centerOf(name)));
      await check("hover");
      await userEvent.hover(frame, { position: { x: 4, y: 850 } });
      await act(() => toggle.focus());
      await userEvent.tab();
      expect(row.contains(document.activeElement) && document.activeElement !== toggle).toBe(true);
      await check("focus");
      await userEvent.keyboard("{Enter}");
      await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
      await check("menu");
      await userEvent.keyboard("{Escape}");
      // 没有子会话的卡片保持原样：「搞定」带文字。
      const solo = shown.row("solo");
      expect(surfaceOf(solo).dataset.testid).toBe("sidebar-row-card");
      await userEvent.hover(surfaceOf(solo));
      expect(solo.querySelector('[aria-label="Settle thread"]')!.textContent).toBe("Settle");
    },
  );

  it("标题在首行的卡片带未发送草稿：三个按钮下标题开头仍可读", async () => {
    using stack = new DisposableStack();
    const threads = childThreads();
    allowDrag(stack, threads);
    const ref = scopeThreadRef(notes.environmentId, ThreadId.make("lead"));
    useComposerDraftStore.getState().setPrompt(ref, "draft");
    stack.defer(() => useComposerDraftStore.getState().clearComposerContent(ref));
    const shown = await renderSidebar(stack, {
      threads,
      width: 208,
      settings: LAYOUTS.标题在首行的卡片,
    });
    await using _shown = shown.screen;
    const row = shown.row("lead");
    const name = titleElement(row, LONG);
    await userEvent.hover(surfaceOf(row));
    await vi.waitFor(() => expect(shownControls(row)).toHaveLength(3));
    for (const button of shownControls(row)) {
      expect(overlaps(rect(button), rect(toggleOf(row)))).toBe(false);
    }
    expectReadableUnderControls(row, name, "draft");
  });

  it.each(["单行", "多行", "标题在首行的卡片"] as const)(
    "%s：改名时悬停按钮不出现，点得到整个输入框",
    async (layout) => {
      using stack = new DisposableStack();
      const threads = childThreads({ lead: "input", main: "input" });
      allowDrag(stack, threads);
      const shown = await renderSidebar(stack, { threads, width: 208, settings: LAYOUTS[layout] });
      await using _shown = shown.screen;
      for (const id of ["lead", "main"]) {
        const row = shown.row(id);
        await userEvent.hover(surfaceOf(row));
        await act(() => surfaceOf(row).focus());
        await userEvent.keyboard("{F2}");
        await vi.waitFor(() => expect(row.querySelector("input")).not.toBeNull());
        const input = row.querySelector("input")!;
        await userEvent.hover(toggleOf(row));
        expect(shownControls(row), id).toHaveLength(0);
        const box = rect(input);
        for (const x of [box.left + 3, box.left + box.width / 2, box.right - 3]) {
          expect(document.elementFromPoint(x, box.top + box.height / 2), id).toBe(input);
        }
        await userEvent.keyboard("{Escape}");
        await vi.waitFor(() => expect(row.querySelector("input")).toBeNull());
      }
    },
  );

  it.each([
    ["已唤醒", "2026-12-10T10:00:00.000Z"],
    ["稍后处理", "2099-01-01T00:00:00.000Z"],
  ] as const)("208px %s的行：标题开头可读", async (kind, snoozedUntil) => {
    using stack = new DisposableStack();
    const threads = [
      shell({
        id: "lead",
        day: 8,
        title: LONG,
        extra: { snoozedAt: at(5), snoozedUntil, lastVisitedAt: at(2) },
      }),
      // 主会话在稍后处理里时，只有已搞定的子会话还跟着它。
      shell({
        id: "ask",
        day: 7,
        researchOf: "lead",
        extra: { settledOverride: "settled", settledAt: at(9) },
      }),
      shell({ id: "kept", day: 5 }),
    ];
    allowDrag(stack, threads);
    const shown = await renderSidebar(stack, {
      threads,
      width: 208,
      settings: LAYOUTS.单行,
      collapsedChildren: ["lead"],
    });
    await using _shown = shown.screen;
    const shelf = shown.screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:snoozed"]',
    );
    if (shelf?.getAttribute("aria-expanded") === "false") await act(() => shelf.click());
    const row = shown.row("lead");
    const toggle = toggleOf(row);
    const name = titleElement(row, LONG);
    await userEvent.hover(frameOf(shown.screen.container), { position: { x: 4, y: 850 } });
    const before = [rect(toggle).left, rect(name).width];
    await userEvent.hover(surfaceOf(row));
    await vi.waitFor(() => expect(shownControls(row).length).toBeGreaterThan(0));
    expect([rect(toggle).left, rect(name).width]).toEqual(before);
    // 「已唤醒」的按钮本来就占着位置，什么都没盖住。
    if (kind === "已唤醒") expect(getComputedStyle(name).maskImage).toBe("none");
    expectReadableUnderControls(row, name, kind);
  });

  it.each([288, 208])("固定目录关、主会话在工作中分区 %ipx：悬停按钮不压标题", async (width) => {
    using stack = new DisposableStack();
    // 跑了十个多小时，时长文字接近实际会见到的最宽。
    vi.setSystemTime("2026-12-11T20:30:00.000Z");
    stack.defer(() => void vi.useRealTimers());
    const started = "2026-12-11T10:00:00.000Z";
    const threads = CHILD_SPECS.map((spec) =>
      shell(spec, spec.id === "main" || spec.id === "note" ? "running" : "idle", started),
    );
    allowDrag(stack, threads);
    const shown = await renderSidebar(stack, { threads, width, off: ["fixedTree"] });
    await using _shown = shown.screen;
    const folded = '[data-sidebar-row*="working"][aria-expanded=false]';
    for (const header of shown.screen.container.querySelectorAll<HTMLElement>(folded)) {
      await act(() => header.click());
    }
    const row = shown.row("main");
    expect(row.dataset.sidebarSection).toBe("working");
    const toggle = toggleOf(row);
    const name = titleElement(row, `${LONG} 3`);
    for (const collapsed of [false, true]) {
      if (collapsed) await userEvent.click(toggle);
      await userEvent.hover(frameOf(shown.screen.container), { position: { x: 4, y: 850 } });
      const before = [rect(toggle).left, rect(name).width];
      await userEvent.hover(surfaceOf(row));
      await vi.waitFor(() => expect(shownControls(row).length).toBeGreaterThan(0));
      expect([rect(toggle).left, rect(name).width]).toEqual(before);
      expect(rect(name).width).toBeGreaterThan(20);
      expect(getComputedStyle(name).maskImage).toBe("none");
      for (const button of shownControls(row)) {
        expect(rect(button).right, "inside row").toBeLessThanOrEqual(rect(surfaceOf(row)).right);
        expect(Math.abs(centerOf(button)[1] - centerOf(name)[1]), "on title line").toBeLessThan(3);
        expect(overlaps(rect(button), rect(name)), "title").toBe(false);
        expect(overlaps(rect(button), rect(toggle)), "toggle").toBe(false);
      }
    }
  });

  it("时间排在标题前面时，箭头仍在标题右边", async () => {
    using stack = new DisposableStack();
    const shown = await renderSidebar(stack, {
      threads: childThreads(),
      settings: { sidebarRowLayout: { top: ["projectName"], middle: ["time", "title"] } },
    });
    await using _shown = shown.screen;
    const row = shown.row("lead");
    expect(rect(toggleOf(row)).left).toBeGreaterThanOrEqual(
      rect(titleElement(row, LONG)).right - 0.5,
    );
  });
});
