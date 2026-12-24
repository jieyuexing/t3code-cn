// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type DesktopPortForward } from "@t3tools/contracts/ipc";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import type { EnvironmentPresentation } from "~/state/environments";
import type { ForwardLocality } from "~/state/portForwards";
import { render } from "../../../test/render";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import {
  EnvironmentMoreToolsDialogs,
  EnvironmentMoreToolsMenu,
  useEnvironmentMoreTools,
} from "./EnvironmentMoreTools.cn";

const ENV_REMOTE = EnvironmentId.make("env-remote");
const ENV_OTHER = EnvironmentId.make("env-other");

const testState = vi.hoisted(() => ({
  canForward: true,
  canOperateTerminal: true,
  canReadFilesystem: true,
  canConfigureRelay: true,
  locality: "remote" as ForwardLocality,
  forwards: [] as DesktopPortForward[],
  forwardCalls: [] as Array<{ environmentId: string; remotePort: number }>,
  stopCalls: [] as Array<{ environmentId: string; remotePort: number }>,
  terminalViewportMounts: [] as Array<{ threadId: string; terminalId: string; cwd: string }>,
  closeCalls: [] as Array<{ threadId: string; terminalId: string; deleteHistory?: boolean }>,
  navigateCalls: [] as Array<unknown>,
  openRightPanelCalls: [] as Array<{ threadRef: unknown; surface: string }>,
  powerCalls: [] as Array<{ environmentId: string; action: "restart" | "shutdown" }>,
  powerResult: { ok: true as const, action: "restart" as const, delayMs: 5_000 } as
    | { readonly ok: true; readonly action: "restart" | "shutdown"; readonly delayMs: number }
    | { readonly ok: false; readonly message: string },
  threads: [] as Array<unknown>,
  projects: [] as Array<unknown>,
}));

function setup() {
  testState.canForward = true;
  testState.canOperateTerminal = true;
  testState.canReadFilesystem = true;
  testState.canConfigureRelay = true;
  testState.locality = "remote";
  testState.forwards = [
    { environmentId: ENV_REMOTE, remotePort: 3000, localPort: 13000 },
    { environmentId: ENV_OTHER, remotePort: 9000, localPort: 19000 },
  ];
  testState.forwardCalls = [];
  testState.stopCalls = [];
  testState.terminalViewportMounts = [];
  testState.closeCalls = [];
  testState.navigateCalls = [];
  testState.openRightPanelCalls = [];
  testState.powerCalls = [];
  testState.powerResult = { ok: true, action: "restart", delayMs: 5_000 };
  testState.threads = [
    {
      environmentId: ENV_REMOTE,
      id: ThreadId.make("thread-latest"),
      updatedAt: DateTime.makeUnsafe(2000),
      archivedAt: null,
      deletedAt: null,
    },
  ];
  testState.projects = [];
}

vi.mock("@tanstack/react-router", async () => {
  const actual =
    await vi.importActual<typeof import("@tanstack/react-router")>("@tanstack/react-router");
  return {
    ...actual,
    useNavigate: () => (opts: unknown) => {
      testState.navigateCalls.push(opts);
      return Promise.resolve();
    },
  };
});

vi.mock("~/hooks/useHandleNewThread", () => ({
  useNewThreadHandler: () => async () => ({
    draftId: "draft-1",
    threadId: ThreadId.make("thread-draft"),
  }),
}));

vi.mock("~/rightPanelStore", () => ({
  useRightPanelStore: {
    getState: () => ({
      open: (threadRef: unknown, surface: string) => {
        testState.openRightPanelCalls.push({ threadRef, surface });
      },
    }),
  },
}));

vi.mock("~/state/entities", () => ({
  readThreadShells: () => testState.threads,
  readProjects: () => testState.projects,
}));

vi.mock("~/composerDraftStore", () => ({
  useComposerDraftStore: {
    getState: () => ({
      draftThreadsByThreadKey: {},
    }),
  },
}));

vi.mock("~/state/session", async () => {
  const contracts = await import("@t3tools/contracts/auth");
  return {
    useEnvironmentScope: (_envId: unknown, scope: unknown) => {
      if (scope === contracts.AuthFilesystemReadScope) return testState.canReadFilesystem;
      if (scope === contracts.AuthRelayConfigureScope) return testState.canConfigureRelay;
      return testState.canOperateTerminal;
    },
  };
});

vi.mock("./hostPowerClient.cn", () => ({
  sendHostPowerAction: async (input: { environmentId: string; action: "restart" | "shutdown" }) => {
    testState.powerCalls.push({ environmentId: input.environmentId, action: input.action });
    return testState.powerResult.ok
      ? { ok: true as const, action: input.action, delayMs: 5_000 }
      : testState.powerResult;
  },
}));

vi.mock("~/state/filesystem", () => ({
  filesystemEnvironment: {
    browse: (arg: unknown) => arg,
  },
}));

vi.mock("~/state/query", () => ({
  useEnvironmentQuery: (atom: unknown) => ({
    data: atom === null ? null : { parentPath: "/home/remote-user", entries: [] },
    error: null,
    isPending: false,
    refresh: () => {},
  }),
}));

vi.mock("~/state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    serverEnvironment: {
      configValueAtom: () => Atom.make(null),
    },
  };
});

vi.mock("~/state/terminal", () => ({
  terminalEnvironment: {
    open: "terminal.open",
    close: "terminal.close",
  },
}));

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (cmd: unknown) => async (payload: { input: unknown }) => {
    if (cmd === "terminal.close") {
      testState.closeCalls.push(
        payload.input as { threadId: string; terminalId: string; deleteHistory?: boolean },
      );
    }
    return { _tag: "Success" as const, value: undefined };
  },
}));

vi.mock("../ThreadTerminalDrawer", () => ({
  TerminalViewport: (props: { threadId: string; terminalId: string; cwd: string }) => {
    testState.terminalViewportMounts.push({
      threadId: props.threadId,
      terminalId: props.terminalId,
      cwd: props.cwd,
    });
    return <div data-testid="mock-terminal-viewport">{props.cwd}</div>;
  },
}));

vi.mock("~/state/portForwards", () => ({
  canForwardPorts: () => testState.canForward,
  useForwardLocality: () => testState.locality,
  usePortForwards: () => testState.forwards,
  findPortForward: (
    forwards: ReadonlyArray<DesktopPortForward>,
    environmentId: EnvironmentId,
    remotePort: number,
  ) =>
    forwards.find(
      (forward) => forward.environmentId === environmentId && forward.remotePort === remotePort,
    ),
  forwardedUrl: (forward: DesktopPortForward) => `http://localhost:${forward.localPort}`,
  forwardPort: async (environmentId: EnvironmentId, remotePort: number) => {
    testState.forwardCalls.push({ environmentId, remotePort });
    return { environmentId, remotePort, localPort: 10_000 + remotePort };
  },
  stopPortForward: async (environmentId: EnvironmentId, remotePort: number) => {
    testState.stopCalls.push({ environmentId, remotePort });
  },
}));

function makeEnvironment(
  environmentId = ENV_REMOTE,
  phase: EnvironmentPresentation["connection"]["phase"] = "connected",
): EnvironmentPresentation {
  return {
    environmentId,
    label: "Desktop Box",
    connection: {
      phase,
      attempt: 0,
      traceId: null,
    } as unknown as EnvironmentPresentation["connection"],
    entry: {
      environmentId,
      label: "Desktop Box",
      enabled: true,
    } as unknown as EnvironmentPresentation["entry"],
    serverConfig: null,
    relayManaged: false,
  } as unknown as EnvironmentPresentation;
}

function Harness({ environment }: { readonly environment: EnvironmentPresentation }) {
  const controller = useEnvironmentMoreTools(environment);
  return (
    <div>
      <Menu>
        <MenuTrigger render={<button type="button">Row menu</button>} />
        <MenuPopup>
          <EnvironmentMoreToolsMenu controller={controller} />
        </MenuPopup>
      </Menu>
      <EnvironmentMoreToolsDialogs controller={controller} environment={environment} />
    </div>
  );
}

describe("EnvironmentMoreTools", () => {
  it("opens port forwarding from More tools, adds a port, and stops an existing forward", async () => {
    setup();
    await using screen = await render(<Harness environment={makeEnvironment()} />);

    await userEvent.click(screen.getByRole("button", { name: "Row menu" }));
    await userEvent.hover(screen.getByText("More tools"));
    await userEvent.click(screen.getByText("Port forwarding…"));

    await expect.element(screen.getByText("localhost:13000")).toBeVisible();
    await expect.element(screen.getByText("localhost:19000")).not.toBeInTheDocument();

    await userEvent.type(screen.getByRole("textbox", { name: "Remote port" }), "8080");
    await userEvent.click(screen.getByRole("button", { name: "Forward" }));
    expect(testState.forwardCalls).toEqual([{ environmentId: ENV_REMOTE, remotePort: 8080 }]);

    await userEvent.click(screen.getByRole("button", { name: "Stop forwarding port 3000" }));
    expect(testState.stopCalls).toEqual([{ environmentId: ENV_REMOTE, remotePort: 3000 }]);
  });

  it("opens an environment-level terminal rooted at the machine home directory and ends session", async () => {
    setup();
    testState.canForward = false;
    await using screen = await render(<Harness environment={makeEnvironment()} />);

    await userEvent.click(screen.getByRole("button", { name: "Row menu" }));
    await userEvent.hover(screen.getByText("More tools"));
    expect(screen.getByText("Port forwarding…").query()).toBeNull();
    await userEvent.click(screen.getByText("Terminal…"));

    await expect.element(screen.getByTestId("mock-terminal-viewport")).toBeVisible();
    expect(testState.terminalViewportMounts).toEqual([
      {
        threadId: `cn-env:${ENV_REMOTE}`,
        terminalId: "env-default",
        cwd: "/home/remote-user",
      },
    ]);

    await userEvent.click(screen.getByRole("button", { name: "End session" }));
    expect(testState.closeCalls).toEqual([
      {
        threadId: `cn-env:${ENV_REMOTE}`,
        terminalId: "env-default",
        deleteHistory: true,
      },
    ]);
  });

  it("hides port forwarding on non-desktop environments while keeping Terminal", async () => {
    setup();
    testState.canForward = false;
    await using webScreen = await render(<Harness environment={makeEnvironment()} />);
    await userEvent.click(webScreen.getByRole("button", { name: "Row menu" }));
    await userEvent.hover(webScreen.getByText("More tools"));
    await expect.element(webScreen.getByText("Terminal…")).toBeVisible();
    expect(webScreen.getByText("Port forwarding…").query()).toBeNull();
  });

  it("hides port forwarding on local environments while keeping Terminal", async () => {
    setup();
    testState.locality = "local";
    await using localScreen = await render(<Harness environment={makeEnvironment()} />);
    await userEvent.click(localScreen.getByRole("button", { name: "Row menu" }));
    await userEvent.hover(localScreen.getByText("More tools"));
    await expect.element(localScreen.getByText("Terminal…")).toBeVisible();
    expect(localScreen.getByText("Port forwarding…").query()).toBeNull();
  });

  it("opens File transfer by navigating to the latest thread with its files panel open", async () => {
    setup();
    await using screen = await render(<Harness environment={makeEnvironment()} />);

    await userEvent.click(screen.getByRole("button", { name: "Row menu" }));
    await userEvent.hover(screen.getByText("More tools"));
    await userEvent.click(screen.getByText("File transfer"));

    expect(testState.openRightPanelCalls).toEqual([
      {
        threadRef: { environmentId: ENV_REMOTE, threadId: ThreadId.make("thread-latest") },
        surface: "files",
      },
    ]);
    expect(testState.navigateCalls).toEqual([
      {
        to: "/$environmentId/$threadId",
        params: { environmentId: ENV_REMOTE, threadId: ThreadId.make("thread-latest") },
      },
    ]);
  });

  it("tells the user to add a project when File transfer finds nothing on the environment", async () => {
    setup();
    testState.threads = [];
    const toastSpy = vi.spyOn(toastManager, "add");
    await using screen = await render(<Harness environment={makeEnvironment()} />);

    await userEvent.click(screen.getByRole("button", { name: "Row menu" }));
    await userEvent.hover(screen.getByText("More tools"));
    await userEvent.click(screen.getByText("File transfer"));

    expect(testState.navigateCalls).toEqual([]);
    expect(testState.openRightPanelCalls).toEqual([]);
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({ title: "No project available on this environment" }),
    );
    toastSpy.mockRestore();
  });

  it("hides More tools when disconnected", async () => {
    setup();
    await using offlineScreen = await render(
      <Harness environment={makeEnvironment(ENV_REMOTE, "offline")} />,
    );
    await userEvent.click(offlineScreen.getByRole("button", { name: "Row menu" }));
    expect(offlineScreen.getByText("More tools").query()).toBeNull();
  });

  it("hides More tools when lacking all tool scopes", async () => {
    setup();
    testState.canOperateTerminal = false;
    testState.canReadFilesystem = false;
    testState.canConfigureRelay = false;
    await using noScopeScreen = await render(<Harness environment={makeEnvironment()} />);
    await userEvent.click(noScopeScreen.getByRole("button", { name: "Row menu" }));
    expect(noScopeScreen.getByText("More tools").query()).toBeNull();
  });

  it("hides Restart and Shut down when lacking relay:configure permission", async () => {
    setup();
    testState.canConfigureRelay = false;
    await using screen = await render(<Harness environment={makeEnvironment()} />);

    await userEvent.click(screen.getByRole("button", { name: "Row menu" }));
    await userEvent.hover(screen.getByText("More tools"));
    await expect.element(screen.getByText("Terminal…")).toBeVisible();
    expect(screen.getByText("Restart…").query()).toBeNull();
    expect(screen.getByText("Shut down…").query()).toBeNull();
  });

  it("requires matching environment display name before confirming Restart or Shut down", async () => {
    setup();
    testState.locality = "local";
    const toastSpy = vi.spyOn(toastManager, "add");
    await using screen = await render(<Harness environment={makeEnvironment()} />);

    await userEvent.click(screen.getByRole("button", { name: "Row menu" }));
    await userEvent.hover(screen.getByText("More tools"));
    await userEvent.click(screen.getByText("Restart…"));

    const confirmRestart = screen.getByRole("button", { name: "Restart" });
    await expect.element(confirmRestart).toBeDisabled();
    await expect
      .element(
        screen.getByText("Running threads and terminals on this machine will be interrupted."),
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByText(
          "If this machine acts as a company network gateway, other machines will lose company network access.",
        ),
      )
      .toBeVisible();

    const nameInput = screen.getByRole("textbox", { name: "Confirm environment name" });
    await userEvent.type(nameInput, "Wrong Box");
    await expect.element(confirmRestart).toBeDisabled();
    expect(testState.powerCalls).toEqual([]);

    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, "Desktop Box");
    await expect.element(confirmRestart).toBeEnabled();
    await userEvent.click(confirmRestart);

    expect(testState.powerCalls).toEqual([{ environmentId: ENV_REMOTE, action: "restart" }]);
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Restart requested for Desktop Box",
        description: "Sent. Executes in about 5 seconds.",
      }),
    );

    await userEvent.click(screen.getByRole("button", { name: "Row menu" }));
    await userEvent.hover(screen.getByText("More tools"));
    await userEvent.click(screen.getByText("Shut down…"));

    const confirmShutdown = screen.getByRole("button", { name: "Shut down" });
    await expect.element(confirmShutdown).toBeDisabled();
    await expect
      .element(
        screen.getByText(
          "Remote wake-on-LAN is not supported yet; after shutting down, you must turn the machine back on physically.",
        ),
      )
      .toBeVisible();

    await userEvent.type(
      screen.getByRole("textbox", { name: "Confirm environment name" }),
      "Desktop Box",
    );
    await expect.element(confirmShutdown).toBeEnabled();
    await userEvent.click(confirmShutdown);

    expect(testState.powerCalls).toEqual([
      { environmentId: ENV_REMOTE, action: "restart" },
      { environmentId: ENV_REMOTE, action: "shutdown" },
    ]);
    toastSpy.mockRestore();
  });
});
