import { EnvironmentId, ThreadId, type DesktopPortForward } from "@t3tools/contracts";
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
  locality: "remote" as ForwardLocality,
  forwards: [] as DesktopPortForward[],
  forwardCalls: [] as Array<{ environmentId: string; remotePort: number }>,
  stopCalls: [] as Array<{ environmentId: string; remotePort: number }>,
  terminalViewportMounts: [] as Array<{ threadId: string; terminalId: string; cwd: string }>,
  closeCalls: [] as Array<{ threadId: string; terminalId: string; deleteHistory?: boolean }>,
  navigateCalls: [] as Array<unknown>,
  openRightPanelCalls: [] as Array<{ threadRef: unknown; surface: string }>,
  threads: [] as Array<unknown>,
  projects: [] as Array<unknown>,
}));

function setup() {
  testState.canForward = true;
  testState.canOperateTerminal = true;
  testState.canReadFilesystem = true;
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
  const contracts = await import("@t3tools/contracts");
  return {
    useEnvironmentScope: (_envId: unknown, scope: unknown) =>
      scope === contracts.AuthFilesystemReadScope
        ? testState.canReadFilesystem
        : testState.canOperateTerminal,
  };
});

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

  it("hides More tools when disconnected or lacking all tool scopes", async () => {
    setup();
    await using offlineScreen = await render(
      <Harness environment={makeEnvironment(ENV_REMOTE, "offline")} />,
    );
    await userEvent.click(offlineScreen.getByRole("button", { name: "Row menu" }));
    expect(offlineScreen.getByText("More tools").query()).toBeNull();
  });
});
