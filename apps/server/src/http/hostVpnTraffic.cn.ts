import * as NodeNet from "node:net";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as ProcessRunner from "../processRunner.ts";

// Read-only live view of the switched tunnel: adapter byte counters and TCP connection
// metadata. No packets or payloads, no name lookups, nothing stored or logged.

export interface VpnFlow {
  /** `gateway`: a socket on the switched machine. `server`: one of this server's own, routed through it. */
  readonly source: "gateway" | "server";
  readonly localAddress: string;
  readonly localPort: number;
  readonly remoteAddress: string;
  readonly remotePort: number;
  readonly process: string | null;
  readonly startedAt: number | null;
}

export interface VpnSample {
  /** The machine's clock in milliseconds, for rates between samples. */
  readonly at: number;
  /** Id of the configured tunnel's adapter; empty when that tunnel is not up. */
  readonly adapters: string;
  readonly rxBytes: number;
  readonly txBytes: number;
  /** Present only when asked for. */
  readonly flows?: ReadonlyArray<VpnFlow>;
  /** Whether this server's own connections could be matched to the gateway. */
  readonly serverChecked?: boolean;
}

/** The one tunnel to look at, from the server's own settings. */
export interface HostVpnTunnel {
  readonly adapter: string;
  readonly routes: ReadonlyArray<string>;
}

export type HostVpnRunner = (input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly stdin?: string;
  readonly timeout: "5 seconds" | "15 seconds" | "30 seconds" | "150 seconds";
}) => Effect.Effect<
  { readonly code: number | null; readonly stdout: string },
  ProcessRunner.ProcessRunError
>;

const COUNTERS = [
  // Exactly one Up TAP adapter with the configured id and all its routes; anything else is "not up".
  "$a = @(Get-NetAdapter | Where-Object { $_.InterfaceGuid -eq $want -and $_.InterfaceDescription -like 'TAP-Windows*' -and $_.Status -eq 'Up' })",
  "if ($a.Count -eq 1) { $have = @(Get-NetRoute -InterfaceIndex $a[0].ifIndex -AddressFamily IPv4 | ForEach-Object { $_.DestinationPrefix }); if (@($routes | Where-Object { $have -notcontains $_ }).Count) { $a = @() } } else { $a = @() }",
  // Get-NetAdapterStatistics fails on TAP adapters; the .NET counters work.
  "$n = @([System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object { $a.InterfaceGuid -contains $_.Id })",
  "if ($n.Count -ne $a.Count) { throw 'adapter counters missing' }",
  "$rx = [long]0; $tx = [long]0; foreach ($i in $n) { $s = $i.GetIPStatistics(); $rx += $s.BytesReceived; $tx += $s.BytesSent }",
  "$c = @()",
];

const CONNECTIONS = [
  "$ips = @($n | ForEach-Object { $_.GetIPProperties().UnicastAddresses } | Where-Object { $_.Address.AddressFamily -eq 'InterNetwork' } | ForEach-Object { $_.Address.ToString() })",
  "$names = @{}; Get-Process | ForEach-Object { $names[[int]$_.Id] = $_.ProcessName }",
  "if ($ips.Count) { $c = @(Get-NetTCPConnection -State Established | Where-Object { $ips -contains $_.LocalAddress } | Sort-Object CreationTime -Descending | Select-Object -First 40 | ForEach-Object { @{ la = $_.LocalAddress; lp = $_.LocalPort; ra = $_.RemoteAddress; rp = $_.RemotePort; process = $names[[int]$_.OwningProcess]; startedAt = ([DateTimeOffset]$_.CreationTime).ToUnixTimeMilliseconds() } }) }",
];

/**
 * A fixed read-only PowerShell script for stdin; only the validated tunnel settings vary. One
 * line, so that any failing step ends the run.
 */
export function hostVpnSampleScript(tunnel: HostVpnTunnel, flows: boolean): string {
  const steps = [
    "$ProgressPreference = 'SilentlyContinue'",
    "$ErrorActionPreference = 'Stop'",
    `$want = '${tunnel.adapter}'`,
    `$routes = @(${tunnel.routes.map((route) => `'${route}'`).join(", ")})`,
    ...COUNTERS,
    ...(flows ? CONNECTIONS : []),
    "ConvertTo-Json -Compress -Depth 3 @{ at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); adapters = ($a.InterfaceGuid -join ','); rx = $rx; tx = $tx; connections = $c }",
  ];
  return `try { ${steps.join("; ")} } catch { exit 1 }\n`;
}

const decodeSample = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      at: Schema.Number,
      adapters: Schema.String,
      rx: Schema.Number,
      tx: Schema.Number,
      connections: Schema.Array(
        Schema.Struct({
          la: Schema.String,
          lp: Schema.Number,
          ra: Schema.String,
          rp: Schema.Number,
          process: Schema.NullOr(Schema.String),
          startedAt: Schema.NullOr(Schema.Number),
        }),
      ),
    }),
  ),
);

const decodeTailnet = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      Self: Schema.Struct({ TailscaleIPs: Schema.Array(Schema.String) }),
      Peer: Schema.Record(
        Schema.String,
        Schema.Struct({
          HostName: Schema.String,
          DNSName: Schema.String,
          TailscaleIPs: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
          PrimaryRoutes: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
        }),
      ),
    }),
  ),
);

function subnet(cidr: string) {
  const [network = "", bits = ""] = cidr.split("/");
  const prefix = Number(bits);
  // A /0 (exit node) never says that a destination belongs to the company network.
  if (!NodeNet.isIPv4(network) || !(prefix >= 1 && prefix <= 32)) return [];
  const block = new NodeNet.BlockList();
  block.addSubnet(network, prefix, "ipv4");
  return [{ prefix, contains: (address: string) => block.check(address, "ipv4") }];
}

/**
 * This machine's connections that the tailnet should be routing through the gateway: sent from
 * its own tailnet address, inside the tunnel's routes, and with the gateway as the only node
 * holding the longest advertised prefix. An inference from routes, not an observation on the
 * gateway. Takes `lsof -Fpcn` output; null when the inputs cannot establish it.
 */
export function matchServerFlows(input: {
  readonly gatewayHost: string;
  readonly tailnetStatus: string;
  readonly openSockets: string;
  readonly routes: ReadonlyArray<string>;
}): ReadonlyArray<VpnFlow> | null {
  const status = Option.getOrNull(decodeTailnet(input.tailnetStatus));
  if (status === null || input.openSockets.trim() === "") return null;
  const host = input.gatewayHost.toLowerCase();
  const peers = Object.values(status.Peer);
  const [gateway, ...namesakes] = peers.filter((peer) =>
    [peer.HostName, peer.DNSName.replace(/\.$/u, ""), ...(peer.TailscaleIPs ?? [])].some(
      (name) => name.toLowerCase() === host,
    ),
  );
  if (gateway === undefined || namesakes.length > 0 || !gateway.PrimaryRoutes?.length) return null;

  const tunnel = input.routes.flatMap(subnet);
  const advertised = peers.flatMap((peer) =>
    (peer.PrimaryRoutes ?? []).flatMap(subnet).map((route) => ({ ...route, peer })),
  );
  const onlyViaGateway = (address: string) => {
    const covering = advertised.filter((route) => route.contains(address));
    const longest = Math.max(0, ...covering.map((route) => route.prefix));
    const owners = covering.filter((route) => route.prefix === longest);
    return owners.length > 0 && owners.every((route) => route.peer === gateway);
  };
  const own = new Set(status.Self.TailscaleIPs);
  let process: string | null = null;
  const flows: VpnFlow[] = [];
  for (const line of input.openSockets.split("\n")) {
    if (line.startsWith("c")) process = line.slice(1);
    const match = /^n([\d.]+):(\d+)->([\d.]+):(\d+)$/u.exec(line);
    if (match === null) continue;
    const [, localAddress = "", localPort, remoteAddress = "", remotePort] = match;
    if (!own.has(localAddress) || !NodeNet.isIPv4(remoteAddress)) continue;
    if (!tunnel.some((route) => route.contains(remoteAddress)) || !onlyViaGateway(remoteAddress)) {
      continue;
    }
    flows.push({
      source: "server",
      localAddress,
      localPort: Number(localPort),
      remoteAddress,
      remotePort: Number(remotePort),
      process,
      startedAt: null,
    });
  }
  return flows;
}

/**
 * One run per key at a time: callers that arrive while it is going get its result. The run is
 * detached, so it finishes for the others when the caller that started it goes away.
 */
export function shareInFlight<A>() {
  const running = new Map<string, Deferred.Deferred<A>>();
  return Effect.fnUntraced(function* <R>(key: string, effect: Effect.Effect<A, never, R>) {
    const next = yield* Deferred.make<A>();
    const current = running.get(key);
    if (current !== undefined) return yield* Deferred.await(current);
    running.set(key, next);
    yield* effect.pipe(
      Effect.onExit((exit) =>
        Effect.suspend(() => {
          running.delete(key);
          return Deferred.done(next, exit);
        }),
      ),
      Effect.interruptible,
      Effect.forkDetach,
    );
    return yield* Deferred.await(next);
  });
}

export const readVpnSample = Effect.fn("HostVpnTraffic.read")(function* (input: {
  readonly run: HostVpnRunner;
  readonly sshArgs: ReadonlyArray<string>;
  readonly sshCommand: string;
  readonly target: string;
  readonly platform: NodeJS.Platform;
  readonly tunnel: HostVpnTunnel;
  readonly flows: boolean;
}) {
  const output = (
    command: string,
    args: ReadonlyArray<string>,
    timeout: "5 seconds" | "15 seconds",
    stdin?: string,
  ) =>
    input.run({ command, args, timeout, ...(stdin === undefined ? {} : { stdin }) }).pipe(
      Effect.option,
      Effect.map((result) =>
        Option.isSome(result) && result.value.code === 0 ? result.value.stdout : null,
      ),
    );

  const report = yield* output(
    input.sshCommand,
    input.sshArgs,
    "15 seconds",
    hostVpnSampleScript(input.tunnel, input.flows),
  );
  const decoded =
    report === null ? null : Option.getOrNull(decodeSample(report.trim().split("\n").at(-1)));
  if (decoded === null) return null;
  const sample: VpnSample = {
    at: decoded.at,
    adapters: decoded.adapters,
    rxBytes: decoded.rx,
    txBytes: decoded.tx,
  };
  // Nothing about connections is read on either machine unless the configured tunnel is up.
  if (!input.flows || sample.adapters === "") return sample;

  const gatewayFlows = decoded.connections.map((row): VpnFlow => ({
    source: "gateway",
    localAddress: row.la,
    localPort: row.lp,
    remoteAddress: row.ra,
    remotePort: row.rp,
    process: row.process,
    startedAt: row.startedAt,
  }));
  // macOS only, where `netstat` no longer lists TCP sockets. `lsof` sees this user's processes.
  let serverFlows: ReadonlyArray<VpnFlow> | null = null;
  if (input.platform === "darwin") {
    const [sshConfig, tailnetStatus, openSockets] = yield* Effect.all(
      [
        // `ssh -G` reads local configuration only and connects nowhere.
        output(input.sshCommand, ["-G", "--", input.target], "5 seconds"),
        output("tailscale", ["status", "--json"], "5 seconds"),
        output("lsof", ["-nP", "-a", "-i4TCP", "-sTCP:ESTABLISHED", "-Fpcn"], "5 seconds"),
      ],
      { concurrency: "unbounded" },
    );
    const gatewayHost = /^hostname (\S+)/mu.exec(sshConfig ?? "")?.[1];
    if (gatewayHost !== undefined && tailnetStatus !== null && openSockets !== null) {
      serverFlows = matchServerFlows({
        gatewayHost,
        tailnetStatus,
        openSockets,
        routes: input.tunnel.routes,
      });
    }
  }
  return {
    ...sample,
    flows: [...(serverFlows ?? []), ...gatewayFlows],
    serverChecked: serverFlows !== null,
  } satisfies VpnSample;
});
