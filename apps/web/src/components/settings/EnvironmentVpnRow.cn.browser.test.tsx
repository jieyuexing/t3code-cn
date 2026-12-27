// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): the primary environment, session grants and connection snapshot are stubbed boundaries; the row and its HTTP client stay real and reach no server.
import {
  AuthAdministrativeClientScopes,
  AuthOrchestrationReadScope,
  AuthStandardClientScopes,
} from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { EnvironmentVpnControl, EnvironmentVpnRow } from "./EnvironmentVpnRow.cn";
import { EnvironmentVpnTraffic } from "./EnvironmentVpnTraffic.cn";
import type { VpnAction, VpnReply } from "./vpnSwitchClient.cn";
import type { VpnSample } from "./vpnTraffic.logic.cn";

const grants = vi.hoisted(() => new Map<string, ReadonlyArray<string>>());

vi.mock("~/state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/environments")>()),
  usePrimaryEnvironment: () => ({
    environmentId: "executor",
    label: "laptop",
    connection: { phase: "connected" },
  }),
}));
vi.mock("~/state/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/session")>();
  return {
    ...actual,
    useEnvironmentScope: (environmentId: string, scope: string) =>
      grants.get(environmentId)?.includes(scope) === true,
    environmentSession: {
      ...actual.environmentSession,
      preparedConnectionValueAtom: Atom.family(() =>
        Atom.make(Option.some({ httpBaseUrl: window.location.origin, httpAuthorization: null })),
      ),
    },
  };
});

const reply = (
  state: "connected" | "disconnected" | "abnormal",
  autoConnect: boolean,
): VpnReply => ({
  ok: true,
  status: { state, autoConnect, authFailures: 0 },
});
const nothing = () => {};

/** A switch that answers only when the test says so. */
function fakeSwitch() {
  const calls: VpnAction[] = [];
  const waiting: Array<(value: VpnReply) => void> = [];
  return {
    calls,
    request: (action: VpnAction) => {
      calls.push(action);
      return new Promise<VpnReply>((resolve) => waiting.push(resolve));
    },
    answer: (value: VpnReply) => waiting.shift()!(value),
  };
}

describe("EnvironmentVpnControl", () => {
  it("turns off only after confirming, and takes no second action while one is running", async () => {
    const vpn = fakeSwitch();
    await using screen = await render(
      <EnvironmentVpnControl request={vpn.request} onRevoked={nothing} />,
    );
    const toggle = screen.getByRole("switch", { name: "Company VPN" });
    await expect.element(toggle).toHaveAttribute("aria-disabled", "true");
    vpn.answer(reply("connected", true));
    await expect.element(toggle).toBeChecked();

    await userEvent.click(toggle);
    await expect
      .element(page.getByText(/Automatic reconnection stays paused until you turn it on again/))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Cancel" }));
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(vpn.calls).toEqual(["status"]);

    await userEvent.click(toggle);
    await userEvent.click(page.getByRole("button", { name: "Turn off" }));
    await expect.element(screen.getByText("Disconnecting VPN…")).toBeVisible();
    await expect.element(toggle).toHaveAttribute("aria-disabled", "true");
    await expect.element(screen.getByRole("button", { name: "Refresh VPN status" })).toBeDisabled();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(vpn.calls).toEqual(["status", "off"]);

    vpn.answer(reply("disconnected", false));
    await expect.element(screen.getByText("Off · auto-reconnect paused")).toBeVisible();
    await expect.element(toggle).not.toBeChecked();
  });

  it("asks before connecting, and a refresh under the dialog does not swallow the answer", async () => {
    const vpn = fakeSwitch();
    await using screen = await render(
      <EnvironmentVpnControl request={vpn.request} onRevoked={nothing} />,
    );
    const toggle = screen.getByRole("switch", { name: "Company VPN" });
    vpn.answer(reply("disconnected", true));

    await userEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    await userEvent.click(page.getByRole("button", { name: "Cancel" }));
    expect(vpn.calls).toEqual(["status"]);

    await userEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    await expect.element(page.getByText(/may lose access for a moment/)).toBeVisible();
    document.dispatchEvent(new Event("visibilitychange"));
    await userEvent.click(page.getByRole("button", { name: "Connect" }));
    expect(vpn.calls).toEqual(["status", "status", "on"]);
    // The read that was under way answers late and is dropped.
    vpn.answer(reply("disconnected", false));
    await expect.element(screen.getByText("Connecting VPN…")).toBeVisible();
    vpn.answer({
      ok: true,
      status: { state: "disconnected", autoConnect: true, authFailures: 0, failed: "timeout" },
    });
    await expect.element(screen.getByText(/did not connect in time/)).toBeVisible();
    await expect.element(toggle).toBeChecked();
  });

  it("shows an inconsistent switch as neither on nor off, and reports lost access", async () => {
    const vpn = fakeSwitch();
    let revoked = 0;
    await using screen = await render(
      <EnvironmentVpnControl request={vpn.request} onRevoked={() => revoked++} />,
    );
    vpn.answer(reply("abnormal", false));
    await expect
      .element(screen.getByText("The VPN switch reports an inconsistent state"))
      .toBeVisible();
    const toggle = screen.getByRole("switch", { name: "Company VPN" });
    await expect.element(toggle).not.toBeChecked();
    await expect.element(toggle).toHaveAttribute("aria-disabled", "true");
    await expect.element(screen.getByRole("button", { name: "Reconnect" })).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Refresh VPN status" }));
    vpn.answer({ ok: false, reason: "revoked" });
    await expect.poll(() => revoked).toBe(1);
  });

  it("reads the state again after a lost answer, and recovers from an unknown one", async () => {
    const vpn = fakeSwitch();
    await using screen = await render(
      <EnvironmentVpnControl request={vpn.request} onRevoked={nothing} />,
    );
    const toggle = screen.getByRole("switch", { name: "Company VPN" });
    vpn.answer(reply("disconnected", false));
    await expect.element(screen.getByText("Off · auto-reconnect paused")).toBeVisible();

    await userEvent.click(toggle);
    await userEvent.click(page.getByRole("button", { name: "Connect" }));
    vpn.answer({ ok: false, reason: "unreachable" });
    await expect.poll(() => vpn.calls).toEqual(["status", "on", "status"]);
    vpn.answer({ ok: false, reason: "unreachable" });
    await expect.element(screen.getByText("VPN status unknown")).toBeVisible();
    await expect.element(screen.getByRole("alert")).toBeVisible();
    await expect.element(toggle).toHaveAttribute("aria-disabled", "true");

    await userEvent.click(screen.getByRole("button", { name: "Refresh VPN status" }));
    vpn.answer(reply("disconnected", true));
    await expect.element(screen.getByText("Disconnected · auto-reconnect on")).toBeVisible();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Reconnect" })).toBeVisible();
  });
});

describe("EnvironmentVpnTraffic", () => {
  it("reads connections only once they are opened, one sample at a time", async () => {
    const calls: boolean[] = [];
    const waiting: Array<(sample: VpnSample) => void> = [];
    await using screen = await render(
      <EnvironmentVpnTraffic
        request={(flows) => {
          calls.push(flows);
          return new Promise((resolve) => waiting.push(resolve));
        }}
        onRevoked={nothing}
        serverLabel="laptop"
        gatewayLabel="gateway"
      />,
    );
    await expect.element(screen.getByText("Sampling tunnel traffic…")).toBeVisible();
    expect(calls).toEqual([false]);

    await userEvent.click(screen.getByRole("button", { name: "Recent connections" }));
    await expect.poll(() => calls).toEqual([false, true]);
    // The answer to the superseded counters-only request is dropped.
    waiting[0]!({ at: 0, adapters: "", rxBytes: 0, txBytes: 0 });
    waiting[1]!({
      at: 1,
      adapters: "tap",
      rxBytes: 2_048,
      txBytes: 1_024,
      serverChecked: false,
      flows: [
        {
          source: "gateway",
          localAddress: "10.8.0.2",
          localPort: 61_000,
          remoteAddress: "10.20.30.40",
          remotePort: 443,
          process: "tailscaled",
          startedAt: null,
        },
      ],
    });
    await expect.element(screen.getByText("10.8.0.2:61000 → 10.20.30.40:443")).toBeVisible();
    await expect
      .element(screen.getByText("Connections from laptop could not be checked."))
      .toBeVisible();
    await expect
      .element(screen.getByText("The configured tunnel is not up"))
      .not.toBeInTheDocument();
    expect(calls).toEqual([false, true]);

    await userEvent.click(screen.getByRole("button", { name: "Recent connections" }));
    await userEvent.click(screen.getByRole("button", { name: "Recent connections" }));
    await expect.element(screen.getByText("Reading connections…")).toBeVisible();
    await expect.element(screen.getByText(/61000/)).not.toBeInTheDocument();
  });

  it("stops sampling as soon as access is lost", async () => {
    let revoked = 0;
    let calls = 0;
    await using _screen = await render(
      <EnvironmentVpnTraffic
        request={async () => {
          calls++;
          return "revoked";
        }}
        onRevoked={() => revoked++}
        serverLabel="laptop"
        gatewayLabel="gateway"
        pauseMs={0}
      />,
    );
    await expect.poll(() => revoked).toBe(1);
    expect(calls).toBe(1);
  });
});

describe("EnvironmentVpnRow", () => {
  const readOnly = [AuthOrchestrationReadScope];
  /** The row for a target, with this server's and the target's session grants. */
  const rowFor = async (executor: ReadonlyArray<string>, target: ReadonlyArray<string>) => {
    grants.set("executor", executor);
    grants.set("target", target);
    const actions: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname !== "/api/cn/host/vpn") return Response.json({}, { status: 404 });
      const { action } = JSON.parse(String(init?.body)) as { action: string };
      actions.push(action);
      return Response.json(
        action === "configured"
          ? { configured: true, traffic: false }
          : { state: "connected", autoConnect: true, authFailures: 0 },
      );
    };
    const screen = await render(
      <EnvironmentVpnRow environmentId={EnvironmentId.make("target")} label="gateway" connected />,
    );
    return {
      screen,
      actions,
      [Symbol.asyncDispose]: async () => {
        await screen.unmount();
        globalThis.fetch = originalFetch;
      },
    };
  };

  it("shows for a standard pairing of the target when this server grants both", async () => {
    await using row = await rowFor(AuthAdministrativeClientScopes, AuthStandardClientScopes);
    await expect.element(row.screen.getByText("Connected")).toBeVisible();
    expect(row.actions).toEqual(["configured", "status"]);
  });

  it("asks nothing for a read-only target or a server session without both grants", async () => {
    for (const [executor, target] of [
      [AuthAdministrativeClientScopes, readOnly],
      [AuthStandardClientScopes, AuthStandardClientScopes],
      [[...readOnly, "relay:configure"], AuthStandardClientScopes],
    ] as const) {
      await using row = await rowFor(executor, target);
      await expect.element(row.screen.getByRole("region")).not.toBeInTheDocument();
      expect(row.actions).toEqual([]);
    }
  });
});
