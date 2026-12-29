import { contextBridge, ipcRenderer } from "electron";

import type { ScriptPanelMessages } from "./i18n/previewMessages.cn.ts";

import {
  BRIDGE_URL_SYNC_CHANNEL,
  SCRIPT_PANEL_MESSAGES_SYNC_CHANNEL,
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

let messages: ScriptPanelMessages | undefined;
if (bridgeBaseUrl !== null && location.pathname === "/options/index.html") {
  try {
    const reply: ScriptPanelMessages | null = ipcRenderer.sendSync(
      SCRIPT_PANEL_MESSAGES_SYNC_CHANNEL,
    );
    messages = reply ?? undefined;
  } catch {}
}

// Extension background pages run without contextIsolation; `<webview>` extension tabs run with it.
if (process.contextIsolated) {
  try {
    contextBridge.executeInMainWorld({
      func: installViolentmonkeyApiShim,
      args: [undefined, undefined, bridgeBaseUrl ?? undefined, messages],
    });
  } catch {
    // Pages without a main world or extension context do not need the Violentmonkey shim.
  }
} else {
  installViolentmonkeyApiShim(undefined, undefined, bridgeBaseUrl ?? undefined, messages);
}
