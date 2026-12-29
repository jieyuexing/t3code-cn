// oxlint-disable effecttsgo/node-builtin-import -- Reads text aloud through macOS `say` from a guest IPC listener, outside any Effect runtime.
import * as NodeChildProcess from "node:child_process";
import { clipboard } from "electron";

import { getStudyMessages } from "../../i18n/previewMessages.cn.ts";

import {
  MAX_COPY_CHARS,
  MAX_SPEAK_CHARS,
  STUDY_CONFIG_CHANNEL,
  STUDY_COPY_CHANNEL,
  STUDY_SPEAK_CHANNEL,
  type StudyAccent,
} from "./StudyProtocol.cn.ts";

// dom-ready 在每次完整导航后触发。保留 <webview> 自己发出的 enabled 配置。
export function attachStudyMessages(wc: Electron.WebContents): void {
  wc.on("dom-ready", () => wc.send(STUDY_CONFIG_CHANNEL, { messages: getStudyMessages() }));
}

const VOICES: Readonly<Record<StudyAccent, string>> = { uk: "Daniel", us: "Samantha" };

function parseSpeakRequest(raw: unknown): { readonly text: string; readonly voice: string } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { text, accent } = raw as { text?: unknown; accent?: unknown };
  if (typeof text !== "string" || (accent !== "uk" && accent !== "us")) return null;
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_SPEAK_CHARS) return null;
  return { text: trimmed, voice: VOICES[accent] };
}

/**
 * Guest pages are muted while hidden, so the study card reads aloud through `say` here (a no-op off
 * macOS), and copies through the system clipboard, which needs no page permission.
 */
export function attachStudyGuest(wc: Electron.WebContents): () => void {
  let speaking: NodeChildProcess.ChildProcess | null = null;
  const stop = () => {
    speaking?.kill();
    speaking = null;
  };
  const speak = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (event.senderFrame !== wc.mainFrame) return;
    // A new reading or a closed card ends the one in progress.
    stop();
    const request = parseSpeakRequest(raw);
    if (request === null) return;
    speaking = NodeChildProcess.execFile(
      "say",
      ["-v", request.voice, "--", request.text],
      () => {},
    );
  };
  const copy = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (event.senderFrame !== wc.mainFrame || typeof raw !== "object" || raw === null) return;
    const { text } = raw as { text?: unknown };
    if (typeof text === "string" && text.length > 0 && text.length <= MAX_COPY_CHARS) {
      clipboard.writeText(text);
    }
  };
  wc.ipc.on(STUDY_SPEAK_CHANNEL, speak);
  wc.ipc.on(STUDY_COPY_CHANNEL, copy);
  return () => {
    wc.ipc.off(STUDY_SPEAK_CHANNEL, speak);
    wc.ipc.off(STUDY_COPY_CHANNEL, copy);
    stop();
  };
}
