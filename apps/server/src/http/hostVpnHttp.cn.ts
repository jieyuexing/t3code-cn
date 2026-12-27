import { AuthRelayConfigureScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { authenticateMediaRequest, failEnvironmentScopeRequired } from "../auth/http.ts";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import {
  readVpnSample,
  shareInFlight,
  type HostVpnRunner,
  type HostVpnTunnel,
  type VpnSample,
} from "./hostVpnTraffic.cn.ts";

// Human-only route, never an MCP tool: turning a VPN off can cut off other machines.
export const HOST_VPN_PATH = "/api/cn/host/vpn";
/** In the server's state directory, keyed by environment id. See `fork-notes/settings-panels.md`. */
export const HOST_VPN_CONFIG_FILE = "cn-vpn-switch.json";

// These values end up on an ssh command line or in a PowerShell literal, so none may start an
// option or leave its quotes.
const TaskName = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/u));
const Ipv4Prefix = Schema.String.check(
  Schema.isPattern(
    /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\/(?:[1-9]|[12]\d|3[0-2])$/u,
  ),
);
const Tunnel = Schema.Struct({
  adapter: Schema.String.check(
    Schema.isPattern(/^\{[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}\}$/u),
  ),
  // Every one must be on the adapter, which tells this tunnel from another line that reuses it.
  routes: Schema.NonEmptyArray(Ipv4Prefix),
});
const Target = Schema.Struct({
  ssh: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,127}$/u)),
  script: Schema.String.check(
    Schema.isPattern(/^[A-Za-z]:\\(?:[A-Za-z0-9_ .-]+\\)*[A-Za-z0-9_.-]+\.ps1$/u),
  ),
  /** The two scheduled tasks the switch enables and disables together. */
  tasks: Schema.Tuple([TaskName, TaskName]),
  /** Without it there is no traffic or connection view. */
  tunnel: Schema.optionalKey(Tunnel),
});
export type HostVpnTarget = typeof Target.Type;

const decodeConfig = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Target)),
);
const decodeRequest = Schema.decodeUnknownOption(
  Schema.Struct({
    environmentId: Schema.String,
    action: Schema.Literals(["configured", "status", "on", "off", "traffic", "flows"]),
  }),
);

export type HostVpnCommand = "status" | "on" | "off";

export type HostVpnExecutor = (
  target: HostVpnTarget,
  command: HostVpnCommand,
) => Effect.Effect<
  { readonly code: number | null; readonly stdout: string },
  ProcessRunner.ProcessRunError
>;

function sshArgs(target: HostVpnTarget, remoteCommand: string): ReadonlyArray<string> {
  return [
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=8",
    "-o",
    "ServerAliveInterval=5",
    "-o",
    "ServerAliveCountMax=3",
    "-o",
    "ClearAllForwardings=yes",
    "-o",
    "RequestTTY=no",
    "--",
    target.ssh,
    remoteCommand,
  ];
}

export function hostVpnSshArgs(
  target: HostVpnTarget,
  command: HostVpnCommand,
): ReadonlyArray<string> {
  return sshArgs(
    target,
    `powershell -NoProfile -ExecutionPolicy Bypass -File "${target.script}" ${command}`,
  );
}

export interface HostVpnStatus {
  /** `abnormal`: the script answered, but its two tasks do not say one consistent thing. */
  readonly state: "connected" | "disconnected" | "abnormal" | "unknown";
  /** Both scheduled tasks are enabled, so it connects and reconnects on its own. */
  readonly autoConnect: boolean;
  readonly authFailures: number;
}

const UNKNOWN_STATUS: HostVpnStatus = { state: "unknown", autoConnect: false, authFailures: 0 };
const ABNORMAL_STATUS: HostVpnStatus = { state: "abnormal", autoConnect: false, authFailures: 0 };

/**
 * Reads the head of the switch script's `status` report: the two task lines, `openvpn.exe: N`,
 * any `TAP:` lines, `tunnel:` and an optional `auth failures: N`. The log tail after it is never
 * read or passed on.
 */
export function parseHostVpnStatus(
  stdout: string,
  tasks: readonly [string, string],
): HostVpnStatus {
  const lines = stdout.replaceAll("\r", "").split("\n");
  const states = new Map(
    lines.slice(0, 2).flatMap((line) => {
      const match = /^([\w.-]+): (Running|Ready|Queued|Disabled)$/u.exec(line);
      return match ? [[match[1], match[2]] as const] : [];
    }),
  );
  const [first, second] = tasks.map((task) => states.get(task));
  let index = 2;
  if (!/^openvpn\.exe: \d+$/u.test(lines[index++] ?? "")) return ABNORMAL_STATUS;
  while (lines[index]?.startsWith("TAP: ")) index++;
  const tunnel = /^tunnel: (OK|DOWN|off)\b/u.exec(lines[index] ?? "")?.[1];
  if (first === undefined || second === undefined || tunnel === undefined) return ABNORMAL_STATUS;
  if ((first === "Disabled") !== (second === "Disabled")) return ABNORMAL_STATUS;
  return {
    state: tunnel === "OK" ? "connected" : "disconnected",
    autoConnect: first !== "Disabled",
    authFailures: Number(/^auth failures: (\d+)$/u.exec(lines[index + 1] ?? "")?.[1] ?? 0),
  };
}

const jsonResponse = (status: number, body: object) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: { "cache-control": "no-store" } });

export const makeHostVpnRouteLayer = (
  options: { readonly execute?: HostVpnExecutor; readonly run?: HostVpnRunner } = {},
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const runner = yield* ProcessRunner.ProcessRunner;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const platform = yield* HostProcess.Platform;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const configPath = path.join(stateDir, HOST_VPN_CONFIG_FILE);
      const changing = new Set<string>();

      const run: HostVpnRunner =
        options.run ??
        ((input) => runner.run({ ...input, maxOutputBytes: 1024 * 1024, outputMode: "truncate" }));
      const sshCommand = platform === "win32" ? "ssh.exe" : "ssh";

      const execute: HostVpnExecutor =
        options.execute ??
        ((target, command) =>
          run({
            command: sshCommand,
            args: hostVpnSshArgs(target, command),
            // `on` itself waits up to a minute for the tunnel.
            timeout: command === "status" ? "30 seconds" : "150 seconds",
          }));

      // Windows that ask while a sample is being taken share it instead of opening more sessions.
      const sharedSample = shareInFlight<VpnSample | null>();
      const sample = (target: HostVpnTarget, tunnel: HostVpnTunnel, flows: boolean) =>
        sharedSample(
          JSON.stringify([target.ssh, tunnel.adapter, tunnel.routes, flows]),
          readVpnSample({
            tunnel,
            run,
            sshCommand,
            sshArgs: sshArgs(target, "powershell -NoProfile -NonInteractive -Command -"),
            target: target.ssh,
            platform,
            flows,
          }),
        );

      const readTarget = Effect.fn("HostVpnHttp.readTarget")(function* (environmentId: string) {
        const raw = yield* fileSystem.readFileString(configPath).pipe(Effect.option);
        if (Option.isNone(raw)) return undefined;
        const config = decodeConfig(raw.value);
        if (Option.isNone(config)) {
          yield* Effect.logWarning("VPN switch settings are not valid and were ignored", {
            file: HOST_VPN_CONFIG_FILE,
          });
          return undefined;
        }
        return Object.hasOwn(config.value, environmentId) ? config.value[environmentId] : undefined;
      });

      // SSH errors can name hosts and paths, so only the command and exit code are logged.
      const attempt = (target: HostVpnTarget, command: HostVpnCommand) =>
        execute(target, command).pipe(
          Effect.result,
          Effect.tap((result) =>
            Result.isSuccess(result) && result.success.code === 0
              ? Effect.void
              : Effect.logWarning("VPN switch command did not succeed", {
                  command,
                  code: Result.isSuccess(result) ? result.success.code : null,
                }),
          ),
        );

      const readStatus = (target: HostVpnTarget) =>
        attempt(target, "status").pipe(
          Effect.map((result) =>
            Result.isSuccess(result) && result.success.code === 0
              ? parseHostVpnStatus(result.success.stdout, target.tasks)
              : UNKNOWN_STATUS,
          ),
        );

      const change = (target: HostVpnTarget, command: "on" | "off") => {
        const key = `${target.ssh}\n${target.script}`;
        return Effect.acquireUseRelease(
          Effect.sync(() => {
            if (changing.has(key)) return false;
            changing.add(key);
            return true;
          }),
          Effect.fnUntraced(function* (acquired) {
            if (!acquired) return jsonResponse(409, { error: "busy" });
            const result = yield* attempt(target, command);
            const status = yield* readStatus(target);
            const code = Result.isSuccess(result) ? result.success.code : null;
            if (code === 0) return jsonResponse(200, status);
            // `on` exits 2 when the tunnel is still down after its wait; a run cut off here may
            // still be going on the other machine.
            const timedOut =
              command === "on" &&
              (code === 2 ||
                (Result.isFailure(result) && result.failure._tag === "ProcessTimeoutError"));
            return jsonResponse(200, { ...status, failed: timedOut ? "timeout" : "error" });
          }),
          (acquired) => Effect.sync(() => void (acquired && changing.delete(key))),
        );
      };

      const handle = Effect.fn("HostVpnHttp.handle")(function* () {
        // This server holds the SSH keys, so every action needs both grants on this session.
        const session = yield* authenticateMediaRequest(AuthRelayConfigureScope);
        if (!session.scopes.includes(AuthTerminalOperateScope)) {
          return yield* failEnvironmentScopeRequired(AuthTerminalOperateScope);
        }
        const request = yield* HttpServerRequest.HttpServerRequest;
        const parsed = Option.flatMap(
          yield* request.json.pipe(
            Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(4 * 1024)),
            Effect.option,
          ),
          decodeRequest,
        );
        if (Option.isNone(parsed)) {
          return jsonResponse(400, { error: "The request body is not valid." });
        }

        const { environmentId, action } = parsed.value;
        const target = yield* readTarget(environmentId);
        if (action === "configured") {
          return jsonResponse(200, {
            configured: target !== undefined,
            traffic: target?.tunnel !== undefined,
          });
        }
        if (target === undefined) return jsonResponse(404, { error: "not_configured" });
        if (action === "traffic" || action === "flows") {
          if (target.tunnel === undefined) return jsonResponse(404, { error: "not_configured" });
          return jsonResponse(200, {
            sample: yield* sample(target, target.tunnel, action === "flows"),
          });
        }

        if (action === "status") {
          return changing.has(`${target.ssh}\n${target.script}`)
            ? jsonResponse(409, { error: "busy" })
            : jsonResponse(200, yield* readStatus(target));
        }
        // Detached: a client that goes away must not stop the script halfway through.
        return yield* change(target, action).pipe(
          Effect.interruptible,
          Effect.forkDetach,
          Effect.flatMap(Fiber.join),
        );
      });

      return HttpRouter.add("POST", HOST_VPN_PATH, Effect.interruptible(handle()));
    }),
  ).pipe(Layer.provide(ProcessRunner.layer));

export const hostVpnRouteLayer = makeHostVpnRouteLayer();
