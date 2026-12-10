import { contextBridge } from "electron";

import { installViolentmonkeyApiShim } from "./preview/extensions/violentmonkeyApiShim.cn.ts";

// Extension background pages run without contextIsolation; `<webview>` extension tabs run with it.
if (process.contextIsolated) {
  try {
    contextBridge.executeInMainWorld({ func: installViolentmonkeyApiShim });
  } catch {
    // Pages without a main world or extension context do not need the Violentmonkey shim.
  }
} else {
  installViolentmonkeyApiShim();
}
