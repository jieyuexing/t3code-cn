// oxlint-disable effecttsgo/node-builtin-import -- builds hostile folders (links, oversized files) and checks hashes independently.
// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): same single auth mock as cnRailHttp.cn.test.ts.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import {
  MAX_PLUGIN_CODE_BYTES,
  PLUGINS_PATH,
  PLUGINS_STATE_FILE,
  pluginsRouteLayer,
} from "./pluginsHttp.cn.ts";

const OPERATE = [AuthOrchestrationReadScope, AuthOrchestrationOperateScope];
const CODE = "exports.activate = () => {};";

interface Listed {
  readonly id: string;
  readonly version: string;
  readonly enabled: boolean;
  readonly sha256: string | null;
  readonly error: string | null;
}

const setup = (scopes: ReadonlyArray<AuthEnvironmentScope> | null = OPERATE) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cn-plugins-" });
    const config = yield* Layer.build(ServerConfig.layerTest(root, { prefix: "state-" }));
    const { stateDir } = Context.get(config, ServerConfig.ServerConfig);
    const pluginsDir = NodePath.join(stateDir, "plugins");
    const services = yield* Layer.build(
      HttpRouter.serve(pluginsRouteLayer, { disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provide(Layer.succeedContext(config)),
        Layer.provide(NodeServices.layer),
        Layer.provide(
          Layer.mock(EnvironmentAuth.EnvironmentAuth, {
            authenticateWebSocketUpgrade: () =>
              scopes === null
                ? Effect.fail(
                    new EnvironmentAuth.ServerAuthInvalidCredentialError({ diagnostic: "no" }),
                  )
                : Effect.succeed({
                    sessionId: AuthSessionId.make("cn-plugins-test"),
                    subject: "cn-plugins-test",
                    method: "bearer-access-token" as const,
                    scopes,
                  }),
          }),
        ),
      ),
    );
    const address = HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address);
    const send = (request: HttpClientRequest.HttpClientRequest) =>
      HttpClient.execute(request).pipe(
        Effect.flatMap((response) =>
          Effect.map(response.text, (text) => ({ status: response.status, text })),
        ),
        Effect.provide(FetchHttpClient.layer),
        Effect.orDie,
      );
    const get = (path = "") => send(HttpClientRequest.get(`${address}${PLUGINS_PATH}${path}`));
    const post = (body: unknown, contentType = "application/json") =>
      send(
        HttpClientRequest.post(`${address}${PLUGINS_PATH}`).pipe(
          HttpClientRequest.setBody(HttpBody.text(JSON.stringify(body), contentType)),
        ),
      );
    const list = Effect.map(
      get(),
      ({ text }) => (JSON.parse(text) as { plugins: ReadonlyArray<Listed> }).plugins,
    );
    /** A plugin folder outside the state directory, as a user would pick it. */
    const source = (
      name: string,
      manifest: Record<string, unknown> | string = {},
      code: string | null = CODE,
    ) => {
      const directory = NodePath.join(root, "sources", name);
      NodeFS.mkdirSync(directory, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(directory, "plugin.json"),
        typeof manifest === "string"
          ? manifest
          : JSON.stringify({
              id: "local.notes",
              apiVersion: 1,
              name: "Notes",
              version: "1.0.0",
              entries: { web: "web.js" },
              ...manifest,
            }),
      );
      if (code !== null) NodeFS.writeFileSync(NodePath.join(directory, "web.js"), code);
      return directory;
    };
    return { root, stateDir, pluginsDir, get, post, list, source };
  });

const provide = Effect.provide(NodeServices.layer);

it.effect("installs disabled, serves only confirmed contents, and uninstalls", () =>
  Effect.gen(function* () {
    const host = yield* setup();
    expect(yield* host.list).toEqual([]);
    const installed = yield* host.post({ action: "install", directory: host.source("v1") });
    expect(installed.status).toBe(200);
    const [v1] = yield* host.list;
    expect(v1).toMatchObject({ id: "local.notes", version: "1.0.0", enabled: false, error: null });
    const bundle = (sha: string | null) => host.get(`/bundle?id=local.notes&sha256=${sha}`);
    expect((yield* bundle(v1!.sha256)).status).toBe(409);

    yield* host.post({ action: "enable", id: "local.notes", sha256: v1!.sha256 });
    const served = yield* bundle(v1!.sha256);
    expect(served.status).toBe(200);
    expect(NodeCrypto.createHash("sha256").update(served.text).digest("hex")).toBe(v1!.sha256);
    expect(JSON.parse(served.text).code).toBe(CODE);

    // An update keeps it enabled, but neither the old hash nor an old confirmation reaches new code.
    yield* host.post({
      action: "install",
      directory: host.source("v2", { version: "2.0.0" }, "exports.activate = () => 2;"),
    });
    const [v2] = yield* host.list;
    expect(v2).toMatchObject({ version: "2.0.0", enabled: true });
    expect(v2!.sha256).not.toBe(v1!.sha256);
    expect((yield* bundle(v1!.sha256)).status).toBe(409);
    const stale = yield* host.post({ action: "enable", id: "local.notes", sha256: v1!.sha256 });
    expect(stale.status).toBe(409);

    yield* host.post({ action: "disable", id: "local.notes" });
    expect((yield* bundle(v2!.sha256)).status).toBe(409);
    yield* host.post({ action: "enable", id: "local.notes", sha256: v2!.sha256 });
    yield* host.post({ action: "uninstall", id: "local.notes" });
    expect(yield* host.list).toEqual([]);
    expect(NodeFS.readdirSync(host.pluginsDir)).toEqual([]);
    yield* host.post({ action: "install", directory: host.source("v1") });
    expect((yield* host.list)[0]!.enabled).toBe(false);
  }).pipe(provide),
);

it.effect("refuses folders that are not one packed, regular plugin", () =>
  Effect.gen(function* () {
    const host = yield* setup();
    const outside = NodePath.join(host.root, "secret.js");
    NodeFS.writeFileSync(outside, CODE);
    const linkedEntry = host.source("linked-entry", {}, null);
    NodeFS.symlinkSync(outside, NodePath.join(linkedEntry, "web.js"));
    const linkedManifest = host.source("linked-manifest");
    NodeFS.renameSync(
      NodePath.join(linkedManifest, "plugin.json"),
      NodePath.join(host.root, "m.json"),
    );
    NodeFS.symlinkSync(
      NodePath.join(host.root, "m.json"),
      NodePath.join(linkedManifest, "plugin.json"),
    );
    const refused = {
      relative: "sources/v1",
      missing: NodePath.join(host.root, "nowhere"),
      linkedEntry,
      linkedManifest,
      badJson: host.source("bad-json", "{"),
      badId: host.source("bad-id", { id: "../../escape" }),
      dotId: host.source("dot-id", { id: ".." }),
      apiVersion: host.source("api", { apiVersion: 2 }),
      parentEntry: host.source("parent", { entries: { web: "../../secret.js" } }),
      absoluteEntry: host.source("absolute", { entries: { web: outside } }),
      sourceEntry: host.source("source-entry", { entries: { web: "web.tsx" } }),
      noEntry: host.source("no-entry", {}, null),
      tooLarge: host.source("large", {}, "x".repeat(MAX_PLUGIN_CODE_BYTES + 1)),
    };
    for (const [name, directory] of Object.entries(refused)) {
      const result = yield* host.post({ action: "install", directory });
      expect([name, result.status]).toEqual([name, 400]);
      expect(JSON.parse(result.text).error).toMatch(/\w/);
    }
    for (const id of ["../sources", "..", "", "a/b", "A"]) {
      expect((yield* host.post({ action: "uninstall", id })).status).toBe(400);
    }
    expect(NodeFS.existsSync(NodePath.join(host.root, "sources", "api"))).toBe(true);
    expect(yield* host.list).toEqual([]);
  }).pipe(provide),
);

it.effect("lists a damaged plugin with its reason beside working ones", () =>
  Effect.gen(function* () {
    const host = yield* setup();
    yield* host.post({ action: "install", directory: host.source("good") });
    const broken = NodePath.join(host.pluginsDir, "local.broken");
    NodeFS.mkdirSync(broken);
    NodeFS.writeFileSync(NodePath.join(broken, "plugin.json"), "{}");
    NodeFS.symlinkSync(NodePath.join(host.root, "sources"), NodePath.join(host.pluginsDir, "link"));
    // The retired host left this file here; it is not a plugin.
    NodeFS.writeFileSync(NodePath.join(host.pluginsDir, "rail.json"), "{}");
    const plugins = yield* host.list;
    expect(plugins.map(({ id, error }) => [id, error === null])).toEqual([
      ["link", false],
      ["local.broken", false],
      ["local.notes", true],
    ]);
    // Removing a linked folder removes the link, never what it points at.
    yield* host.post({ action: "uninstall", id: "link" });
    yield* host.post({ action: "uninstall", id: "local.broken" });
    expect(NodeFS.existsSync(NodePath.join(host.root, "sources", "good"))).toBe(true);
    expect((yield* host.list).map(({ id }) => id)).toEqual(["local.notes"]);
  }).pipe(provide),
);

it.effect("keeps every change when requests overlap", () =>
  Effect.gen(function* () {
    const host = yield* setup();
    const ids = Array.from({ length: 8 }, (_, index) => `local.p${index}`);
    yield* Effect.forEach(
      ids,
      (id) => host.post({ action: "install", directory: host.source(id, { id }) }),
      { concurrency: "unbounded" },
    );
    const installed = yield* host.list;
    yield* Effect.forEach(
      installed,
      ({ id, sha256 }) => host.post({ action: "enable", id, sha256 }),
      { concurrency: "unbounded" },
    );
    expect((yield* host.list).map(({ id, enabled }) => [id, enabled])).toEqual(
      ids.map((id) => [id, true]),
    );
    const state = NodePath.join(host.stateDir, PLUGINS_STATE_FILE);
    expect(JSON.parse(NodeFS.readFileSync(state, "utf8")).enabled.toSorted()).toEqual(ids);
    // An unreadable state file starts nothing.
    NodeFS.writeFileSync(state, "{");
    expect((yield* host.list).some(({ enabled }) => enabled)).toBe(false);
  }).pipe(provide),
);

it.effect("needs the operate scope to change plugins and a session to read them", () =>
  Effect.gen(function* () {
    const reader = yield* setup([AuthOrchestrationReadScope]);
    expect((yield* reader.get()).status).toBe(200);
    const directory = reader.source("v1");
    for (const body of [
      { action: "install", directory },
      { action: "enable", id: "local.notes", sha256: "0".repeat(64) },
      { action: "disable", id: "local.notes" },
      { action: "uninstall", id: "local.notes" },
    ]) {
      expect((yield* reader.post(body)).status).toBe(403);
    }
    expect(NodeFS.existsSync(reader.pluginsDir)).toBe(false);

    const anonymous = yield* setup(null);
    expect((yield* anonymous.get()).status).toBe(401);
    expect((yield* anonymous.get("/bundle?id=local.notes&sha256=0")).status).toBe(401);
    expect((yield* anonymous.post({ action: "install", directory })).status).toBe(401);

    // Another local page can send the cookie with a plain-text POST, which skips the preflight.
    const operator = yield* setup();
    expect((yield* operator.post({ action: "install", directory }, "text/plain")).status).toBe(415);
  }).pipe(provide),
);
