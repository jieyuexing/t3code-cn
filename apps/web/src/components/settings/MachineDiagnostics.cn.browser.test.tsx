// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import { getEnvironmentMachineHistory } from "@t3tools/client-runtime/machine-resources-history-cn";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { MachineDiagnosticsButton, MachineDiagnosticsPanel } from "./MachineDiagnosticsDialog.cn";

const GiB = 1024 ** 3;
const ENV_A = EnvironmentId.make("env-diag-a");

const testState = vi.hoisted(() => ({
  snapshot: null as HostResourcesSnapshot | null,
  error: null as string | null,
  isPending: false,
  canRead: true,
  environment: {
    label: "m3max",
    entry: { enabled: true },
    connection: { phase: "connected" },
  } as { label: string; entry: { enabled: boolean }; connection: { phase: string } } | null,
  listeners: new Set<() => void>(),
}));

function setLiveSnapshot(next: HostResourcesSnapshot | null) {
  testState.snapshot = next;
  for (const listener of testState.listeners) {
    listener();
  }
}

vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/session")>()),
  useEnvironmentScope: () => testState.canRead,
  readEnvironmentScope: () => true,
}));

vi.mock("~/state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/environments")>()),
  useEnvironment: () => testState.environment as never,
}));

vi.mock("~/state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/server")>();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      machineResources: ({ environmentId }: { environmentId: string }) =>
        ({
          __mockEnvId: environmentId,
        }) as never,
    },
  };
});

vi.mock("~/lib/resourceTelemetryState", () => ({
  useResourceTelemetry: () => ({
    data: null,
    error: null,
    isPending: false,
    refresh: () => undefined,
    retry: () => Promise.resolve(),
  }),
  useResourceTelemetryHistory: () => ({
    data: null,
    error: null,
    isPending: false,
    refresh: () => undefined,
  }),
}));

vi.mock("~/state/query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/query")>();
  const React = await import("react");
  return {
    ...actual,
    useEnvironmentQuery: () => {
      const [, forceRender] = React.useReducer((count: number) => count + 1, 0);
      React.useEffect(() => {
        testState.listeners.add(forceRender);
        return () => {
          testState.listeners.delete(forceRender);
        };
      }, []);
      return {
        data: testState.snapshot,
        dataUpdatedAt: testState.snapshot?.sampledAt ?? 0,
        error: testState.error,
        failure: null,
        isPending: testState.isPending,
        isSuccess: testState.snapshot !== null,
        refresh: () => undefined,
      };
    },
  };
});

describe("Machine diagnostics", () => {
  it("switches subtabs, inspects per-core user/system shares, freezes on pause while buffering, and clears history on unmount", async () => {
    setLiveSnapshot({
      sampledAt: 1_700_000_000_000,
      cpuUtilization: 0.24,
      cpuCount: 2,
      cpuModel: "Apple M4 Max",
      loadAverage: { one: 2.14, five: 1.85, fifteen: 1.62 },
      availableMemoryBytes: 24 * GiB,
      totalMemoryBytes: 64 * GiB,
      swap: { usedBytes: 0, totalBytes: 0 },
      cpuCores: [
        { utilization: 0.384, user: 0.292, system: 0.092 },
        { utilization: 0.12, user: 0.08, system: 0.04 },
      ],
      memoryBreakdown: {
        kind: "darwin",
        appBytes: 30 * GiB,
        wiredBytes: 6 * GiB,
        compressedBytes: 4 * GiB,
        availableBytes: 24 * GiB,
      },
      memoryPressure: { level: "normal" },
      storage: {
        sampledAt: 1_700_000_000_000,
        volumes: [
          {
            mountPoint: "/",
            name: "Macintosh HD",
            fileSystem: "apfs",
            totalBytes: 500 * GiB,
            availableBytes: 250 * GiB,
            roles: ["t3Home"],
          },
        ],
      },
      network: {
        sampledAt: 1_700_000_000_000,
        warmingUp: true,
      },
    });

    const screen = await render(<MachineDiagnosticsPanel environmentId={ENV_A} />);
    await expect.element(screen.getByText("24.0%")).toBeInTheDocument();
    await expect.element(screen.getByText("Measuring…")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: "CPU & memory" }));
    await expect.element(screen.getByText("Core 01")).toBeInTheDocument();
    await expect.element(screen.getByText("29.2%")).toBeInTheDocument();

    const coreButtons = screen.getByTestId("machine-core-cell").elements();
    expect(coreButtons).toHaveLength(2);
    await userEvent.click(coreButtons[1]!);
    await expect.element(screen.getByText("Core 02")).toBeInTheDocument();
    await expect.element(screen.getByText("Idle 88.0%")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: "Overview" }));
    await userEvent.click(screen.getByTestId("machine-pause-toggle"));
    await expect.element(screen.getByTestId("machine-status-badge")).toHaveTextContent("Paused");

    setLiveSnapshot({
      ...testState.snapshot!,
      sampledAt: 1_700_000_005_000,
      cpuUtilization: 0.77,
      network: {
        sampledAt: 1_700_000_005_000,
        downloadBytesPerSecond: 4 * 1024 * 1024,
        uploadBytesPerSecond: 512 * 1024,
      },
    });

    await expect.poll(() => getEnvironmentMachineHistory(ENV_A).length).toBe(2);
    await expect.element(screen.getByText("24.0%")).toBeInTheDocument();

    await userEvent.click(screen.getByTestId("machine-pause-toggle"));
    await expect.element(screen.getByTestId("machine-status-badge")).toHaveTextContent("Live");
    await expect.element(screen.getByText("77.0%")).toBeInTheDocument();

    await screen[Symbol.asyncDispose]();
    expect(getEnvironmentMachineHistory(ENV_A)).toEqual([]);
  });

  it("renders unavailable reasons instead of zeros", async () => {
    setLiveSnapshot({
      sampledAt: 1_700_000_010_000,
      cpuUtilization: null,
      cpuCount: 4,
      availableMemoryBytes: 8 * GiB,
      totalMemoryBytes: 16 * GiB,
      memoryBreakdown: {
        kind: "unavailable",
        unavailableReason: "vm_stat exited with code 1",
      },
      memoryPressure: {
        unavailableReason: "PSI /proc/pressure/memory not mounted",
      },
      network: {
        sampledAt: 1_700_000_010_000,
        unavailableReason: "Native monitor is disabled in this container",
      },
    });

    await using screen = await render(<MachineDiagnosticsPanel environmentId={ENV_A} />);

    await userEvent.click(screen.getByRole("tab", { name: "CPU & memory" }));
    await expect.element(screen.getByText("vm_stat exited with code 1")).toBeInTheDocument();
    await expect
      .element(screen.getByText("PSI /proc/pressure/memory not mounted"))
      .toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: "Network" }));
    await expect
      .element(screen.getByText("Native monitor is disabled in this container"))
      .toBeInTheDocument();
  });

  it("opens a machine's diagnostics from its button and says why an unreadable machine has none", async () => {
    setLiveSnapshot({
      sampledAt: 1_700_000_020_000,
      cpuUtilization: 0.31,
      cpuCount: 8,
      availableMemoryBytes: 8 * GiB,
      totalMemoryBytes: 16 * GiB,
    });
    testState.environment = {
      label: "m3max",
      entry: { enabled: true },
      connection: { phase: "connected" },
    };
    testState.canRead = true;

    await using screen = await render(<MachineDiagnosticsButton environmentId={ENV_A} />);
    expect(screen.getByRole("tab").elements()).toHaveLength(0);

    await userEvent.click(screen.getByRole("button", { name: "Machine diagnostics" }));
    await expect.element(screen.getByRole("dialog", { name: /Diagnostics.*m3max/ })).toBeVisible();
    await expect.element(screen.getByRole("tab", { name: "Overview" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Processes" }).elements()).toHaveLength(0);
    await expect.element(screen.getByText("31.0%")).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    await expect.poll(() => getEnvironmentMachineHistory(ENV_A)).toEqual([]);

    for (const [environment, canRead, reason] of [
      [
        { label: "etec2037", entry: { enabled: false }, connection: { phase: "offline" } },
        true,
        /Switched off/,
      ],
      [
        { label: "etec2037", entry: { enabled: true }, connection: { phase: "reconnecting" } },
        true,
        /Still connecting/,
      ],
      [
        { label: "etec2037", entry: { enabled: true }, connection: { phase: "offline" } },
        true,
        /Not connected/,
      ],
      [
        { label: "etec2037", entry: { enabled: true }, connection: { phase: "connected" } },
        false,
        /may not read machine resources/,
      ],
    ] as const) {
      testState.environment = environment;
      testState.canRead = canRead;
      await userEvent.click(screen.getByRole("button", { name: "Machine diagnostics" }));
      await expect.element(screen.getByText(reason)).toBeInTheDocument();
      expect(screen.getByRole("tab").elements()).toHaveLength(0);
      await userEvent.keyboard("{Escape}");
    }
  });
});
