// oxlint-disable effecttsgo/node-builtin-import -- builds hostile folders (links, oversized files) and checks hashes independently.
// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): same single auth mock as cnRailHttp.cn.test.ts.
import * as NodeCrypto from "node:crypto";
import * as NodeDiagnosticsChannel from "node:diagnostics_channel";
import * as NodeFS from "node:fs";
import type * as NodeHttp from "node:http";
import * as NodeModule from "node:module";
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
import * as Fiber from "effect/Fiber";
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
const ZERO = "0".repeat(64);

interface Listed {
  readonly id: string;
  readonly version: string;
  readonly enabled: boolean;
  readonly sha256: string;
}

const setup = (scopes: ReadonlyArray<AuthEnvironmentScope> | null = OPERATE) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cn-plugins-" });
    const config = yield* Layer.build(ServerConfig.layerTest(root, { prefix: "state-" }));
    const { stateDir } = Context.get(config, ServerConfig.ServerConfig);
    const pluginsDir = NodePath.join(stateDir, "cn-plugins");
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
    /** What is left of every installed version, whether recorded or not. */
    const codeFiles = () =>
      NodeFS.readdirSync(pluginsDir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => NodePath.join(entry.parentPath, entry.name));
    const copies = () => new Set(codeFiles().map((file) => NodePath.dirname(file))).size;
    return { root, stateDir, pluginsDir, get, post, list, source, codeFiles, copies };
  });

const provide = Effect.provide(NodeServices.layer);

it.effect("installs disabled, serves only confirmed contents, and uninstalls", () =>
  Effect.gen(function* () {
    const host = yield* setup();
    expect(yield* host.list).toEqual([]);
    const installed = yield* host.post({ action: "install", directory: host.source("v1") });
    expect(installed.status).toBe(200);
    const [v1] = yield* host.list;
    expect(v1).toMatchObject({ id: "local.notes", version: "1.0.0", enabled: false });
    const bundle = (sha: string) => host.get(`/bundle?id=local.notes&sha256=${sha}`);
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
    // A confirmation given while another version was shown removes nothing.
    const late = yield* host.post({ action: "uninstall", id: "local.notes", sha256: v1!.sha256 });
    expect(late.status).toBe(409);
    expect((yield* host.list)[0]).toEqual({ ...v2, enabled: true });
    yield* host.post({ action: "uninstall", id: "local.notes", sha256: v2!.sha256 });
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
      expect((yield* host.post({ action: "uninstall", id, sha256: ZERO })).status).toBe(400);
    }
    expect(NodeFS.existsSync(NodePath.join(host.root, "sources", "api"))).toBe(true);
    expect(yield* host.list).toEqual([]);
  }).pipe(provide),
);

it.effect("never serves a lost or altered copy, which can be uninstalled or installed again", () =>
  Effect.gen(function* () {
    const host = yield* setup();
    const directory = host.source("v1");
    const spoil = {
      lost: (file: string) => NodeFS.rmSync(file),
      altered: (file: string) => NodeFS.appendFileSync(file, " "),
    };
    for (const [name, damage] of Object.entries(spoil)) {
      yield* host.post({ action: "install", directory });
      const [plugin] = yield* host.list;
      yield* host.post({ action: "enable", id: plugin!.id, sha256: plugin!.sha256 });
      const bundle = host.get(`/bundle?id=${plugin!.id}&sha256=${plugin!.sha256}`);
      for (const file of host.codeFiles()) damage(file);
      expect([name, (yield* bundle).status]).toEqual([name, 409]);
      expect(yield* host.list).toEqual([{ ...plugin, enabled: true }]);
      yield* host.post({ action: "install", directory });
      expect([name, (yield* bundle).status]).toEqual([name, 200]);
      for (const file of host.codeFiles()) damage(file);
      yield* host.post({ action: "uninstall", id: plugin!.id, sha256: plugin!.sha256 });
      expect(yield* host.list).toEqual([]);
    }
  }).pipe(provide),
);

it.effect("touches nothing outside its own folder", () =>
  Effect.gen(function* () {
    const host = yield* setup();
    // The app rail's old file and a user's backup, both at names a plugin may have.
    const shared = NodePath.join(host.stateDir, "plugins");
    NodeFS.mkdirSync(NodePath.join(shared, "backup"), { recursive: true });
    const files = ["rail.json", "backup/plugin.json"].map((name) => NodePath.join(shared, name));
    for (const file of files) NodeFS.writeFileSync(file, `kept ${file}`);
    for (const id of ["rail.json", "backup"]) {
      yield* host.post({ action: "install", directory: host.source(id, { id }) });
      const installed = (yield* host.list).find((plugin) => plugin.id === id);
      yield* host.post({ action: "uninstall", id, sha256: installed!.sha256 });
    }
    expect(
      files.map((file) => NodeFS.existsSync(file) && NodeFS.readFileSync(file, "utf8")),
    ).toEqual(files.map((file) => `kept ${file}`));

    // Cleaning up after an update removes only folders this host named, and no link's target.
    const unrelated = NodePath.join(host.root, "unrelated", ZERO);
    NodeFS.mkdirSync(unrelated, { recursive: true });
    yield* host.post({ action: "install", directory: host.source("v1") });
    const kept = ["Mine", "local.notes/mine", `local.other/${ZERO.slice(1)}`].map((name) =>
      NodePath.join(host.pluginsDir, name),
    );
    for (const directory of kept) NodeFS.mkdirSync(directory, { recursive: true });
    const links = [NodePath.join(host.pluginsDir, "link"), NodePath.join(kept[2]!, "..", ZERO)];
    NodeFS.symlinkSync(NodePath.dirname(unrelated), links[0]!);
    NodeFS.symlinkSync(unrelated, links[1]!);
    yield* host.post({ action: "install", directory: host.source("v2", { version: "2.0.0" }) });
    expect(host.copies()).toBe(1);
    expect([unrelated, ...kept].filter((directory) => !NodeFS.existsSync(directory))).toEqual([]);
    // Nor does an install write through a link where its own folder belongs.
    const linked = host.source("link", { id: "link" });
    expect((yield* host.post({ action: "install", directory: linked })).status).toBe(409);
    expect(NodeFS.readdirSync(NodePath.dirname(unrelated))).toEqual([ZERO]);

    // A linked plugin folder would send every change to wherever it points.
    const outside = NodePath.join(host.root, "outside");
    NodeFS.mkdirSync(NodePath.join(outside, "local.notes", ZERO), { recursive: true });
    NodeFS.rmSync(host.pluginsDir, { recursive: true, force: true });
    NodeFS.symlinkSync(outside, host.pluginsDir);
    expect(
      (yield* host.post({ action: "install", directory: host.source("v3", { version: "3" }) }))
        .status,
    ).toBe(409);
    const [current] = yield* host.list;
    yield* host.post({ action: "uninstall", id: current!.id, sha256: current!.sha256 });
    expect(yield* host.list).toEqual([]);
    expect(NodeFS.readdirSync(outside, { recursive: true })).toEqual([
      "local.notes",
      `local.notes/${ZERO}`,
    ]);
  }).pipe(provide),
);

/** From the `first`th write on, nothing reaches the disk; that write itself may stop halfway. */
const failWritesFrom = (first: number, torn: boolean) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const { mkdir, writeFile, rename, rm, rmdir } = NodeFS.promises;
      const original = { mkdir, writeFile, rename, rm, rmdir };
      const seen = { writes: 0 };
      for (const [name, run] of Object.entries(original)) {
        Object.assign(NodeFS.promises, {
          [name]: async (...args: ReadonlyArray<never>) => {
            if (seen.writes++ < first) return Reflect.apply(run, NodeFS.promises, args);
            if (torn && name === "writeFile" && seen.writes === first + 1) {
              const [file, text] = args as unknown as [string, string];
              await writeFile(file, text.slice(0, text.length / 2));
            }
            throw new Error(`${name} refused`);
          },
        });
      }
      NodeModule.syncBuiltinESMExports();
      return { original, seen };
    }),
    ({ original }) =>
      Effect.sync(() => {
        Object.assign(NodeFS.promises, original);
        NodeModule.syncBuiltinESMExports();
      }),
  );

it.effect("leaves the old or the new version whole wherever an operation stops", () =>
  Effect.gen(function* () {
    const host = yield* setup();
    yield* host.post({ action: "install", directory: host.source("v0", { version: "0" }) });
    const only = Effect.map(host.list, ([plugin]) => plugin!);
    const first = yield* only;
    yield* host.post({ action: "enable", id: first.id, sha256: first.sha256 });
    const isServed = ({ id, sha256 }: Listed) =>
      Effect.map(
        host.get(`/bundle?id=${id}&sha256=${sha256}`),
        ({ status, text }) =>
          status === 200 && NodeCrypto.createHash("sha256").update(text).digest("hex") === sha256,
      );
    const interrupted = (body: unknown, step: number, torn: boolean) =>
      Effect.gen(function* () {
        const { seen } = yield* failWritesFrom(step, torn);
        const { status } = yield* host.post(body);
        return { status, reached: seen.writes > step };
      }).pipe(Effect.scoped);

    const outcomes = new Set<string>();
    for (const torn of [false, true]) {
      for (let step = 0, reached = true; reached; step++) {
        const before = yield* only;
        const version = `${step + 1}${torn ? "-torn" : ""}`;
        const update = {
          action: "install",
          directory: host.source(version, { version }),
        };
        // Twice in a row, as when the user tries again before the cause is gone.
        for (const attempt of [1, 2]) {
          const result = yield* interrupted(update, step, torn);
          if (attempt === 1) reached = result.reached;
          const after = yield* only;
          const outcome = after.version === version ? "new" : "old";
          outcomes.add(outcome);
          if (outcome === "old") expect(after).toEqual(before);
          expect([step, outcome, result.status]).toEqual([
            step,
            outcome,
            outcome === "new" && result.status === 200 ? 200 : 500,
          ]);
          expect([step, attempt, yield* isServed(after)]).toEqual([step, attempt, true]);
        }
        expect((yield* host.post(update)).status).toBe(200);
        expect(yield* only).toMatchObject({ version, enabled: true });
        expect(yield* isServed(yield* only)).toBe(true);
        // Whatever the failures left behind is gone again.
        expect(host.copies()).toBe(1);
      }
    }
    expect(outcomes).toEqual(new Set(["old", "new"]));

    const installed = yield* only;
    const removal = { action: "uninstall", id: installed.id, sha256: installed.sha256 };
    for (let step = 0, reached = true; reached; step++) {
      reached = (yield* interrupted(removal, step, true)).reached;
      const [left] = yield* host.list;
      if (left) expect([left, yield* isServed(left)]).toEqual([installed, true]);
      else {
        yield* host.post({
          action: "install",
          directory: host.source("again", { version: installed.version }),
        });
        yield* host.post({ ...removal, action: "enable" });
      }
    }
  }).pipe(provide),
);

it.effect("reports a damaged record and leaves everything in place", () =>
  Effect.gen(function* () {
    const host = yield* setup();
    const directory = host.source("v1");
    yield* host.post({ action: "install", directory });
    const [plugin] = yield* host.list;
    yield* host.post({ action: "disable", id: plugin!.id });
    const state = NodePath.join(host.stateDir, PLUGINS_STATE_FILE);
    const good = NodeFS.readFileSync(state, "utf8");
    const twice = JSON.stringify({ version: 1, plugins: [{ ...plugin, sha256: ZERO }, plugin] });
    for (const bad of ["", "{", good.replace(plugin!.sha256, "../../x"), twice]) {
      NodeFS.writeFileSync(state, bad);
      const refused = [
        yield* host.get(),
        yield* host.post({ action: "install", directory }),
        yield* host.post({ action: "uninstall", id: plugin!.id, sha256: plugin!.sha256 }),
        yield* host.post({ action: "disable", id: plugin!.id }),
      ];
      for (const { status, text } of refused) {
        expect([status, text]).toEqual([500, expect.stringContaining(PLUGINS_STATE_FILE)]);
      }
      expect(NodeFS.readFileSync(state, "utf8")).toBe(bad);
      expect(host.copies()).toBe(1);
    }
    // One wrong digit cannot be told from a real record, so other plugins' changes leave it alone.
    NodeFS.writeFileSync(state, good.replace(plugin!.sha256, ZERO));
    const other = host.source("other", { id: "other" });
    expect((yield* host.post({ action: "install", directory: other })).status).toBe(200);
    expect((yield* host.post({ action: "disable", id: plugin!.id })).status).toBe(200);
    expect(host.copies()).toBe(2);
    NodeFS.writeFileSync(state, good);
    expect(yield* host.list).toEqual([plugin]);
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
  }).pipe(provide),
);

it.effect("finishes a change whose request was cancelled before starting the next one", () =>
  Effect.gen(function* () {
    const host = yield* setup();
    const install = (version: string) =>
      host.post({ action: "install", directory: host.source(version, { version }) });
    yield* install("1");
    yield* host.post({ action: "install", directory: host.source("other", { id: "other" }) });

    const paused = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const { readFile } = NodeFS.promises;
    const restore = () => {
      Object.assign(NodeFS.promises, { readFile });
      NodeModule.syncBuiltinESMExports();
    };
    yield* Effect.addFinalizer(() => Effect.sync(restore));
    // The first change stops after reading the record, holding what is soon an old copy of it.
    Object.assign(NodeFS.promises, {
      readFile: async (...args: Parameters<typeof readFile>) => {
        const text = await readFile(...args);
        restore();
        paused.resolve();
        await resume.promise;
        return text;
      },
    });
    NodeModule.syncBuiltinESMExports();
    const closed = Promise.withResolvers<void>();
    const started = "http.server.request.start";
    const watch = (message: unknown) => {
      NodeDiagnosticsChannel.unsubscribe(started, watch);
      (message as { response: NodeHttp.ServerResponse }).response.once("close", closed.resolve);
    };
    NodeDiagnosticsChannel.subscribe(started, watch);
    const cancelled = yield* Effect.forkChild(host.post({ action: "disable", id: "other" }));
    yield* Effect.promise(() => paused.promise);
    yield* Fiber.interrupt(cancelled);
    yield* Effect.promise(() => closed.promise);

    let updated = false;
    const update = yield* Effect.forkChild(
      Effect.tap(install("2"), () => Effect.sync(() => (updated = true))),
    );
    // Requests refused before the lock show the server had ample time to run the update.
    for (let request = 0; request < 500 && !updated; request++) {
      yield* host.post({}, "text/plain");
    }
    expect(updated).toBe(false);
    resume.resolve();
    expect((yield* Fiber.join(update)).status).toBe(200);
    const [notes] = yield* host.list;
    expect(notes).toMatchObject({ id: "local.notes", version: "2" });
    yield* host.post({ action: "enable", id: notes!.id, sha256: notes!.sha256 });
    expect((yield* host.get(`/bundle?id=${notes!.id}&sha256=${notes!.sha256}`)).status).toBe(200);
  }).pipe(provide),
);

it.effect("needs the operate scope to change plugins and a session to read them", () =>
  Effect.gen(function* () {
    const reader = yield* setup([AuthOrchestrationReadScope]);
    expect((yield* reader.get()).status).toBe(200);
    const directory = reader.source("v1");
    for (const body of [
      { action: "install", directory },
      { action: "enable", id: "local.notes", sha256: ZERO },
      { action: "disable", id: "local.notes" },
      { action: "uninstall", id: "local.notes", sha256: ZERO },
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
