// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect Crypto has no X.509 parser.
import * as NodeCrypto from "node:crypto";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";
import * as NodeTls from "node:tls";

import type * as Undici from "undici";

// undici is external to the CLI bundle; Node single-executables can load it from disk only with require.
const requireUndici = NodeModule.createRequire(import.meta.url);
export const loadUndici = () => requireUndici("undici") as typeof Undici;

/** Node 26 bundles h2-capable undici 8; Node 22/24 and Electron stay on HTTP/1.1 with 6/7. */
export const builtinFetchUsesHttp2 = (bundledUndiciVersion: string | undefined) =>
  Number.parseInt(bundledUndiciVersion ?? "", 10) >= 8;

const hasProxyEnvironment = () =>
  ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"].some((name) => process.env[name]);

/** The user's NO_PROXY plus loopback: local providers and T3's own MCP endpoint must bypass the proxy. */
const noProxyWithLoopback = () =>
  [process.env.no_proxy ?? process.env.NO_PROXY, "localhost", "127.0.0.1", "[::1]"]
    .filter(Boolean)
    .join(",");

const proxyEnvironmentKey = () =>
  JSON.stringify(
    ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy"].map(
      (name) => process.env[name],
    ),
  );
let installedProxyEnvironmentKey: string | undefined;
let dispatcherGeneration = 0;

/**
 * A dispatcher on HTTP/1.1 that uses the proxy settings of --use-env-proxy / NODE_USE_ENV_PROXY
 * when fetch does. `connect` reaches only connections made from here, never a proxy's side.
 */
export function makeHttp1Dispatcher(
  undici: typeof Undici,
  options: Pick<Undici.EnvHttpProxyAgent.Options, "connect" | "proxyTls" | "requestTls"> = {},
  // Node's agent comes from its internal undici copy, so `instanceof` against the npm class is false.
  proxy: Undici.EnvHttpProxyAgent.Options | undefined = undici.getGlobalDispatcher().constructor
    .name === "EnvHttpProxyAgent"
    ? { noProxy: noProxyWithLoopback() }
    : undefined,
): Undici.Dispatcher {
  return proxy === undefined
    ? new undici.Agent({ ...options, allowH2: false })
    : new undici.EnvHttpProxyAgent({
        ...proxy,
        ...options,
        allowH2: false,
        // ProxyAgent's connector forces h2 and ignores allowH2; replace it for HTTPS proxies.
        clientFactory: (origin) =>
          new undici.Pool(origin, { allowH2: false, connect: options.proxyTls ?? {} }),
      });
}

function setHttp1FetchDispatcher(usesEnvProxy: boolean): void {
  const undici = loadUndici();
  installedProxyEnvironmentKey = proxyEnvironmentKey();
  dispatcherGeneration += 1;
  undici.setGlobalDispatcher(
    usesEnvProxy
      ? makeHttp1Dispatcher(undici, {}, { noProxy: noProxyWithLoopback() })
      : new undici.Agent({ allowH2: false }),
  );
}

/** Uses EnvHttpProxyAgent when a proxy variable is set or --use-env-proxy / NODE_USE_ENV_PROXY installed one. */
export function installHttp1FetchDispatcher(): void {
  const undici = loadUndici();
  // Node's agent comes from its internal undici copy, so `instanceof` against the npm class is false.
  setHttp1FetchDispatcher(
    hasProxyEnvironment() || undici.getGlobalDispatcher().constructor.name === "EnvHttpProxyAgent",
  );
}

/**
 * Avoids uncaught idle-timeout errors on h2 streams (https://github.com/nodejs/undici/issues/5936),
 * and makes built-in fetch honour HTTPS_PROXY and friends without NODE_USE_ENV_PROXY=1.
 */
export function configureOutboundFetch(): void {
  if (builtinFetchUsesHttp2(process.versions.undici) || hasProxyEnvironment()) {
    installHttp1FetchDispatcher();
  } else {
    installedProxyEnvironmentKey = proxyEnvironmentKey();
  }
}

/**
 * The desktop shell environment arrives after startup, so proxy variables can appear or vanish then.
 * Rebuilds the dispatcher from the current environment only when they changed.
 */
export function refreshOutboundFetchDispatcher(): void {
  if (proxyEnvironmentKey() === installedProxyEnvironmentKey) return;
  setHttp1FetchDispatcher(hasProxyEnvironment());
}

/**
 * For callers that keep their own dispatcher (peer name lookup): `build` reads the proxy choice
 * when called, so rebuild after a refresh swapped the global dispatcher. The retired one is not
 * closed: undici 8 lets a later destroy() leave a closing dispatcher's stuck requests hanging.
 * It keeps its in-flight work until the next swap or `close`, which destroy it.
 */
export function followOutboundProxy(build: () => Undici.Dispatcher) {
  let generation = dispatcherGeneration;
  let dispatcher = build();
  let retired: Undici.Dispatcher | undefined;
  return {
    current: () => {
      if (generation !== dispatcherGeneration) {
        void retired?.destroy();
        retired = dispatcher;
        generation = dispatcherGeneration;
        dispatcher = build();
      }
      return dispatcher;
    },
    close: () => Promise.all([retired?.destroy(), dispatcher.destroy()]).then(() => undefined),
  };
}

// @types/node does not declare setTypeOfService yet.
type TypeOfServiceSocket = {
  setTypeOfService?: (this: NodeNet.Socket, typeOfService: number) => NodeNet.Socket;
};

// Bundled undici calls this from a socket callback without catching. On macOS,
// EINVAL after a peer reset must not exit the server over an optional QoS hint.
export function ignoreMacosTypeOfServiceEinval(
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Runs before ACP dispatch without loading the Effect graph.
  platform = process.platform,
  socketPrototype: TypeOfServiceSocket = NodeNet.Socket.prototype as TypeOfServiceSocket,
): void {
  if (platform !== "darwin") return;
  const setTypeOfService = socketPrototype.setTypeOfService;
  if (typeof setTypeOfService !== "function") return;
  socketPrototype.setTypeOfService = function (...args) {
    try {
      return setTypeOfService.apply(this, args);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EINVAL") return this;
      throw error;
    }
  };
}

type CaStore = {
  getCACertificates: typeof NodeTls.getCACertificates;
  setDefaultCACertificates?: typeof NodeTls.setDefaultCACertificates | undefined;
};

/** Add the OS roots that a corporate proxy or private server may rely on. */
export function trustSystemCertificates(tls: CaStore = NodeTls): void {
  const current = tls.getCACertificates("default");
  // With --use-openssl-ca only NODE_EXTRA_CA_CERTS is enumerable. Replacing it drops OpenSSL roots.
  if (current.length <= tls.getCACertificates("extra").length) return;
  const known = new Set(current);
  // oxlint-disable-next-line effecttsgo/global-date -- TLS is configured before the CLI runtime starts.
  const now = Date.now();
  // An expired issuer in the trust store can shadow a valid chain sent by the server.
  const added = tls
    .getCACertificates("system")
    .filter(
      (cert) =>
        !known.has(cert) && new NodeCrypto.X509Certificate(cert).validToDate.getTime() > now,
    );
  if (added.length === 0) return;
  const ca = [...current, ...added];
  if (tls.setDefaultCACertificates) {
    tls.setDefaultCACertificates(ca);
    return;
  }
  // Node 22.16-22.18 and 23 need fetch to carry the CAs on direct, proxy and tunneled connections.
  const undici = loadUndici();
  undici.setGlobalDispatcher(
    makeHttp1Dispatcher(undici, { connect: { ca }, proxyTls: { ca }, requestTls: { ca } }),
  );
}

/**
 * Node's 250 ms Happy Eyeballs attempt timeout abandons a working-but-slow IPv4
 * connect when IPv6 is advertised but unroutable, which broke the ACP registry
 * fetch. A larger `--network-family-autoselection-attempt-timeout` still wins.
 */
export function extendConnectionAttemptTimeout(): void {
  NodeNet.setDefaultAutoSelectFamilyAttemptTimeout(
    Math.max(NodeNet.getDefaultAutoSelectFamilyAttemptTimeout(), 1_000),
  );
}
