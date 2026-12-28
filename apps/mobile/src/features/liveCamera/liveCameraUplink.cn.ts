// fork：把实况帧送到会话所在的电脑。连接与鉴权用 App 现有的环境连接，不另存凭据。
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { hubRequest } from "../xPanel/browserHub.cn";
import type { LiveCameraUplink } from "./liveCameraSession.cn";

const FRAME_TIMEOUT_MS = 8_000;
/** 本地录制要等这一步，连不上时不能让人一直等着开录。 */
const RECORDING_START_TIMEOUT_MS = 3_000;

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
        bytes: frame.jpeg,
        headers: {
          "content-type": "image/jpeg",
          "x-captured-at": String(frame.capturedAt),
          ...(recordingId === null ? {} : { "x-recording-id": recordingId }),
        },
        timeoutMs: FRAME_TIMEOUT_MS,
        signal,
      });
      return response?.status ?? null;
    },
    startRecording: async () => {
      const abort = new AbortController();
      const timedOut = Promise.withResolvers<null>();
      const timer = setTimeout(() => {
        abort.abort();
        timedOut.resolve(null);
      }, RECORDING_START_TIMEOUT_MS);
      const response = await Promise.race([
        send("recording/start", { method: "POST", signal: abort.signal }),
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
