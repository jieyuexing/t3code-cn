// @effect-diagnostics nodeBuiltinImport:off - Reads text aloud through macOS `say` from a guest IPC listener, outside any Effect runtime.
import * as NodeChildProcess from "node:child_process";

import { MAX_SPEAK_CHARS, STUDY_SPEAK_CHANNEL, type StudyAccent } from "./StudyProtocol.cn.ts";

const VOICES: Readonly<Record<StudyAccent, string>> = { uk: "Daniel", us: "Samantha" };

function parseSpeakRequest(raw: unknown): { readonly text: string; readonly voice: string } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { text, accent } = raw as { text?: unknown; accent?: unknown };
  if (typeof text !== "string" || (accent !== "uk" && accent !== "us")) return null;
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_SPEAK_CHARS) return null;
  return { text: trimmed, voice: VOICES[accent] };
}

/** Guest pages are muted while hidden, so the study card reads aloud through `say` here; elsewhere it is a no-op. */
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
  wc.ipc.on(STUDY_SPEAK_CHANNEL, speak);
  return () => {
    wc.ipc.off(STUDY_SPEAK_CHANNEL, speak);
    stop();
  };
}
