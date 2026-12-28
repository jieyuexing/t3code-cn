// fork：把实况帧和 Agent 录的视频送到会话所在的电脑。连接与鉴权用 App 现有的环境连接，不另存凭据。
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { hubRequest } from "../xPanel/browserHub.cn";
import type { AgentVideo } from "./liveCameraAgentVideo.cn";
import type { LiveCameraCommand, LiveCameraUplink } from "./liveCameraSession.cn";

const FRAME_TIMEOUT_MS = 8_000;
/** 本地录制要等这一步，连不上时不能让人一直等着开录。 */
const RECORDING_START_TIMEOUT_MS = 3_000;
const REPORT_TIMEOUT_MS = 5_000;
/** 一块 1 MB；网慢时每失败一次就多等一倍，免得永远传不完一块。 */
const CHUNK_TIMEOUT_MS = 10_000;
const MAX_CHUNK_TIMEOUT_MS = 80_000;

export function createLiveCameraUplink(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly sessionId: string;
}): LiveCameraUplink {
  const query = { threadId: input.threadId, sessionId: input.sessionId };
  const send = (path: string, init: Parameters<typeof hubRequest>[2]) =>
    hubRequest(input.environmentId, `/live-camera/${path}`, {
      ...init,
      query: { ...query, ...init?.query },
    });

  return {
    putFrame: async (frame, { recordingId, signal }) => {
      const response = await send("frame", {
        method: "PUT",
        ...(frame ? { bytes: frame.jpeg } : {}),
        headers: {
          ...(frame
            ? { "content-type": "image/jpeg", "x-captured-at": String(frame.capturedAt) }
            : { "x-no-frame": "1" }),
          ...(recordingId === null ? {} : { "x-recording-id": recordingId }),
        },
        timeoutMs: FRAME_TIMEOUT_MS,
        signal,
      });
      if (response === null) return null;
      const { command } =
        response.status === 200
          ? (JSON.parse(response.text) as { readonly command: LiveCameraCommand })
          : { command: null };
      return { status: response.status, command };
    },
    reportCommand: async (commandId, report) => {
      const response = await send("command", {
        method: "POST",
        body: report,
        query: { commandId },
        timeoutMs: REPORT_TIMEOUT_MS,
      });
      return response?.status ?? null;
    },
    startRecording: async (commandId) => {
      const abort = new AbortController();
      const timedOut = Promise.withResolvers<null>();
      const timer = setTimeout(() => {
        abort.abort();
        timedOut.resolve(null);
      }, RECORDING_START_TIMEOUT_MS);
      const response = await Promise.race([
        send("recording/start", {
          method: "POST",
          signal: abort.signal,
          ...(commandId === null ? {} : { query: { commandId } }),
        }),
        timedOut.promise,
      ]).finally(() => clearTimeout(timer));
      if (response?.status !== 200) return { status: response?.status ?? null };
      return {
        status: 200,
        started: JSON.parse(response.text) as {
          readonly recordingId: string;
          readonly maxSeconds: number;
        },
      };
    },
    stopRecording: async (recordingId) => {
      await send("recording/stop", { method: "POST", query: { recordingId } });
    },
    stop: async () => {
      await send("stop", { method: "POST" });
    },
  };
}

/** 送出视频的一块，连不上返回 null。录像认的是会话和录制编号，实况关掉后照样能传。 */
export async function putAgentVideo(
  video: AgentVideo,
  offset: number,
  bytes: Uint8Array<ArrayBuffer>,
  failures: number,
) {
  const thread = parseScopedThreadKey(video.threadKey);
  if (thread === null) return null;
  const response = await hubRequest(thread.environmentId, "/live-camera/recording/video", {
    method: "PUT",
    bytes,
    headers: { "content-type": "application/octet-stream" },
    query: {
      threadId: thread.threadId,
      recordingId: video.recordingId,
      offset: String(offset),
      totalBytes: String(video.clip?.sizeBytes ?? 0),
      ...(video.problem === null ? {} : { problem: video.problem }),
    },
    timeoutMs: Math.min(MAX_CHUNK_TIMEOUT_MS, CHUNK_TIMEOUT_MS * 2 ** failures),
  });
  if (response === null) return null;
  if (response.status !== 200) {
    return { status: response.status, receivedBytes: 0, complete: false };
  }
  const saved = JSON.parse(response.text) as {
    readonly receivedBytes: number;
    readonly complete: boolean;
  };
  return { status: 200, ...saved };
}
