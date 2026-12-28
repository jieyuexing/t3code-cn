import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as LiveCamera from "../../../liveCamera/LiveCamera.cn.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export class LiveCameraUnavailable extends Schema.TaggedError<LiveCameraUnavailable>()(
  "LiveCameraUnavailable",
  { message: Schema.String },
) {}

const dependencies = [McpInvocationContext.McpInvocationContext, LiveCamera.LiveCamera];

const failure = Schema.Union([LiveCameraUnavailable, OrchestratorMcpFailure]);

const Milliseconds = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const CameraLookTool = Tool.make("camera_look", {
  description:
    "See through the user's phone camera: the latest live frame and when it was taken. Works only while the user has live camera open in this thread; you cannot open it.",
  success: Schema.Struct({
    capturedAt: Schema.String,
    ageMs: Schema.Int,
    width: Schema.Int,
    height: Schema.Int,
    data: Schema.String,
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

export const CameraRecordingTool = Tool.make("camera_recording", {
  description:
    "Watch a clip the user recorded with live camera in this thread, as up to 8 frames spread evenly over time, each with its offset from the start. No sound.",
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

export const LiveCameraToolkit = Toolkit.make(CameraLookTool, CameraRecordingTool);
