// oxlint-disable effecttsgo/global-fetch-in-effect -- exercises real HTTP power endpoint against a live Node HTTP server.
// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  AuthAdministrativeClientScopes,
  AuthRelayConfigureScope,
  AuthStandardClientScopes,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import { describe, expect } from "vite-plus/test";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  HOST_POWER_PATH,
  HostPowerCommandError,
  makeHostPowerRouteLayer,
  resolveHostPowerCommand,
  type HostPowerAction,
  type HostPowerCommand,
  type HostPowerExecutor,
} from "./hostPowerHttp.cn.ts";

const SESSION = {
  sessionId: AuthSessionId.make("power-test"),
  subject: "power-test",
  method: "bearer-access-token" as const,
};

const serve = (options: {
  readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
  readonly authFails?: boolean;
  readonly delayMs?: number;
  readonly platform?: NodeJS.Platform;
  readonly execute?: HostPowerExecutor;
}) =>
  Effect.gen(function* () {
    const routeLayer = makeHostPowerRouteLayer({
      delayMs: options.delayMs ?? 0,
      platform: options.platform ?? "darwin",
      execute: options.execute ?? (() => Effect.void),
    });
    const services = yield* Layer.build(
      HttpRouter.serve(routeLayer, { disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provide(
          Layer.mock(EnvironmentAuth.EnvironmentAuth, {
            authenticateWebSocketUpgrade: () =>
              options.authFails === true
                ? Effect.fail(
                    new EnvironmentAuth.ServerAuthInvalidCredentialError({ diagnostic: "no" }),
                  )
                : Effect.succeed({
                    ...SESSION,
                    scopes: options.scopes ?? AuthAdministrativeClientScopes,
                  }),
          }),
        ),
        Layer.provideMerge(NodeServices.layer),
      ),
    );
    const server = Context.get(services, HttpServer.HttpServer);
    const origin = HttpServer.formatAddress(server.address).replace(/^http:\/\//, "");
    return { origin };
  });

describe("resolveHostPowerCommand", () => {
  it("maps restart and shutdown commands per platform", () => {
    expect(resolveHostPowerCommand("win32", "restart")).toEqual({
      command: "shutdown",
      args: ["/r", "/t", "0"],
    });
    expect(resolveHostPowerCommand("win32", "shutdown")).toEqual({
      command: "shutdown",
      args: ["/s", "/t", "0"],
    });
    expect(resolveHostPowerCommand("darwin", "restart")).toEqual({
      command: "osascript",
      args: ["-e", 'tell application "System Events" to restart'],
    });
    expect(resolveHostPowerCommand("darwin", "shutdown")).toEqual({
      command: "osascript",
      args: ["-e", 'tell application "System Events" to shut down'],
    });
    expect(resolveHostPowerCommand("linux", "restart")).toEqual({
      command: "systemctl",
      args: ["reboot"],
    });
    expect(resolveHostPowerCommand("linux", "shutdown")).toEqual({
      command: "systemctl",
      args: ["poweroff"],
    });
    expect(resolveHostPowerCommand("aix", "restart")).toBeNull();
  });
});

describe("hostPowerHttp", () => {
  it.live(
    "enforces auth, admin scope, request validation, 202 before execution, and failure resilience",
    () =>
      Effect.gen(function* () {
        const executed: Array<{
          readonly command: HostPowerCommand;
          readonly action: HostPowerAction;
        }> = [];
        let notifyExecuted: (() => void) | null = null;
        const nextExecution = () =>
          new Promise<void>((resolve) => {
            notifyExecuted = resolve;
          });

        const unauth = yield* serve({
          authFails: true,
          execute: (command, action) =>
            Effect.sync(() => {
              executed.push({ command, action });
            }),
        });
        const unauthRes = yield* Effect.promise(() =>
          fetch(`http://${unauth.origin}${HOST_POWER_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "restart" }),
          }),
        );
        expect(unauthRes.status).toBe(401);
        expect(executed).toEqual([]);

        const standardClient = yield* serve({
          scopes: AuthStandardClientScopes,
          execute: (command, action) =>
            Effect.sync(() => {
              executed.push({ command, action });
            }),
        });
        const standardRes = yield* Effect.promise(() =>
          fetch(`http://${standardClient.origin}${HOST_POWER_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "restart" }),
          }),
        );
        expect(standardRes.status).toBe(403);
        expect(executed).toEqual([]);

        const adminServer = yield* serve({
          scopes: [AuthRelayConfigureScope],
          delayMs: 30,
          platform: "linux",
          execute: (command, action) =>
            Effect.sync(() => {
              executed.push({ command, action });
              notifyExecuted?.();
            }),
        });

        const badBodyRes = yield* Effect.promise(() =>
          fetch(`http://${adminServer.origin}${HOST_POWER_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "hibernate" }),
          }),
        );
        expect(badBodyRes.status).toBe(400);
        expect(executed).toEqual([]);

        const malformedRes = yield* Effect.promise(() =>
          fetch(`http://${adminServer.origin}${HOST_POWER_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{not-json",
          }),
        );
        expect(malformedRes.status).toBe(400);
        expect(executed).toEqual([]);

        const unsupported = yield* serve({ platform: "aix" });
        const unsupportedRes = yield* Effect.promise(() =>
          fetch(`http://${unsupported.origin}${HOST_POWER_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "shutdown" }),
          }),
        );
        expect(unsupportedRes.status).toBe(501);

        const waitRestart = nextExecution();
        const restartRes = yield* Effect.promise(() =>
          fetch(`http://${adminServer.origin}${HOST_POWER_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "restart" }),
          }),
        );
        expect(restartRes.status).toBe(202);
        const restartJson = yield* Effect.promise(() => restartRes.json());
        expect(restartJson).toEqual({ ok: true, action: "restart", delayMs: 30 });
        // Response arrives before the delayed command executes.
        expect(executed).toEqual([]);
        yield* Effect.promise(() => waitRestart);
        expect(executed).toEqual([
          { command: { command: "systemctl", args: ["reboot"] }, action: "restart" },
        ]);

        const waitShutdown = nextExecution();
        const shutdownRes = yield* Effect.promise(() =>
          fetch(`http://${adminServer.origin}${HOST_POWER_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "shutdown" }),
          }),
        );
        expect(shutdownRes.status).toBe(202);
        yield* Effect.promise(() => waitShutdown);
        expect(executed).toEqual([
          { command: { command: "systemctl", args: ["reboot"] }, action: "restart" },
          { command: { command: "systemctl", args: ["poweroff"] }, action: "shutdown" },
        ]);

        let failingFinished: (() => void) | null = null;
        const waitFail = new Promise<void>((resolve) => {
          failingFinished = resolve;
        });
        const failingServer = yield* serve({
          delayMs: 10,
          execute: () =>
            Effect.fail(
              new HostPowerCommandError({
                command: "osascript",
                exitCode: 1,
                stderr: "simulated failure",
              }),
            ).pipe(Effect.ensuring(Effect.sync(() => failingFinished?.()))),
        });
        const failingRes = yield* Effect.promise(() =>
          fetch(`http://${failingServer.origin}${HOST_POWER_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "restart" }),
          }),
        );
        expect(failingRes.status).toBe(202);
        yield* Effect.promise(() => waitFail);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
