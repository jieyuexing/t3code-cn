// oxlint-disable effecttsgo/global-fetch-in-effect -- exercises the real VPN endpoint against a live Node HTTP server.
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  AuthAdministrativeClientScopes,
  AuthOrchestrationReadScope,
  AuthRelayConfigureScope,
  AuthStandardClientScopes,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import { describe, expect } from "vite-plus/test";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  HOST_VPN_CONFIG_FILE,
  HOST_VPN_PATH,
  hostVpnSshArgs,
  makeHostVpnRouteLayer,
  parseHostVpnStatus,
  type HostVpnCommand,
  type HostVpnExecutor,
} from "./hostVpnHttp.cn.ts";
import {
  hostVpnSampleScript,
  matchServerFlows,
  shareInFlight,
  type HostVpnRunner,
} from "./hostVpnTraffic.cn.ts";

const tunnel = {
  adapter: "{00000000-0000-4000-8000-000000000001}",
  routes: ["10.8.0.0/24", "10.20.0.0/16"] as const,
};
const tasks = ["SWITCH-OTP", "SWITCH"] as const;
const target = {
  ssh: "gateway",
  script: "C:\\ProgramData\\vpn\\vpn-switch.ps1",
  tasks: [...tasks] as const,
  tunnel,
};

const report = (states: string | readonly [string, string], probe: string, extra = "") => {
  const [otp, vpn] = typeof states === "string" ? [states, states] : states;
  return `SWITCH-OTP: ${otp}\r\nSWITCH: ${vpn}\r\nopenvpn.exe: 1\r\nTAP: Up\r\ntunnel: ${probe}\r\n${extra}`;
};

const serve = (options: {
  readonly execute?: HostVpnExecutor;
  readonly run?: HostVpnRunner;
  readonly config?: unknown;
}) =>
  Effect.gen(function* () {
    const services = yield* Layer.build(
      HttpRouter.serve(makeHostVpnRouteLayer(options), { disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provideMerge(EnvironmentAuth.layer),
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provide(SqlitePersistence.layerMemory),
        Layer.provide(ServerSecretStore.layer),
        Layer.provide(ServerEnvironment.layerIdentity),
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-cn-vpn-" })),
        Layer.provideMerge(NodeServices.layer),
        Layer.provideMerge(NodePlatformCrypto.layer),
      ),
    );
    const fileSystem = Context.get(services, FileSystem.FileSystem);
    const path = Context.get(services, Path.Path);
    const { stateDir } = Context.get(services, ServerConfig.ServerConfig);
    yield* fileSystem.makeDirectory(stateDir, { recursive: true });
    yield* fileSystem.writeFileString(
      path.join(stateDir, HOST_VPN_CONFIG_FILE),
      JSON.stringify(options.config ?? { desk: target }),
    );
    const auth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
    const issue = (scopes: ReadonlyArray<AuthEnvironmentScope>) => auth.issueSession({ scopes });
    const admin = yield* issue(AuthAdministrativeClientScopes);
    const standard = yield* issue(AuthStandardClientScopes);
    const relayOnly = yield* issue([AuthOrchestrationReadScope, AuthRelayConfigureScope]);
    const terminalOnly = yield* issue([AuthOrchestrationReadScope, AuthTerminalOperateScope]);
    const tokens = {
      admin: admin.token,
      standard: standard.token,
      relayOnly: relayOnly.token,
      terminalOnly: terminalOnly.token,
      ticket: null,
      none: null,
    };
    const server = Context.get(services, HttpServer.HttpServer);
    const url = `${HttpServer.formatAddress(server.address)}${HOST_VPN_PATH}`;
    const { ticket } = yield* auth.issueWebSocketTicket(admin, { use: "media" });
    const ticketUrl = `${url}?wsTicket=${encodeURIComponent(Redacted.value(ticket))}`;
    return (action: string, environmentId = "desk", caller: keyof typeof tokens = "admin") =>
      Effect.promise(async () => {
        const token = tokens[caller];
        const response = await fetch(caller === "ticket" ? ticketUrl : url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(token === null ? {} : { authorization: `Bearer ${token}` }),
          },
          body: JSON.stringify({ environmentId, action }),
        });
        return { status: response.status, body: await response.json() };
      });
  });

// Synthetic addresses only.
const peer = (name: string, address: string, routes: ReadonlyArray<string>) => ({
  HostName: name,
  DNSName: `${name}.example.ts.net.`,
  TailscaleIPs: [address],
  PrimaryRoutes: routes,
});
const tailnet = (gatewayRoutes: ReadonlyArray<string>, otherRoutes: ReadonlyArray<string>) =>
  JSON.stringify({
    Self: { TailscaleIPs: ["100.64.0.1"] },
    Peer: {
      a: peer("gateway", "100.64.0.2", gatewayRoutes),
      b: peer("other", "100.64.0.3", otherRoutes),
    },
  });
const tailnetStatus = tailnet(["10.20.0.0/16", "0.0.0.0/0"], ["10.99.0.0/16"]);
const openSockets = [
  "p100",
  "cssh",
  "n100.64.0.1:50001->10.20.1.5:443",
  "n100.64.0.1:50002->10.99.1.5:443",
  "n100.64.0.1:50003->198.51.100.7:443",
  "p101",
  "cproxy",
  "n192.0.2.10:50004->10.20.1.6:443",
].join("\n");
const match = (status: string, gatewayHost = "100.64.0.2", sockets = openSockets) =>
  matchServerFlows({ gatewayHost, tailnetStatus: status, openSockets: sockets, ...tunnel });
const ports = (status: string) => match(status)?.map((flow) => flow.localPort);
const sampleReport = (adapters: string, connections: ReadonlyArray<unknown>) =>
  JSON.stringify({ at: 5_000, adapters, rx: 100, tx: 50, connections });

describe("matchServerFlows", () => {
  it("keeps only connections the tailnet routes through the configured gateway", () => {
    for (const gatewayHost of ["100.64.0.2", "gateway.example.ts.net"]) {
      expect(
        match(tailnetStatus, gatewayHost)?.map((flow) => [flow.process, flow.localPort]),
      ).toEqual([["ssh", 50001]]);
    }
    expect(match(tailnetStatus, "10.0.0.1")).toBeNull();
    expect(match("")).toBeNull();
    // A socket listing that says nothing is not the same as no connections.
    expect(match(tailnetStatus, "100.64.0.2", "")).toBeNull();
    // A gateway that advertises no route cannot be confirmed.
    expect(match(tailnet([], ["10.99.0.0/16"]))).toBeNull();
  });

  it("gives a destination to the node with the longest prefix, and to none when two tie", () => {
    // Another machine's narrower /24 takes the destination from the gateway's /16.
    expect(ports(tailnet(["10.20.0.0/16"], ["10.20.1.0/24"]))).toEqual([]);
    expect(ports(tailnet(["10.20.0.0/16"], ["10.20.7.0/24"]))).toEqual([50001]);
    expect(ports(tailnet(["10.20.1.0/24"], ["10.20.0.0/16"]))).toEqual([50001]);
    expect(ports(tailnet(["10.20.0.0/16"], ["10.20.0.0/16"]))).toEqual([]);
    // The gateway's routes outside the tunnel's own never count.
    expect(ports(tailnet(["10.99.0.0/16"], []))).toEqual([]);
  });
});

describe("parseHostVpnStatus", () => {
  const status = (stdout: string) => parseHostVpnStatus(stdout, tasks);
  const off = { autoConnect: false, authFailures: 0 };

  it("separates the tunnel from whether it reconnects on its own, and drops log lines", () => {
    expect(status(report("Running", "OK (10.0.0.1 answers)"))).toEqual({
      state: "connected",
      autoConnect: true,
      authFailures: 0,
    });
    expect(
      status(report("Ready", "DOWN (no reply)", "auth failures: 3\r\nSWITCH: Disabled\r\n")),
    ).toEqual({ state: "disconnected", autoConnect: true, authFailures: 3 });
    expect(status(report("Disabled", "off", "log\r\nauth failures: 9\r\n"))).toEqual({
      state: "disconnected",
      ...off,
    });
  });

  it("never reports on for a report whose two tasks are missing, unknown or disagree", () => {
    const abnormal = { state: "abnormal", ...off };
    expect(status(report(["Running", "Disabled"], "OK (ok)"))).toEqual(abnormal);
    expect(status(report(["Unknown", "Running"], "OK (ok)"))).toEqual(abnormal);
    expect(status("SWITCH: Running\r\nopenvpn.exe: 1\r\ntunnel: OK (ok)\r\n")).toEqual(abnormal);
    // Lines that only appear later, such as in the log tail, are not the report.
    expect(
      status("Access is denied.\r\nSWITCH-OTP: Running\r\nSWITCH: Running\r\ntunnel: OK\r\n"),
    ).toEqual(abnormal);
    expect(parseHostVpnStatus(report("Running", "OK (ok)"), ["OTHER-OTP", "OTHER"])).toEqual(
      abnormal,
    );
  });
});

describe("hostVpnSampleScript", () => {
  it("reads one configured adapter only when all its routes are there", () => {
    const script = hostVpnSampleScript(tunnel, true);
    expect(script).toContain(`$want = '${tunnel.adapter}'`);
    expect(script).toContain("$routes = @('10.8.0.0/24', '10.20.0.0/16')");
    expect(script).toContain("$_.InterfaceGuid -eq $want");
    expect(script).toContain("$have -notcontains $_");
    expect(script.trim().split("\n")).toHaveLength(1);
    expect(hostVpnSampleScript(tunnel, false)).not.toContain("Get-NetTCPConnection");
  });
});

describe("hostVpnSshArgs", () => {
  it("ends option parsing before the host and fixes the remote command", () => {
    expect(hostVpnSshArgs(target, "off").slice(-3)).toEqual([
      "--",
      "gateway",
      'powershell -NoProfile -ExecutionPolicy Bypass -File "C:\\ProgramData\\vpn\\vpn-switch.ps1" off',
    ]);
  });
});

describe("hostVpnHttp", () => {
  it.live("needs both grants on this server for every action", () =>
    Effect.gen(function* () {
      const calls: HostVpnCommand[] = [];
      const execute: HostVpnExecutor = (_target, command) =>
        Effect.sync(() => {
          calls.push(command);
          return { code: 0, stdout: report("Running", "OK (ok)") };
        });
      const request = yield* serve({ execute });
      for (const action of ["configured", "status", "on", "off", "traffic", "flows"]) {
        expect((yield* request(action, "desk", "none")).status).toBe(401);
        // Standard pairing has no relay grant; a relay grant alone has no terminal grant.
        for (const caller of ["standard", "relayOnly", "terminalOnly"] as const) {
          expect((yield* request(action, "desk", caller)).status).toBe(403);
        }
      }
      expect(calls).toEqual([]);
      expect((yield* request("status", "desk", "ticket")).status).toBe(200);
      expect(calls).toEqual(["status"]);
    }).pipe(Effect.scoped),
  );

  it.live("runs nothing for another machine or for settings that could inject a command", () =>
    Effect.gen(function* () {
      const calls: HostVpnCommand[] = [];
      const execute: HostVpnExecutor = (_target, command) =>
        Effect.sync(() => {
          calls.push(command);
          return { code: 0, stdout: "" };
        });
      const request = yield* serve({ execute });
      expect((yield* request("configured")).body).toEqual({ configured: true, traffic: true });
      for (const environmentId of ["other", "__proto__", "constructor"]) {
        expect((yield* request("configured", environmentId)).body).toEqual({
          configured: false,
          traffic: false,
        });
        expect((yield* request("off", environmentId)).status).toBe(404);
      }
      expect((yield* request("reboot")).status).toBe(400);
      for (const unsafe of [
        { ...target, ssh: "-oProxyCommand=id" },
        { ...target, script: 'C:\\x.ps1" ; shutdown /s ; ".ps1' },
        { ...target, tasks: ["SWITCH-OTP", "a b"] },
        { ...target, tunnel: { ...tunnel, adapter: "'; shutdown /s; '" } },
        { ...target, tunnel: { ...tunnel, routes: ["10.0.0.0/8'; shutdown /s; '"] } },
        { ...target, tunnel: { ...tunnel, routes: [] } },
      ]) {
        const injected = yield* serve({ execute, config: { desk: unsafe } });
        expect((yield* injected("off")).status).toBe(404);
      }
      const plain = yield* serve({ execute, config: { desk: { ...target, tunnel: undefined } } });
      expect((yield* plain("configured")).body).toEqual({ configured: true, traffic: false });
      expect((yield* plain("flows")).status).toBe(404);
      expect(calls).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.live("re-reads the state after on and off, and reports a failed run before recovering", () =>
    Effect.gen(function* () {
      let enabled = true;
      let broken = false;
      const calls: HostVpnCommand[] = [];
      const execute: HostVpnExecutor = (_target, command) =>
        Effect.sync(() => {
          calls.push(command);
          if (broken && command !== "status") return { code: 1, stdout: "Access is denied." };
          if (command === "off") enabled = false;
          if (command === "on") enabled = true;
          return {
            // The script exits 2 when the tunnel is still down after `on`.
            code: command === "on" ? 2 : 0,
            stdout: report(enabled ? "Running" : "Disabled", "DOWN (no reply)", "secret log\r\n"),
          };
        });
      const request = yield* serve({ execute });

      expect((yield* request("off")).body).toEqual({
        state: "disconnected",
        autoConnect: false,
        authFailures: 0,
      });
      expect((yield* request("on")).body).toEqual({
        state: "disconnected",
        autoConnect: true,
        authFailures: 0,
        failed: "timeout",
      });
      expect(calls).toEqual(["off", "status", "on", "status"]);

      broken = true;
      expect((yield* request("off")).body).toEqual({
        state: "disconnected",
        autoConnect: true,
        authFailures: 0,
        failed: "error",
      });
      broken = false;
      expect((yield* request("off")).body).toEqual({
        state: "disconnected",
        autoConnect: false,
        authFailures: 0,
      });
    }).pipe(Effect.scoped),
  );

  it.live("lets one change run at a time and accepts the next one afterwards", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const calls: HostVpnCommand[] = [];
      const execute: HostVpnExecutor = (_target, command) =>
        Effect.gen(function* () {
          calls.push(command);
          if (command === "on" && calls.length === 1) {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
          }
          return { code: 0, stdout: report("Running", "OK (ok)") };
        });
      const request = yield* serve({ execute });

      const first = yield* request("on").pipe(Effect.forkChild);
      yield* Deferred.await(started);
      expect((yield* request("off")).status).toBe(409);
      expect((yield* request("status")).status).toBe(409);
      expect(calls).toEqual(["on"]);

      yield* Deferred.succeed(release, undefined);
      expect((yield* Fiber.join(first)).status).toBe(200);
      expect((yield* request("off")).status).toBe(200);
      expect(calls).toEqual(["on", "status", "off", "status"]);
    }).pipe(Effect.scoped),
  );

  it.effect("shares a sample that is already being taken", () =>
    Effect.gen(function* () {
      const share = shareInFlight<number>();
      const gate = yield* Deferred.make<number>();
      const ask = (answer: Effect.Effect<number>) =>
        share("desk", answer).pipe(Effect.forkChild({ startImmediately: true }));
      const first = yield* ask(Deferred.await(gate));
      const second = yield* ask(Effect.succeed(2));
      yield* Deferred.succeed(gate, 1);
      expect([yield* Fiber.join(first), yield* Fiber.join(second)]).toEqual([1, 1]);
      expect(yield* share("desk", Effect.succeed(3))).toBe(3);
    }),
  );

  it.live("keeps concurrent samples separate for routes sharing an adapter", () =>
    Effect.gen(function* () {
      const other = { ...tunnel, routes: ["198.51.100.0/24"] };
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const run: HostVpnRunner = ({ stdin }) =>
        Effect.gen(function* () {
          if (stdin === hostVpnSampleScript(tunnel, false)) {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
            return { code: 0, stdout: sampleReport(tunnel.adapter, []) };
          }
          return { code: 0, stdout: sampleReport("", []) };
        });
      const request = yield* serve({
        run,
        config: { desk: target, other: { ...target, tunnel: other } },
      });
      const first = yield* request("traffic").pipe(Effect.forkChild);
      yield* Deferred.await(started);
      const second = yield* request("traffic", "other").pipe(
        Effect.timeout("2 seconds"),
        Effect.ensuring(Deferred.succeed(release, undefined)),
      );
      expect(second.body).toMatchObject({ sample: { adapters: "" } });
      expect((yield* Fiber.join(first)).body).toMatchObject({
        sample: { adapters: tunnel.adapter },
      });
    }).pipe(Effect.scoped),
  );

  it.live("samples with a fixed script, and only for callers who may", () =>
    Effect.gen(function* () {
      const seen: Array<{ command: string; args: ReadonlyArray<string>; stdin?: string }> = [];
      let fail = false;
      let adapters = tunnel.adapter;
      const run: HostVpnRunner = (input) =>
        Effect.sync(() => {
          seen.push(input);
          if (fail) return { code: 1, stdout: "" };
          if (input.command === "tailscale") return { code: 0, stdout: tailnetStatus };
          if (input.command === "lsof") return { code: 0, stdout: openSockets };
          if (input.args[0] === "-G") return { code: 0, stdout: "hostname 100.64.0.2\n" };
          return {
            code: 0,
            stdout: sampleReport(
              adapters,
              adapters !== "" && input.stdin === hostVpnSampleScript(tunnel, true)
                ? [{ la: "10.8.0.2", lp: 1, ra: "10.20.1.9", rp: 22, process: "x", startedAt: 1 }]
                : [],
            ),
          };
        });
      const request = yield* serve({ run });

      expect((yield* request("traffic", "desk", "standard")).status).toBe(403);
      expect((yield* request("flows", "desk", "none")).status).toBe(401);
      expect((yield* request("flows", "other")).status).toBe(404);
      expect(seen).toEqual([]);

      expect((yield* request("traffic")).body).toEqual({
        sample: { at: 5_000, adapters: tunnel.adapter, rxBytes: 100, txBytes: 50 },
      });
      expect(seen).toHaveLength(1);
      expect(seen[0]?.stdin).toBe(hostVpnSampleScript(tunnel, false));
      expect(seen[0]?.args.slice(-2)).toEqual([
        "gateway",
        "powershell -NoProfile -NonInteractive -Command -",
      ]);

      const flows = (yield* request("flows")).body as {
        sample: { serverChecked: boolean; flows: Array<{ source: string; localPort: number }> };
      };
      expect(flows.sample.serverChecked).toBe(true);
      expect(flows.sample.flows.map((flow) => [flow.source, flow.localPort])).toEqual([
        ["server", 50001],
        ["gateway", 1],
      ]);

      // The configured tunnel is not up: nothing about connections is read on this machine.
      adapters = "";
      seen.length = 0;
      expect((yield* request("flows")).body).toEqual({
        sample: { at: 5_000, adapters: "", rxBytes: 100, txBytes: 50 },
      });
      expect(seen.map((input) => input.command)).toEqual([expect.stringMatching(/^ssh/u)]);

      fail = true;
      expect((yield* request("traffic")).body).toEqual({ sample: null });
    }).pipe(Effect.provideService(HostProcess.Platform, "darwin"), Effect.scoped),
  );
});
