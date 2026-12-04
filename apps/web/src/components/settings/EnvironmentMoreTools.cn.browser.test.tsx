import { EnvironmentId, type DesktopPortForward } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import type { EnvironmentPresentation } from "~/state/environments";
import type { ForwardLocality } from "~/state/portForwards";
import { render } from "../../../test/render";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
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
  locality: "remote" as ForwardLocality,
  forwards: [] as DesktopPortForward[],
  forwardCalls: [] as Array<{ environmentId: string; remotePort: number }>,
  stopCalls: [] as Array<{ environmentId: string; remotePort: number }>,
}));

function setup() {
  testState.canForward = true;
  testState.canOperateTerminal = true;
  testState.locality = "remote";
  testState.forwards = [
    { environmentId: ENV_REMOTE, remotePort: 3000, localPort: 13000 },
    { environmentId: ENV_OTHER, remotePort: 9000, localPort: 19000 },
  ];
  testState.forwardCalls = [];
  testState.stopCalls = [];
}

vi.mock("~/state/session", () => ({
  useEnvironmentScope: () => testState.canOperateTerminal,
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

  it("hides port forwarding on non-desktop environments", async () => {
    setup();
    testState.canForward = false;
    await using webScreen = await render(<Harness environment={makeEnvironment()} />);
    await userEvent.click(webScreen.getByRole("button", { name: "Row menu" }));
    expect(webScreen.getByText("More tools").query()).toBeNull();
  });

  it("hides port forwarding on local environments", async () => {
    setup();
    testState.locality = "local";
    await using localScreen = await render(<Harness environment={makeEnvironment()} />);
    await userEvent.click(localScreen.getByRole("button", { name: "Row menu" }));
    expect(localScreen.getByText("More tools").query()).toBeNull();
  });
});
