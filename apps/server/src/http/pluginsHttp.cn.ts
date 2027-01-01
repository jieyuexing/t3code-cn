// oxlint-disable effecttsgo/node-builtin-import -- installs need lstat to refuse links, which FileSystem lacks; same as browserUserscriptsHttp.cn.ts.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { authenticateMediaRequest } from "../auth/http.ts";
import * as ServerConfig from "../config.ts";
import { readJsonBody } from "./cnRailHttp.cn.ts";

export const PLUGINS_PATH = "/api/cn/plugins";
export const PLUGINS_STATE_FILE = "cn-plugins.json";
export const MAX_PLUGIN_CODE_BYTES = 2 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_BODY_BYTES = 16 * 1024;
const NO_STORE = { "cache-control": "no-store" };

const PluginId = Schema.String.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]*$/),
);
const Text = Schema.Trim.check(Schema.isNonEmpty(), Schema.isMaxLength(200));

/**
 * Upstream's manifest (pingdotgg/t3code#40222) for a packed plugin: the entry is one JavaScript
 * file beside the manifest, so no path in it can leave the folder.
 */
const PluginManifest = Schema.Struct({
  id: PluginId,
  apiVersion: Schema.Literal(1),
  name: Text,
  version: Text,
  description: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2_000))),
  entries: Schema.Struct({
    web: Schema.String.check(
      Schema.isPattern(/^[A-Za-z0-9_][A-Za-z0-9._-]*\.js$/, {
        message: "entries.web must name one packed .js file beside plugin.json",
      }),
    ),
  }),
});

const PluginAction = Schema.Union([
  Schema.Struct({ action: Schema.Literal("install"), directory: Schema.String }),
  Schema.Struct({ action: Schema.Literal("enable"), id: PluginId, sha256: Schema.String }),
  Schema.Struct({ action: Schema.Literal("disable"), id: PluginId }),
  // The contents the user saw when confirming; null when they saw a damaged plugin.
  Schema.Struct({
    action: Schema.Literal("uninstall"),
    id: PluginId,
    sha256: Schema.NullOr(Schema.String),
  }),
]);

const PluginState = Schema.Struct({
  version: Schema.Literal(1),
  enabled: Schema.Array(Schema.String),
});

const isPluginId = Schema.is(PluginId);
const decodeManifest = Schema.decodeUnknownSync(Schema.fromJsonString(PluginManifest));
const decodeAction = Schema.decodeUnknownOption(PluginAction);
const decodeState = Schema.decodeUnknownSync(Schema.fromJsonString(PluginState));

class PluginFailure extends Schema.TaggedError<PluginFailure>()("PluginFailure", {
  status: Schema.Number,
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

const isPluginFailure = Schema.is(PluginFailure);

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

function parseManifest(text: string) {
  try {
    return decodeManifest(text);
  } catch (cause) {
    throw new Error(`plugin.json is not valid: ${reasonOf(cause)}`, { cause });
  }
}

async function readRegularFile(file: string, limit: number): Promise<string> {
  const name = NodePath.basename(file);
  const stat = await NodeFSP.lstat(file).catch(() => null);
  if (stat === null) throw new Error(`${name} is missing.`);
  if (!stat.isFile()) throw new Error(`${name} must be a regular file, not a link or folder.`);
  if (stat.size > limit) throw new Error(`${name} is larger than ${limit} bytes.`);
  return NodeFSP.readFile(file, "utf8");
}

/** The bundle is what a client confirms by hash and then runs, so both files are in it verbatim. */
async function readPlugin(directory: string) {
  const manifestText = await readRegularFile(
    NodePath.join(directory, "plugin.json"),
    MAX_MANIFEST_BYTES,
  );
  const manifest = parseManifest(manifestText);
  const code = await readRegularFile(
    NodePath.join(directory, manifest.entries.web),
    MAX_PLUGIN_CODE_BYTES,
  );
  const bundle = JSON.stringify({ manifest: manifestText, code });
  const sha256 = NodeCrypto.createHash("sha256").update(bundle).digest("hex");
  return { manifest, manifestText, code, bundle, sha256 };
}

const makePluginStore = (stateDir: string) => {
  // Not upstream's `plugins/`: everything in here was put here by this host, so it may replace it.
  const pluginsDir = NodePath.join(stateDir, "cn-plugins");
  const stateFile = NodePath.join(stateDir, PLUGINS_STATE_FILE);

  /** A missing or unreadable file enables nothing: the user turns plugins on again. */
  const readEnabled = async (): Promise<ReadonlySet<string>> => {
    const text = await NodeFSP.readFile(stateFile, "utf8").catch(() => null);
    try {
      return new Set(text === null ? [] : decodeState(text).enabled);
    } catch {
      return new Set();
    }
  };
  const setEnabled = async (id: string, enabled: boolean) => {
    const ids = new Set(await readEnabled());
    if (enabled) ids.add(id);
    else ids.delete(id);
    const temporary = `${stateFile}.tmp`;
    await NodeFSP.writeFile(temporary, `${JSON.stringify({ version: 1, enabled: [...ids] })}\n`);
    await NodeFSP.rename(temporary, stateFile);
  };

  const readInstalled = async (id: string) => {
    const directory = NodePath.join(pluginsDir, id);
    if (!(await NodeFSP.lstat(directory)).isDirectory()) {
      throw new Error("The plugin folder must not be a link.");
    }
    const plugin = await readPlugin(directory);
    if (plugin.manifest.id !== id) {
      throw new Error(`plugin.json names ${plugin.manifest.id}, not this folder.`);
    }
    return plugin;
  };

  /** Through a link, every change would land wherever it points. */
  const requireOwnFolder = async () => {
    const stat = await NodeFSP.lstat(pluginsDir).catch(() => null);
    if (stat !== null && !stat.isDirectory()) {
      throw new PluginFailure({
        status: 409,
        message: `${pluginsDir} must be a regular folder, not a link or file.`,
      });
    }
  };

  const list = async () => {
    const entries = await NodeFSP.readdir(pluginsDir, { withFileTypes: true }).catch(() => []);
    const enabled = await readEnabled();
    const ids = entries
      .filter((entry) => !entry.isFile() && isPluginId(entry.name))
      .map((entry) => entry.name)
      .toSorted();
    return Promise.all(
      ids.map(async (id) => {
        try {
          const { manifest, sha256 } = await readInstalled(id);
          const { name, version, description = "" } = manifest;
          return { id, name, version, description, enabled: enabled.has(id), sha256, error: null };
        } catch (cause) {
          return {
            id,
            name: id,
            version: "",
            description: "",
            enabled: enabled.has(id),
            sha256: null,
            error: reasonOf(cause),
          };
        }
      }),
    );
  };

  const readBundle = async (id: string, sha256: string) => {
    const plugin = (await readEnabled()).has(id) ? await readInstalled(id).catch(() => null) : null;
    if (plugin?.sha256 !== sha256) {
      throw new PluginFailure({
        status: 409,
        message: "The plugin is disabled or its contents changed.",
      });
    }
    return plugin.bundle;
  };

  const install = async (source: string) => {
    if (!NodePath.isAbsolute(source)) {
      throw new PluginFailure({ status: 400, message: "Enter the folder's absolute path." });
    }
    const plugin = await readPlugin(source).catch((cause: unknown) => {
      throw new PluginFailure({ status: 400, message: reasonOf(cause) });
    });
    const { id, entries } = plugin.manifest;
    const target = NodePath.join(pluginsDir, id);
    const staging = NodePath.join(pluginsDir, `.staging-${id}`);
    const previous = NodePath.join(pluginsDir, `.previous-${id}`);
    await NodeFSP.rm(staging, { recursive: true, force: true });
    await NodeFSP.rm(previous, { recursive: true, force: true });
    await NodeFSP.mkdir(staging, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(staging, "plugin.json"), plugin.manifestText);
    await NodeFSP.writeFile(NodePath.join(staging, entries.web), plugin.code);
    const replaces = await NodeFSP.lstat(target).catch(() => null);
    if (replaces !== null) await NodeFSP.rename(target, previous);
    try {
      await NodeFSP.rename(staging, target);
    } catch (cause) {
      if (replaces !== null) await NodeFSP.rename(previous, target);
      throw cause;
    }
    await NodeFSP.rm(previous, { recursive: true, force: true });
  };

  const requireReviewed = (reviewed: string | null, current: string | null) => {
    if (reviewed === current) return;
    throw new PluginFailure({ status: 409, message: "The plugin changed after you reviewed it." });
  };

  const run = async (action: typeof PluginAction.Type) => {
    switch (action.action) {
      case "install":
        await install(action.directory);
        break;
      case "enable": {
        const plugin = await readInstalled(action.id).catch((cause: unknown) => {
          throw new PluginFailure({ status: 400, message: reasonOf(cause) });
        });
        requireReviewed(action.sha256, plugin.sha256);
        await setEnabled(action.id, true);
        break;
      }
      case "disable":
        await setEnabled(action.id, false);
        break;
      case "uninstall":
        requireReviewed(
          action.sha256,
          await readInstalled(action.id).then(
            (plugin) => plugin.sha256,
            () => null,
          ),
        );
        await setEnabled(action.id, false);
        await NodeFSP.rm(NodePath.join(pluginsDir, action.id), { recursive: true, force: true });
        break;
    }
    return list();
  };

  return { requireOwnFolder, list, readBundle, run };
};

const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

export const pluginsRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const store = makePluginStore(stateDir);
    // Reads wait too, so none sees a folder halfway through being replaced.
    const lock = yield* Semaphore.make(1);
    const respond = <A>(
      operation: () => Promise<A>,
      render: (value: A) => HttpServerResponse.HttpServerResponse,
    ) =>
      lock
        .withPermits(1)(
          Effect.tryPromise({
            try: () => store.requireOwnFolder().then(operation),
            catch: (cause) =>
              isPluginFailure(cause)
                ? cause
                : new PluginFailure({
                    status: 500,
                    message: "Could not update the plugins on this machine.",
                    cause,
                  }),
          }),
        )
        .pipe(
          Effect.map(render),
          Effect.tapError((failure) =>
            failure.status === 500
              ? Effect.logError("Plugin operation failed", { cause: failure.cause })
              : Effect.void,
          ),
          Effect.catch(({ status, message }) => Effect.succeed(refusal(status, message))),
        );
    const renderList = (plugins: Awaited<ReturnType<typeof store.list>>) =>
      HttpServerResponse.jsonUnsafe({ plugins }, { headers: NO_STORE });

    const handleList = Effect.fn("PluginsHttp.list")(function* () {
      yield* authenticateMediaRequest(AuthOrchestrationReadScope);
      return yield* respond(store.list, renderList);
    });
    const handleBundle = Effect.fn("PluginsHttp.bundle")(function* () {
      yield* authenticateMediaRequest(AuthOrchestrationReadScope);
      const request = yield* HttpServerRequest.HttpServerRequest;
      const query = new URL(request.url, "http://localhost").searchParams;
      return yield* respond(
        () => store.readBundle(query.get("id") ?? "", query.get("sha256") ?? ""),
        (bundle) =>
          HttpServerResponse.text(bundle, { contentType: "application/json", headers: NO_STORE }),
      );
    });
    const handleAction = Effect.fn("PluginsHttp.action")(function* () {
      yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
      const request = yield* HttpServerRequest.HttpServerRequest;
      // JSON forces a CORS preflight, so a page on another local port cannot install with the cookie.
      if (!request.headers["content-type"]?.startsWith("application/json")) {
        return refusal(415, "Send the request as JSON.");
      }
      const action = Option.flatMap(yield* readJsonBody(MAX_BODY_BYTES), decodeAction);
      if (Option.isNone(action)) return refusal(400, "The plugin request is not valid.");
      return yield* respond(() => store.run(action.value), renderList);
    });
    return Layer.mergeAll(
      HttpRouter.add("GET", PLUGINS_PATH, handleList()),
      HttpRouter.add("GET", `${PLUGINS_PATH}/bundle`, handleBundle()),
      HttpRouter.add("POST", PLUGINS_PATH, handleAction()),
    );
  }),
);
