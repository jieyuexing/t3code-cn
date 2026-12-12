import { CALM_HOST_PRESSURE, EnvironmentId, type HostPressure, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";
import { SidebarHostPressureWarning } from "./SidebarHostPressureWarning";

type Machine = { readonly environment: { readonly label: string }; hostPressure: HostPressure };
const state = vi.hoisted(() => ({
  configs: new Map<string, Machine>(),
  disconnected: new Set<string>(),
  denied: new Set<string>(),
  failed: new Set<string>(),
  resources: new Map<string, unknown>(),
  reads: [] as string[],
  presentationsAtom: Symbol("presentationsAtom"),
  hostPressureAtom: Symbol("hostPressureAtom"),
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
  useThreadShell: () => null,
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
  useEnvironmentScope: (id: string | null) => id !== null && !state.denied.has(id),
  useEnvironmentScopeDenied: (id: string | null) => id !== null && state.denied.has(id),
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (({ environmentId }: { environmentId: string }) => {
    state.reads.push(environmentId);
    return {
      data: state.resources.get(environmentId) ?? null,
      error: state.failed.has(environmentId) ? "Timeout" : null,
    };
  }) as never,
}));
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
  state.reads = [];
  state.resources = new Map(
    Object.keys(machines).map((label) => [
      label,
      {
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
        environment: { label },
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

describe("SidebarHostPressureWarning", () => {
  it("names the machine when only one of several is strained", async () => {
    setup({ cups: { memory: "severe" }, nucbox: {} });
    await using screen = await render(<SidebarHostPressureWarning />);
    expect(screen.container.querySelectorAll("[data-host-pressure]")).toHaveLength(1);
    expect(screen.container.textContent).toBe("cups is low on memory");
  });

  it("stays hidden until the problem clears, then shows its return", async () => {
    using _dismissals = { [Symbol.dispose]: () => localStorage.clear() };
    setup({ cups: { cpu: "severe", severeSince: { cpu: 1_000 } } });
    await using screen = await render(<SidebarHostPressureWarning />);
    await act(() =>
      screen.container.querySelector<HTMLButtonElement>("[data-host-pressure]")!.click(),
    );
    const untilClear = await vi.waitFor(() => {
      const button = [...document.querySelectorAll("button")].find(
        (candidate) => candidate.textContent === "Until it clears",
      );
      expect(button).toBeDefined();
      return button!;
    });
    await act(() => untilClear.click());
    expect(screen.container.textContent).toBe("");

    setup({ cups: { cpu: "severe", severeSince: { cpu: 90_000 } } });
    // The mocked configs are not reactive, so remount to read the new episode.
    await screen.rerender(<SidebarHostPressureWarning key="returned" />);
    expect(screen.container.textContent).toBe("cups is overloaded");
  });

  it("lists every machine's headroom only once the details are open", async () => {
    setup(
      { cups: { memory: "severe" }, nucbox: {}, mbp: {}, hub: {}, stale: {} },
      ["mbp"],
      ["hub"],
    );
    state.failed.add("stale");
    await using screen = await render(<SidebarHostPressureWarning />);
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
    await using screen = await render(<SidebarHostPressureWarning />);
    await act(() =>
      screen.container.querySelector<HTMLButtonElement>("[data-host-pressure]")!.click(),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain("Agents keep waiting"));
    expect(document.querySelectorAll("[data-host-machine]")).toHaveLength(0);
    expect(state.reads).toEqual([]);
  });
});
