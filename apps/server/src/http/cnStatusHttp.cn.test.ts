// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { AuthDiagnosticsReadScope, type AuthEnvironmentScope } from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { CN_DISPATCH_BALANCER_FILE } from "../mcp/dispatchBalancer.cn.ts";
import { CN_STATUS_PATH, cnStatusRouteLayer } from "./cnStatusHttp.cn.ts";

const SESSION = {
  sessionId: AuthSessionId.make("cn-status-test"),
  subject: "cn-status-test",
  method: "bearer-access-token" as const,
};

const serve = (options: {
  readonly root: string;
  readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
  readonly files?: (stateDir: string) => Record<string, unknown>;
}) =>
  Effect.gen(function* () {
    const serverConfig = yield* Layer.build(
      ServerConfig.layerTest(options.root, { prefix: "t3-cn-status-" }),
    );
    const { stateDir } = Context.get(serverConfig, ServerConfig.ServerConfig);
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(stateDir, { recursive: true });
    for (const [file, contents] of Object.entries(options.files?.(stateDir) ?? {})) {
      yield* fs.writeFileString(file, JSON.stringify(contents));
    }
    const session = { ...SESSION, scopes: options.scopes ?? [AuthDiagnosticsReadScope] };

    const services = yield* Layer.build(
      HttpRouter.serve(cnStatusRouteLayer, { disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provide(Layer.succeedContext(serverConfig)),
        Layer.provide(NodeServices.layer),
        Layer.provide(
          Layer.mock(EnvironmentAuth.EnvironmentAuth, {
            authenticateWebSocketUpgrade: () => Effect.succeed(session),
            authenticateHttpRequest: () => Effect.succeed(session),
          }),
        ),
      ),
    );
    const server = Context.get(services, HttpServer.HttpServer);
    const origin = HttpServer.formatAddress(server.address);
    const client = yield* HttpClient.HttpClient;
    return {
      stateDir,
      get: client.execute(
        HttpClientRequest.get(`http://${origin.replace(/^http:\/\//, "")}${CN_STATUS_PATH}`),
      ),
    };
  });

const withRoot = <A, E, R>(use: (root: string) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      return yield* fs.makeTempDirectory({ prefix: "t3-cn-status-root-" });
    }),
    use,
    (dir) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore);
      }),
  );

describe("GET /api/cn/status", () => {
  it.live("needs diagnostics:read", () =>
    withRoot((root) =>
      Effect.gen(function* () {
        const { get } = yield* serve({ root, scopes: [] });
        expect((yield* get).status).toBe(403);
      }).pipe(Effect.provide(FetchHttpClient.layer)),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("reports the dispatch files as they are on disk", () =>
    withRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const policyPath = path.join(root, "dispatch.json");
        const { get, stateDir } = yield* serve({
          root,
          files: (stateDir) => ({
            [path.join(stateDir, CN_DISPATCH_BALANCER_FILE)]: {
              version: 1,
              enabled: true,
              modelpaceEntry: "/unused/modelpace.mjs",
              configPath: policyPath,
              multiDevice: { enabled: true, respectClientSettings: true },
            },
            [policyPath]: {
              tiers: ["T0", "T1", "T2", "T3", "T4"],
              instances: {},
              slots: { lead: { maxTier: "T1" } },
            },
            [path.join(stateDir, "client-settings.json")]: { loadBalancingEnabled: true },
          }),
        });
        const response = yield* get;
        expect(response.status).toBe(200);
        expect(yield* response.json).toEqual({
          version: 1,
          dispatch: {
            bridgeFile: path.join(stateDir, CN_DISPATCH_BALANCER_FILE),
            configured: true,
            enabled: true,
            configPath: policyPath,
            leadTiers: ["T0", "T1"],
            multiDevice: { enabled: true, respectClientSettings: true, clientLoadBalancing: true },
          },
        });
      }).pipe(Effect.provide(FetchHttpClient.layer)),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("reports spreading as off while the Connections switch it follows is off", () =>
    withRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { get } = yield* serve({
          root,
          files: (stateDir) => ({
            [path.join(stateDir, CN_DISPATCH_BALANCER_FILE)]: {
              version: 1,
              enabled: true,
              multiDevice: { enabled: true, respectClientSettings: true },
            },
            [path.join(stateDir, "client-settings.json")]: { loadBalancingEnabled: false },
          }),
        });
        const body = (yield* (yield* get).json) as { dispatch: { multiDevice: unknown } };
        expect(body.dispatch.multiDevice).toEqual({
          enabled: false,
          respectClientSettings: true,
          clientLoadBalancing: false,
        });
      }).pipe(Effect.provide(FetchHttpClient.layer)),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("says when nothing is configured for dispatch", () =>
    withRoot((root) =>
      Effect.gen(function* () {
        const { get, stateDir } = yield* serve({ root });
        const path = yield* Path.Path;
        expect(yield* (yield* get).json).toEqual({
          version: 1,
          dispatch: {
            bridgeFile: path.join(stateDir, CN_DISPATCH_BALANCER_FILE),
            configured: false,
            enabled: false,
            configPath: null,
            leadTiers: null,
            multiDevice: {
              enabled: false,
              respectClientSettings: null,
              clientLoadBalancing: false,
            },
          },
        });
      }).pipe(Effect.provide(FetchHttpClient.layer)),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});
