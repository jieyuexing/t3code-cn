import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as LiveCamera from "../../../liveCamera/LiveCamera.cn.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { LiveCameraToolkit, LiveCameraUnavailable } from "./tools.cn.ts";

// 会话一律取调用方自己的，两个工具都不接收 threadId。
const callerThreadId = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, "Live camera")),
  Effect.map((scope) => scope.thread.threadId),
);

const unavailable = (message: string) => new LiveCameraUnavailable({ message });

const handlers = {
  camera_look: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const camera = yield* LiveCamera.LiveCamera;
      const frame = yield* camera.latestFrame(yield* callerThreadId);
      if (frame === null) {
        return yield* unavailable(
          "手机没有打开实况 (no live camera in this thread right now). Ask the user to open live camera on their phone.",
        );
      }
      return {
        capturedAt: DateTime.formatIso(DateTime.makeUnsafe(frame.capturedAt)),
        ageMs: frame.ageMs,
        width: frame.width,
        height: frame.height,
        data: Buffer.from(frame.jpeg).toString("base64"),
      };
    }),
  ),
  camera_recording: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const camera = yield* LiveCamera.LiveCamera;
      const clip = yield* camera
        .clip(yield* callerThreadId, input)
        .pipe(Effect.mapError((error) => unavailable(error.message)));
      if (clip === null) {
        return yield* unavailable(
          input.recordingId === undefined
            ? "This thread has no camera recording yet."
            : "This thread has no camera recording with that recordingId.",
        );
      }
      if (clip.frameCount === 0) {
        return yield* unavailable(
          clip.recording
            ? `Recording ${clip.recordingId} has just started and has no frames yet.`
            : `Recording ${clip.recordingId} has no frames: the phone sent none while it was recording. The user's video may still arrive as an attachment.`,
        );
      }
      if (clip.frames.length === 0) {
        return yield* unavailable(`No frames in that range; the clip is ${clip.durationMs} ms.`);
      }
      return {
        ...clip,
        frames: clip.frames.map(({ atMs, jpeg }) => ({
          atMs,
          data: Buffer.from(jpeg).toString("base64"),
        })),
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof LiveCameraToolkit.tools>;

export const layer = McpToolAccess.toLayer(LiveCameraToolkit, handlers);
