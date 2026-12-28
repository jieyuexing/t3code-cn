import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as LiveCamera from "../../../liveCamera/LiveCamera.cn.ts";
import type { CameraAction } from "../../../liveCamera/liveCameraState.cn.ts";
import type { VideoProblem } from "../../../liveCamera/liveCameraVideo.cn.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { type CameraControlTool, LiveCameraToolkit, LiveCameraUnavailable } from "./tools.cn.ts";

/** 停录后等手机把文件传完；再长就先返回，免得工具调用自己超时。 */
const VIDEO_WAIT = "30 seconds";

// 会话一律取调用方自己的，三个工具都不接收 threadId。
const callerThreadId = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, "Live camera")),
  Effect.map((scope) => scope.thread.threadId),
);

const unavailable = (message: string) => new LiveCameraUnavailable({ message });

const storageUnavailable = (error: LiveCamera.LiveCameraStorageError) => unavailable(error.message);

const NOT_OPEN =
  "手机没有打开实时摄像头 (live camera is not open in this thread right now). If it was open a moment ago, the connection may have dropped and comes back by itself: try once more in about 10 seconds. Otherwise ask the user to open it on their phone.";

/** 指令没做成的原因，前几个来自电脑，其余是手机的答复。 */
const CONTROL_FAILURES: Readonly<Record<string, string>> = {
  "not-connected": NOT_OPEN,
  busy: "The phone is still doing something else. Wait for it, then send one action at a time.",
  "no-pickup":
    "The phone did not answer, probably a lost connection. The action was withdrawn and will not run later.",
  unconfirmed:
    "The phone took the action but did not confirm it, so it may or may not have happened. Check with camera_look or camera_recording before trying again.",
  closed: "The camera was closed on the phone before it confirmed this.",
  replaced:
    "Live camera was opened on another phone first. The action was withdrawn and will not run later.",
  "replaced-unconfirmed":
    "Live camera was opened on another phone before the first phone confirmed this, so it may or may not have happened there.",
  late: "The connection was too slow, so the phone ignored the action. It will not run later.",
  "user-acted":
    "The user started or stopped a recording on the phone after you asked, so this was not done. Start again only if they still want it.",
  "already-recording": "The phone is already recording.",
  "not-recording": "The phone is not recording.",
  "user-recording":
    "The user started this recording on the phone, so only they can stop it. Their video goes to the message box.",
  "microphone-permission":
    "The phone has not allowed the app to use the microphone, so it cannot record. The user can allow it in Android settings. Looking still works.",
  "microphone-busy": "Something else on the phone is using the microphone, such as dictation.",
  "recording-storage-full": "The phone is almost out of storage, so it cannot record.",
  "recording-failed": "The phone could not record. No video was saved.",
  offline: "The phone could not reach this computer to start the recording.",
  "no-camera": "This phone has no camera on the other side.",
  "no-torch": "The camera in use has no light. The back camera usually has one.",
  "flip-while-recording":
    "The phone cannot switch cameras during a recording. It is still recording with the same camera. To change, stop, flip, then start a new video.",
  "camera-failed": "The phone camera stopped working. Ask the user to open live camera again.",
};

const UNCONFIRMED =
  "The phone is out of reach or has not confirmed this recording. It may still be recording, or it may have finished and not sent the video yet.";

const PROBLEM_NOTES: Readonly<Record<VideoProblem, string>> = {
  "recording-failed": "The phone could not record, so there is no video.",
  "recording-storage-full": "It ended early because the phone ran out of storage.",
  "recording-size-limit": "It ended early at the size limit.",
  "recording-silent": "Part of it may have no sound: the phone cut off the microphone.",
};

const describeVideo = (video: LiveCamera.LiveCameraVideo) => {
  const notes = [
    ...(video.problem === null ? [] : [PROBLEM_NOTES[video.problem]]),
    ...(video.status === "uploading"
      ? [
          "The phone still has to send the rest. It goes on by itself while the T3 app is open on the phone, also after a lost connection or a restart.",
        ]
      : []),
  ];
  return {
    status: video.status,
    ...(video.path === null ? {} : { path: video.path, sizeBytes: video.receivedBytes }),
    ...(notes.length === 0 ? {} : { note: notes.join(" ") }),
  };
};

const cameraAction = Effect.fnUntraced(function* (
  input: (typeof CameraControlTool.parametersSchema)["Type"],
) {
  switch (input.action) {
    case "start_recording":
      return { action: input.action, maxSeconds: input.maxSeconds } satisfies CameraAction;
    case "zoom":
      if (input.zoom === undefined) return yield* unavailable("zoom needs the zoom ratio.");
      return { action: input.action, zoom: input.zoom } satisfies CameraAction;
    case "torch":
      if (input.on === undefined) return yield* unavailable("torch needs on: true or false.");
      return { action: input.action, on: input.on } satisfies CameraAction;
    default:
      return { action: input.action } satisfies CameraAction;
  }
});

const handlers = {
  camera_look: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const camera = yield* LiveCamera.LiveCamera;
      const { connected, frames } = yield* camera.look(yield* callerThreadId, input.seconds);
      if (frames.length === 0) {
        return yield* unavailable(
          connected
            ? "This phone cannot send frames while it is recording. You can look again after the recording stops."
            : NOT_OPEN,
        );
      }
      return {
        frames: frames.map(({ jpeg, capturedAt, ...frame }) => ({
          ...frame,
          capturedAt: DateTime.formatIso(DateTime.makeUnsafe(capturedAt)),
          data: Buffer.from(jpeg).toString("base64"),
        })),
      };
    }),
  ),
  camera_control: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const camera = yield* LiveCamera.LiveCamera;
      const threadId = yield* callerThreadId;
      const report = yield* camera.control(threadId, yield* cameraAction(input)).pipe(
        Effect.mapError(({ reason, recordingId }) => {
          const message = CONTROL_FAILURES[reason] ?? `The phone refused: ${reason}.`;
          return unavailable(
            recordingId === null
              ? message
              : `${message} It may have started recording ${recordingId}; check that one with camera_recording.`,
          );
        }),
      );
      if (input.action !== "stop_recording" || report.recordingId === undefined) return report;
      const video = yield* camera
        .awaitVideo(threadId, report.recordingId, VIDEO_WAIT)
        .pipe(Effect.mapError(storageUnavailable));
      return video === null ? report : { ...report, video: describeVideo(video) };
    }),
  ),
  camera_recording: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const camera = yield* LiveCamera.LiveCamera;
      const clip = yield* camera
        .clip(yield* callerThreadId, input)
        .pipe(Effect.mapError(storageUnavailable));
      if (clip === null) {
        return yield* unavailable(
          input.recordingId === undefined
            ? "This thread has no camera recording yet."
            : "This thread has no camera recording with that recordingId.",
        );
      }
      const { video, frames, unconfirmed, ...summary } = clip;
      if (video === null && clip.frameCount === 0) {
        return yield* unavailable(
          clip.recording
            ? `Recording ${clip.recordingId} has just started and has no frames yet.`
            : `Recording ${clip.recordingId} has no frames: the phone sent none while it was recording. The user's video may still arrive as an attachment.`,
        );
      }
      if (video === null && frames.length === 0) {
        return yield* unavailable(`No frames in that range; the clip is ${clip.durationMs} ms.`);
      }
      return {
        ...summary,
        ...(video === null ? {} : { video: describeVideo(video) }),
        ...(unconfirmed ? { note: UNCONFIRMED } : {}),
        frames: frames.map(({ atMs, jpeg }) => ({
          atMs,
          data: Buffer.from(jpeg).toString("base64"),
        })),
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof LiveCameraToolkit.tools>;

export const layer = McpToolAccess.toLayer(LiveCameraToolkit, handlers);
