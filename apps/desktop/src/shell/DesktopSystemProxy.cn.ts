import type { DesktopShellEnvironmentSnapshot } from "@t3tools/contracts/resourceTelemetry";
// oxlint-disable effecttsgo/node-builtin-import -- One-shot `scutil --proxy` read behind an injectable function.
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

// Dock-launched apps inherit no proxy variables, so the backend and the SDK subprocesses it
// spawns would reach the network directly. Follow the OS proxy when nothing else sets one.
const PROXY_ENV_NAMES = ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy"] as const;
const SHELL_PROXY_ENDPOINT_NAMES = [...PROXY_ENV_NAMES, "ALL_PROXY", "all_proxy"] as const;
// Loopback and Tailscale MagicDNS names never resolve through a public proxy.
const FIXED_NO_PROXY = ["localhost", "127.0.0.1", "::1", ".ts.net", ".local"] as const;
const PROBE_URL = "https://api2.cursor.sh/";
const RESOLVE_TIMEOUT = Duration.millis(1500);
const EXCEPTIONS_TIMEOUT = Duration.seconds(2);

class SystemProxyLookupError extends Schema.TaggedError<SystemProxyLookupError>()(
  "SystemProxyLookupError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Failed to read the OS proxy configuration.";
  }
}

// Only uppercase NO_PROXY is written: instance environments override it by name, and a
// lowercase twin we added would survive that override and win in Node, curl and python.
interface SystemProxyEnv {
  readonly HTTPS_PROXY: string;
  readonly HTTP_PROXY: string;
  readonly NODE_USE_ENV_PROXY: string;
  readonly NO_PROXY: string;
}

const splitNoProxy = (value: string | null | undefined) =>
  (value ?? "").split(/[\s,]+/u).filter((entry) => entry.length > 0);

const mergeNoProxy = (...lists: ReadonlyArray<ReadonlyArray<string>>) =>
  [...new Set(lists.flat())].join(",");

/** The `ExceptionsList` entries of `scutil --proxy` output. */
export const parseScutilExceptions = (output: string): ReadonlyArray<string> => {
  const list = /ExceptionsList\s*:\s*<array>\s*\{([^}]*)\}/u.exec(output)?.[1] ?? "";
  return [...list.matchAll(/^\s*\d+\s*:\s*(\S+)\s*$/gmu)].flatMap((match) => match[1] ?? []);
};

/** Node's NO_PROXY knows hosts, IPs and `.suffix`; ranges, `<local>` and other wildcards are dropped. */
export const noProxyFromExceptions = (exceptions: ReadonlyArray<string>): ReadonlyArray<string> => [
  ...new Set(
    exceptions
      .map((entry) => entry.trim().replace(/^\*\./u, "."))
      .filter((entry) => entry.length > 0 && !/[/*<>]/u.test(entry)),
  ),
];

const envNoProxy = (env: NodeJS.ProcessEnv) => [
  ...splitNoProxy(env.NO_PROXY),
  ...splitNoProxy(env.no_proxy),
];

/** Whether the OS should be asked: no proxy configured, not opted out, not bypass-all. */
export const needsSystemProxy = (env: NodeJS.ProcessEnv): boolean =>
  env.NODE_USE_ENV_PROXY !== "0" &&
  PROXY_ENV_NAMES.every((name) => (env[name]?.trim() ?? "").length === 0) &&
  !envNoProxy(env).includes("*");

/** Node's environment proxy has no SOCKS support, so only a first PROXY/HTTPS entry counts. */
export const parseProxyEndpoint = (resolved: string): string | undefined => {
  const first = resolved.split(";")[0]?.trim() ?? "";
  const match = /^(PROXY|HTTPS)\s+((?:\[[0-9a-f:.]+\]|[^\s:/[\]]+):\d{1,5})$/iu.exec(first);
  if (!match) return undefined;
  return `${match[1]?.toUpperCase() === "HTTPS" ? "https" : "http"}://${match[2]}`;
};

export const systemProxyEnvPatch = (
  env: NodeJS.ProcessEnv,
  resolved: string,
  exceptions: ReadonlyArray<string> = [],
): SystemProxyEnv | undefined => {
  const endpoint = parseProxyEndpoint(resolved);
  if (endpoint === undefined) return undefined;
  const noProxy = mergeNoProxy(envNoProxy(env), FIXED_NO_PROXY, noProxyFromExceptions(exceptions));
  return {
    HTTPS_PROXY: endpoint,
    HTTP_PROXY: endpoint,
    NODE_USE_ENV_PROXY: "1",
    NO_PROXY: noProxy,
  };
};

// The login-shell probe reports every proxy name, `null` when the shell sets none, and the
// server deletes what is null; without this the OS proxy would vanish once discovery lands.
export const withSystemProxy = (
  snapshot: DesktopShellEnvironmentSnapshot,
  system: SystemProxyEnv | undefined,
): DesktopShellEnvironmentSnapshot => {
  const shell = snapshot.environment;
  if (system === undefined || SHELL_PROXY_ENDPOINT_NAMES.some((name) => shell[name])) {
    return snapshot;
  }
  const noProxy = mergeNoProxy(
    splitNoProxy(shell.NO_PROXY),
    splitNoProxy(shell.no_proxy),
    splitNoProxy(system.NO_PROXY),
  );
  return {
    ...snapshot,
    environment: {
      ...shell,
      HTTPS_PROXY: system.HTTPS_PROXY,
      HTTP_PROXY: system.HTTP_PROXY,
      NO_PROXY: noProxy,
    },
  };
};

let installedSystemProxy: SystemProxyEnv | undefined;

export const keepSystemProxy = (snapshot: DesktopShellEnvironmentSnapshot) =>
  withSystemProxy(snapshot, installedSystemProxy);

const resolveWithElectron = (url: string): Promise<string> =>
  Electron.session.defaultSession.resolveProxy(url);

// Electron's resolveProxy hides the bypass list; only macOS exposes it, through scutil.
const readScutilProxy = async (): Promise<string> =>
  (await NodeUtil.promisify(NodeChildProcess.execFile)("/usr/sbin/scutil", ["--proxy"])).stdout;

const lookupOrWarn = <A>(
  what: string,
  run: () => Promise<A>,
  timeout: Duration.Duration,
  fallback: A,
) =>
  Effect.tryPromise({ try: run, catch: (cause) => new SystemProxyLookupError({ cause }) }).pipe(
    Effect.timeout(timeout),
    Effect.catch((cause) =>
      Effect.logWarning(`${what} failed; starting the backend without it.`).pipe(
        Effect.annotateLogs({ component: "desktop-system-proxy", cause }),
        Effect.as(fallback),
      ),
    ),
  );

/**
 * The OS is asked once per app run; the result is put back into `env` before each backend start
 * because shell discovery clears proxy variables from it. Never fails or blocks startup.
 */
export const makeInstaller = Effect.fn("desktop.systemProxy.makeInstaller")(function* (
  resolveProxy: (url: string) => Promise<string> = resolveWithElectron,
  env: NodeJS.ProcessEnv = process.env,
  readProxySettings?: () => Promise<string>,
) {
  const readSettings =
    readProxySettings ??
    ((yield* HostProcess.Platform) === "darwin" ? readScutilProxy : () => Promise.resolve(""));
  const lookup = yield* Effect.cached(
    Effect.gen(function* () {
      const resolved = yield* lookupOrWarn(
        "System proxy lookup",
        () => resolveProxy(PROBE_URL),
        RESOLVE_TIMEOUT,
        "",
      );
      if (parseProxyEndpoint(resolved) === undefined) return undefined;
      const settings = yield* lookupOrWarn(
        "System proxy bypass list lookup",
        readSettings,
        EXCEPTIONS_TIMEOUT,
        "",
      );
      return systemProxyEnvPatch(env, resolved, parseScutilExceptions(settings));
    }),
  );
  return Effect.gen(function* () {
    if (!needsSystemProxy(env)) return;
    const patch = yield* lookup;
    if (patch === undefined) return;
    installedSystemProxy = patch;
    Object.assign(env, patch);
  });
});
