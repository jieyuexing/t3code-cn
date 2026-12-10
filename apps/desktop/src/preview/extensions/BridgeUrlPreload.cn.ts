import { contextBridge } from "electron";

import { extractBridgeBaseUrl } from "./ExtensionProtocol.cn.ts";

/** Exposes only the loopback bridge origin (`http://127.0.0.1:<port>`), never the auth token. */
export function exposeBridgeUrlFromArgv(
  argv: ReadonlyArray<string>,
  bridge: Pick<typeof contextBridge, "exposeInMainWorld"> | undefined = contextBridge,
): string | null {
  const baseUrl = extractBridgeBaseUrl(argv);
  if (baseUrl === null || typeof bridge?.exposeInMainWorld !== "function") return null;
  try {
    bridge.exposeInMainWorld("__T3_CN_BRIDGE_URL__", baseUrl);
    return baseUrl;
  } catch {
    return null;
  }
}

exposeBridgeUrlFromArgv(process.argv);
