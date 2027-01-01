// oxlint-disable effecttsgo/node-builtin-import -- installs need lstat to refuse links and flushed exclusive writes, which FileSystem lacks; same as browserUserscriptsHttp.cn.ts.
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

const Sha256 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));

const PluginAction = Schema.Union([
  Schema.Struct({ action: Schema.Literal("install"), directory: Schema.String }),
  // `sha256` is what the user saw when confirming.
  Schema.Struct({ action: Schema.Literal("enable"), id: PluginId, sha256: Sha256 }),
  Schema.Struct({ action: Schema.Literal("disable"), id: PluginId }),
  Schema.Struct({ action: Schema.Literal("uninstall"), id: PluginId, sha256: Sha256 }),
]);

const InstalledPlugin = Schema.Struct({
  id: PluginId,
  sha256: Sha256,
  name: Schema.String,
  version: Schema.String,
  description: Schema.String,
  enabled: Schema.Boolean,
});
type InstalledPlugin = typeof InstalledPlugin.Type;
const PluginState = Schema.Struct({
  version: Schema.Literal(1),
  plugins: Schema.Array(InstalledPlugin),
});

const isSha256 = Schema.is(Sha256);
const decodeManifest = Schema.decodeUnknownSync(Schema.fromJsonString(PluginManifest));
const decodeAction = Schema.decodeUnknownOption(PluginAction);
const decodeState = Schema.decodeUnknownSync(Schema.fromJsonString(PluginState));

class PluginFailure extends Schema.TaggedError<PluginFailure>()("PluginFailure", {
  status: Schema.Number,
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

const isPluginFailure = Schema.is(PluginFailure);

const conflict = (message: string) => new PluginFailure({ status: 409, message });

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

const hashOf = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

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
  return { manifest, bundle, sha256: hashOf(bundle) };
}

/** Readers see the old or the new contents, never part of them, even after a crash. */
async function replaceFile(file: string, text: string) {
  const temporary = `${file}.tmp`;
  await NodeFSP.rm(temporary, { force: true });
  await NodeFSP.writeFile(temporary, text, { flag: "wx", flush: true });
  await NodeFSP.rename(temporary, file);
}

/** Through a link, every change would land wherever it points. */
async function makeOwnFolder(directory: string) {
  await NodeFSP.mkdir(directory).catch(() => undefined);
  if (!(await NodeFSP.lstat(directory)).isDirectory()) {
    throw conflict(`${directory} must be a regular folder, not a link or file.`);
  }
}

/**
 * The state file alone says what is installed. Code lives in `cn-plugins/<id>/<sha256>/`, is
 * written before the record that names it, and is never changed afterwards. So an operation that
 * stops anywhere leaves the old version or the new one, and at worst a folder nothing names.
 */
const makePluginStore = (stateDir: string) => {
  const pluginsDir = NodePath.join(stateDir, "cn-plugins");
  const stateFile = NodePath.join(stateDir, PLUGINS_STATE_FILE);
  const bundleFile = (id: string, sha256: string) =>
    NodePath.join(pluginsDir, id, sha256, "bundle.json");

  const list = async (): Promise<ReadonlyArray<InstalledPlugin>> => {
    try {
      const { plugins } = decodeState(await NodeFSP.readFile(stateFile, "utf8"));
      if (new Set(plugins.map(({ id }) => id)).size < plugins.length) {
        throw new Error("It lists a plugin twice.");
      }
      return plugins;
    } catch (cause) {
      if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return [];
      // Taken for "nothing installed", the next change would delete every plugin's code.
      throw new PluginFailure({
        status: 500,
        message: `${stateFile} is damaged, so nothing was changed. Repair it, or remove it to start over.`,
        cause,
      });
    }
  };

  const commit = async (plugins: ReadonlyArray<InstalledPlugin>) => {
    await replaceFile(stateFile, `${JSON.stringify({ version: 1, plugins }, null, 2)}\n`);
    return plugins;
  };

  /**
   * Removes the code of one plugin that was just updated or uninstalled. Other plugins' code stays,
   * whatever the record says. What cannot be removed waits for this plugin's next install.
   */
  const removeCode = async (id: string, kept: string | null) => {
    const directory = NodePath.join(pluginsDir, id);
    for (const folder of [pluginsDir, directory]) {
      if (!(await NodeFSP.lstat(folder)).isDirectory()) return;
    }
    for (const entry of await NodeFSP.readdir(directory, { withFileTypes: true })) {
      if (entry.isDirectory() && isSha256(entry.name) && entry.name !== kept) {
        await NodeFSP.rm(NodePath.join(directory, entry.name), { recursive: true });
      }
    }
    if (kept === null) await NodeFSP.rmdir(directory);
  };

  const install = async (source: string) => {
    if (!NodePath.isAbsolute(source)) {
      throw new PluginFailure({ status: 400, message: "Enter the folder's absolute path." });
    }
    const { manifest, bundle, sha256 } = await readPlugin(source).catch((cause: unknown) => {
      throw new PluginFailure({ status: 400, message: reasonOf(cause) });
    });
    const { id, name, version, description = "" } = manifest;
    const plugins = await list();
    const file = bundleFile(id, sha256);
    const folder = NodePath.dirname(file);
    for (const directory of [pluginsDir, NodePath.dirname(folder), folder]) {
      await makeOwnFolder(directory);
    }
    await replaceFile(file, bundle);
    const enabled = plugins.find((plugin) => plugin.id === id)?.enabled ?? false;
    const installed = await commit(
      [
        ...plugins.filter((plugin) => plugin.id !== id),
        { id, sha256, name, version, description, enabled },
      ].toSorted((a, b) => (a.id < b.id ? -1 : 1)),
    );
    await removeCode(id, sha256).catch(() => undefined);
    return installed;
  };

  const readBundle = async (id: string, sha256: string) => {
    const plugin = (await list()).find((installed) => installed.id === id);
    if (!plugin?.enabled || plugin.sha256 !== sha256) {
      throw conflict("The plugin is disabled or its contents changed.");
    }
    const bundle = await NodeFSP.readFile(bundleFile(id, sha256), "utf8").catch(() => null);
    if (bundle === null || hashOf(bundle) !== sha256) {
      throw conflict("The installed copy is damaged. Install the plugin again.");
    }
    return bundle;
  };

  const run = async (action: typeof PluginAction.Type) => {
    if (action.action === "install") return install(action.directory);
    const plugins = await list();
    if (action.action !== "disable") {
      const installed = plugins.find(({ id }) => id === action.id);
      if (installed?.sha256 !== action.sha256) {
        throw conflict("The plugin changed after you reviewed it.");
      }
    }
    if (action.action === "uninstall") {
      const left = await commit(plugins.filter(({ id }) => id !== action.id));
      await removeCode(action.id, null).catch(() => undefined);
      return left;
    }
    const enabled = action.action === "enable";
    return commit(
      plugins.map((plugin) => (plugin.id === action.id ? { ...plugin, enabled } : plugin)),
    );
  };

  return { list, readBundle, run };
};

const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

export const pluginsRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const store = makePluginStore(stateDir);
    // Reads wait too, so none looks for code that an update is just removing. A cancelled request
    // keeps the lock until its file operations end, as nothing else stops those.
    const lock = yield* Semaphore.make(1);
    const respond = <A>(
      operation: () => Promise<A>,
      render: (value: A) => HttpServerResponse.HttpServerResponse,
    ) =>
      lock
        .withPermits(1)(
          Effect.uninterruptible(
            Effect.tryPromise({
              try: operation,
              catch: (cause) =>
                isPluginFailure(cause)
                  ? cause
                  : new PluginFailure({
                      status: 500,
                      message: "Could not update the plugins on this machine.",
                      cause,
                    }),
            }),
          ),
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
