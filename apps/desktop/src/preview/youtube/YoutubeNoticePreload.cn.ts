import { ipcRenderer } from "electron";

import { installYoutubeNoticeObserver } from "./YoutubeNoticeLogic.cn.ts";

if (typeof window !== "undefined" && typeof document !== "undefined") {
  installYoutubeNoticeObserver((channel, payload) => ipcRenderer.sendToHost(channel, payload));
}
