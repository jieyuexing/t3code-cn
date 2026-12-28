import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as LiveCamera from "../../../liveCamera/LiveCamera.cn.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export class LiveCameraUnavailable extends Schema.TaggedError<LiveCameraUnavailable>()(
  "LiveCameraUnavailable",
  { message: Schema.String },
) {}

const dependencies = [McpInvocationContext.McpInvocationContext, LiveCamera.LiveCamera];

const failure = Schema.Union([LiveCameraUnavailable, OrchestratorMcpFailure]);

const Milliseconds = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** 录像文件在电脑上的情况；用户自己录的视频走输入框附件，没有这一项。 */
const Video = Schema.Struct({
  status: Schema.Literals(["recording", "uploading", "ready", "failed"]),
  path: Schema.optional(Schema.String),
  sizeBytes: Schema.optional(Schema.Int),
  note: Schema.optional(Schema.String),
});

export const CameraLookTool = Tool.make("camera_look", {
  description:
    "See through the user's phone camera. Works while the user has live camera open in this thread; only they can open it. You get still frames, about one a second, not video: motion between frames and sound are missed.",
  parameters: Schema.Struct({
    seconds: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })).annotate({
        description:
          "Keep watching this long from now and get up to 8 frames in order. Omit for the current frame only.",
      }),
    ),
  }),
  success: Schema.Struct({
    frames: Schema.Array(
      Schema.Struct({
        capturedAt: Schema.String,
        atMs: Schema.Int,
        width: Schema.Int,
        height: Schema.Int,
        data: Schema.String,
      }),
    ),
  }),
  failure,
  dependencies,
})
  .annotate(Tool.Title, "Look through phone camera")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const CameraControlTool = Tool.make("camera_control", {
  description:
    "Operate the user's phone camera while live camera is open in this thread. No tap on the phone is needed. Returns once the phone has done it, with the real state. One action at a time. start_recording records video with sound on the phone; stop_recording sends that mp4 to this computer and returns its absolute path, or status uploading if it needs longer (then check camera_recording).",
  parameters: Schema.Struct({
    action: Schema.Literals(["start_recording", "stop_recording", "flip", "zoom", "torch"]),
    maxSeconds: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 600 })).annotate({
        description:
          "start_recording: stop by itself after this long. Default is the longest allowed.",
      }),
    ),
    zoom: Schema.optional(
      Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
        description: "zoom: absolute ratio, 1 is normal. Limited to what the lens can do.",
      }),
    ),
    on: Schema.optional(Schema.Boolean.annotate({ description: "torch: true for on." })),
  }),
  success: Schema.Struct({
    ...LiveCamera.CameraReport.fields,
    video: Schema.optional(Video),
  }),
  failure,
  dependencies: [...dependencies, ThreadManagementService.ThreadManagementService],
})
  .annotate(Tool.Title, "Control phone camera")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const CameraRecordingTool = Tool.make("camera_recording", {
  description:
    "Check a live camera recording in this thread: up to 8 frames spread evenly over time, each with its offset from the start, no sound. For one you recorded, also the mp4's status and absolute path on this computer; it is deleted 7 days after its last data arrived, so copy it to keep it. durationMs covers only the frames, the mp4 can be longer. recording stays true until the phone says it stopped; note tells you when that is unconfirmed. If you did not stop it, it reached its limit, or the user stopped it or left the app.",
  parameters: Schema.Struct({
    recordingId: Schema.optional(
      Schema.String.annotate({ description: "Defaults to the latest recording." }),
    ),
    fromMs: Schema.optional(Milliseconds.annotate({ description: "Offset to start at." })),
    toMs: Schema.optional(Milliseconds.annotate({ description: "Offset to end at." })),
  }),
  success: Schema.Struct({
    recordingId: Schema.String,
    recording: Schema.Boolean,
    durationMs: Schema.Int,
    frameCount: Schema.Int,
    video: Schema.optional(Video),
    note: Schema.optional(Schema.String),
    frames: Schema.Array(Schema.Struct({ atMs: Schema.Int, data: Schema.String })),
  }),
  failure,
  dependencies,
})
  .annotate(Tool.Title, "Watch camera recording")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const LiveCameraToolkit = Toolkit.make(
  CameraLookTool,
  CameraControlTool,
  CameraRecordingTool,
);
