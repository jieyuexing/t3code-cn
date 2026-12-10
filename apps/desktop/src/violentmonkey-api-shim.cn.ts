import { contextBridge, ipcRenderer } from "electron";

import {
  BRIDGE_URL_SYNC_CHANNEL,
  extractBridgeBaseUrl,
} from "./preview/extensions/ExtensionProtocol.cn.ts";
import { installViolentmonkeyApiShim } from "./preview/extensions/violentmonkeyApiShim.cn.ts";

let bridgeBaseUrl = extractBridgeBaseUrl(process.argv);
if (bridgeBaseUrl === null) {
  try {
    const reply: unknown = ipcRenderer.sendSync(BRIDGE_URL_SYNC_CHANNEL);
    if (typeof reply === "string" && /^http:\/\/127\.0\.0\.1:\d+$/.test(reply)) {
      bridgeBaseUrl = reply;
    }
  } catch {}
}

// Extension background pages run without contextIsolation; `<webview>` extension tabs run with it.
if (process.contextIsolated) {
  try {
    contextBridge.executeInMainWorld({
      func: installViolentmonkeyApiShim,
      args: [undefined, undefined, bridgeBaseUrl ?? undefined],
    });
  } catch {
    // Pages without a main world or extension context do not need the Violentmonkey shim.
  }
} else {
  installViolentmonkeyApiShim(undefined, undefined, bridgeBaseUrl ?? undefined);
}
