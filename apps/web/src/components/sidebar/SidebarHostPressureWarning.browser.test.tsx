import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CALM_HOST_PRESSURE, type HostPressure } from "@t3tools/contracts/resourceTelemetry";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { makeThreadFixture } from "../../test-fixtures";
import { SidebarMenu, SidebarProvider } from "../ui/sidebar";
import { SidebarHostPressureWarning } from "./SidebarHostPressureWarning";

type Machine = {
  readonly environment: {
    readonly label: string;
    readonly capabilities: { readonly threadHandoffBlocked?: boolean };
  };
  hostPressure: HostPressure;
};
const sampledAt = Date.parse("2026-12-12T12:00:00Z");
const state = vi.hoisted(() => ({
  configs: new Map<string, Machine>(),
  disconnected: new Set<string>(),
  denied: new Set<string>(),
  readOnly: new Set<string>(),
  failed: new Set<string>(),
  resources: new Map<string, unknown>(),
  reads: [] as string[],
  shells: [] as EnvironmentThreadShell[],
  presentationsAtom: Symbol("presentationsAtom"),
  hostPressureAtom: Symbol("hostPressureAtom"),
  shell: null as object | null,
  openHandoff: vi.fn(),
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: { presentationsAtom: state.presentationsAtom },
  environmentHostPressureAtom: state.hostPressureAtom,
}));
vi.mock("@effect/atom-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@effect/atom-react")>();
  return {
    ...actual,
    useAtomValue: (atom: unknown, ...rest: ReadonlyArray<unknown>) => {
      if (atom === localEnvironmentIdAtom) return EnvironmentId.make("m3max");
      if (atom === state.presentationsAtom) {
        return new Map(
          [...state.configs.keys()].map((id) => [
            id,
            { connection: { phase: state.disconnected.has(id) ? "offline" : "connected" } },
          ]),
        );
      }
      if (atom === state.hostPressureAtom) {
        return new Map([...state.configs].map(([id, config]) => [id, config.hostPressure]));
      }
      return (actual.useAtomValue as (...args: ReadonlyArray<unknown>) => unknown)(atom, ...rest);
    },
  };
});
vi.mock("../../state/entities", () => ({
  useServerConfigs: () => state.configs,
  useQuietThreadShell: () => state.shell,
  useVisibleThreadShells: (enabled: boolean) => (enabled ? state.shells : []),
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      liveHostResources: ({ environmentId }: { environmentId: string }) => ({ environmentId }),
    },
  } as unknown as typeof actual;
});
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (id: string | null, scope: string) =>
    id !== null &&
    !state.denied.has(id) &&
    (scope !== AuthOrchestrationOperateScope || !state.readOnly.has(id)),
  useEnvironmentScopeDenied: (id: string | null) => id !== null && state.denied.has(id),
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((input: { environmentId: string } | null) => {
    if (input === null) return { data: null, error: null, dataUpdatedAt: 0 };
    const { environmentId } = input;
    state.reads.push(environmentId);
    return {
      data: state.resources.get(environmentId) ?? null,
      error: state.failed.has(environmentId) ? "Timeout" : null,
      dataUpdatedAt: sampledAt,
    };
  }) as never,
}));
vi.mock("../../state/threadHandoff", async () => {
  const { Atom } = await import("effect/reactivity");
  const canMove = Atom.make(true);
  return { canMoveThreadsAtom: () => canMove, openThreadHandoffDialog: state.openHandoff };
});
vi.mock("../chat/useForceStopThread", () => ({
  useForceStopThread: () => ({
    canForceStop: false,
    stoppingThreadId: null,
    forceStopThread: async () => {},
  }),
}));

function setup(
  machines: Record<string, Partial<HostPressure>>,
  disconnected: string[] = [],
  denied: string[] = [],
) {
  state.disconnected = new Set(disconnected);
  state.denied = new Set(denied);
  state.failed.clear();
  state.readOnly.clear();
  state.reads = [];
  state.shells = [];
  state.resources = new Map(
    Object.keys(machines).map((label) => [
      label,
      {
        sampledAt,
        cpuCount: 8,
        cpuUtilization: label === "cups" ? 0.93 : 0.12,
        totalMemoryBytes: 16 * 1024 ** 3,
        availableMemoryBytes: 4 * 1024 ** 3,
        storage: null,
      },
    ]),
  );
  state.configs = new Map(
    Object.entries(machines).map(([label, pressure]) => [
      EnvironmentId.make(label),
      {
        environment: { label, capabilities: { threadHandoffBlocked: true } },
        hostPressure: {
          ...CALM_HOST_PRESSURE,
          heaviestAgents: [
            {
              threadId: ThreadId.make(`${label}-thread`),
              agent: "codex",
              memoryBytes: 6_000_000_000,
              cpuCores: 2,
            },
          ],
          ...pressure,
        },
      },
    ]),
  );
}

const warning = (
  <SidebarMenu>
    <SidebarHostPressureWarning />
  </SidebarMenu>
);

const idleShell = {
  title: "Big build",
  handoff: null,
  runtime: null,
  archivedAt: null,
  pendingBackgroundTasks: [],
};

describe("SidebarHostPressureWarning", () => {
  it("names the strained machine on the icon and in the details", async () => {
    setup({ cups: { memory: "severe" }, nucbox: {} });
    await using screen = await render(<SidebarProvider>{warning}</SidebarProvider>);
    const trigger = screen.getByRole("button", { name: "cups is low on memory" });
    expect(trigger.element().textContent).toBe("");
    await trigger.click();
    await expect
      .element(page.getByRole("heading", { name: "cups is low on memory" }))
      .toBeVisible();
    await expect.element(page.getByRole("group", { name: "Dismiss notice" })).toBeVisible();
  });

  it("stays hidden until the problem clears, then shows its return", async () => {
    using _dismissals = { [Symbol.dispose]: () => localStorage.clear() };
    setup({ cups: { cpu: "severe", severeSince: { cpu: 1_000 } } });
    await using screen = await render(<SidebarProvider>{warning}</SidebarProvider>);
    const trigger = screen.getByRole("button", { name: "cups is overloaded" });
    await trigger.click();
    await page.getByRole("button", { name: "Until it clears" }).click();
    await expect.element(trigger).not.toBeInTheDocument();

    setup({ cups: { cpu: "severe", severeSince: { cpu: 90_000 } } });
    // The mocked configs are not reactive, so remount to read the new episode.
    await screen.rerender(<SidebarProvider key="returned">{warning}</SidebarProvider>);
    await expect.element(trigger).toBeVisible();
  });

  it("lists every machine's headroom only once the details are open", async () => {
    setup(
      { cups: { memory: "severe" }, nucbox: {}, mbp: {}, hub: {}, stale: {} },
      ["mbp"],
      ["hub"],
    );
    state.failed.add("stale");
    await using screen = await render(<SidebarProvider>{warning}</SidebarProvider>);
    expect(state.reads).toEqual([]);
    await act(() =>
      screen.container.querySelector<HTMLButtonElement>("[data-host-pressure]")!.click(),
    );
    const rows = await vi.waitFor(() => {
      const found = document.querySelectorAll("[data-host-machine]");
      expect(found).toHaveLength(5);
      return [...found].map((row) => row.textContent);
    });
    expect(rows[0]).toContain("cups");
    expect(rows[0]).toContain("CPU 93%");
    expect(rows[1]).toContain("CPU 12%");
    expect(rows[2]).toContain("Not connected · load unavailable");
    expect(rows[3]).toContain("No permission to read load");
    expect(rows[4]).toContain("Could not read load");
    expect(rows[4]).not.toContain("CPU 12%");
    expect(state.reads).not.toContain("mbp");
    expect(state.reads).not.toContain("hub");
    expect(document.querySelectorAll("[data-host-machine] svg")).toHaveLength(1);
    await act(() =>
      screen.container.querySelector<HTMLButtonElement>("[data-host-pressure]")!.click(),
    );
    await vi.waitFor(() =>
      expect(document.querySelectorAll("[data-host-machine]")).toHaveLength(0),
    );
  });

  it("skips the machine list when there is nothing to compare", async () => {
    setup({ cups: { memory: "severe" } });
    await using screen = await render(<SidebarProvider>{warning}</SidebarProvider>);
    await act(() =>
      screen.container.querySelector<HTMLButtonElement>("[data-host-pressure]")!.click(),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain("Agents keep waiting"));
    expect(document.querySelectorAll("[data-host-machine]")).toHaveLength(0);
    expect(state.reads).toEqual([]);
  });

  it("uses the open popup's readings and requires permission to work on the target", async () => {
    vi.setSystemTime(sampledAt);
    using _clock = { [Symbol.dispose]: () => vi.useRealTimers() };
    setup({ m3max: { cpu: "severe", heaviestAgents: [] }, etec2037: {}, mbp2015: {} });
    state.readOnly.add("mbp2015");
    const titles = [
      "1212_game-planet JY2 改为按需加载并构建",
      "1212_game-planet 鹈鹕海岸浏览器走查",
    ];
    state.shells = titles.map((title, index) =>
      makeThreadFixture({
        id: ThreadId.make(`work-${index}`),
        title,
        environmentId: EnvironmentId.make("m3max"),
        runtime: {
          status: "running",
          activeRunId: RunId.make(`run-${index}`),
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerName: "codex",
          lastError: null,
          updatedAt: "2026-12-12T12:00:00Z",
        },
      }),
    );
    await using screen = await render(<SidebarProvider>{warning}</SidebarProvider>);
    expect(state.reads).toEqual([]);
    await act(() =>
      screen.container.querySelector<HTMLButtonElement>("[data-host-pressure]")!.click(),
    );
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Suggested next steps");
      expect(
        [...document.querySelectorAll("a")].some((link) => link.textContent === titles[0]),
      ).toBe(true);
    });
    expect(document.body.textContent).toContain("CPU 12%, memory 25% free");
    expect(document.body.textContent).not.toContain(titles[1]);
    expect(document.querySelector('[data-host-machine="mbp2015"]')?.textContent).toContain(
      "CPU 12%",
    );
  });

  it("omits suggestions when M3 CPU is muted even while its memory notice is shown", async () => {
    using _dismissals = { [Symbol.dispose]: () => localStorage.clear() };
    setup({ m3max: { memory: "severe", cpu: "severe" }, etec2037: {} });
    localStorage.setItem(
      "t3code:host-pressure-dismissals",
      JSON.stringify([{ environmentId: "m3max", kind: "cpu", since: null, until: null }]),
    );
    await using screen = await render(<SidebarProvider>{warning}</SidebarProvider>);
    await act(() =>
      screen.container.querySelector<HTMLButtonElement>("[data-host-pressure]")!.click(),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain("Agents keep waiting"));
    expect(document.body.textContent).not.toContain("Suggested next steps");
    expect(document.body.textContent).not.toContain("No task is ready to move");
    expect(document.querySelectorAll("[data-host-machine]")).toHaveLength(2);
  });

  it("offers to move an idle heavy thread to another machine", async () => {
    using _shell = { [Symbol.dispose]: () => (state.shell = null) };
    state.shell = { ...idleShell, source: {} };
    setup({ cups: { memory: "severe" } });
    await using screen = await render(<SidebarProvider>{warning}</SidebarProvider>);
    await screen.getByRole("button", { name: "cups is low on memory" }).click();
    await page.getByRole("button", { name: "Move", exact: true }).click();
    expect(state.openHandoff).toHaveBeenCalledWith({
      environmentId: "cups",
      threadId: "cups-thread",
    });
  });

  it.each([
    ["a follow-up is held after Stop", { source: { handoffBlocked: true } }, true],
    [
      "a subagent still works after the turn",
      { source: {}, pendingBackgroundTasks: [{ kind: "subagent" }] },
      true,
    ],
    // An older host hides a held follow-up and never sends `handoffBlocked`.
    ["the host does not report what blocks a move", { source: {} }, false],
  ])("does not offer Move while %s, which the server refuses", async (_, blocked, reports) => {
    using _shell = { [Symbol.dispose]: () => (state.shell = null) };
    state.shell = { ...idleShell, ...blocked };
    setup({ cups: { memory: "severe" } });
    const machine = state.configs.get("cups")!;
    state.configs.set("cups", {
      ...machine,
      environment: { ...machine.environment, capabilities: { threadHandoffBlocked: reports } },
    });
    await using screen = await render(<SidebarProvider>{warning}</SidebarProvider>);
    await screen.getByRole("button", { name: "cups is low on memory" }).click();
    await expect.element(page.getByText("Big build")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Move", exact: true }))
      .not.toBeInTheDocument();
  });
});
