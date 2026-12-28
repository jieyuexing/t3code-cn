import * as McpSchema from "effect/ai/McpSchema";

import type { CameraLookTool, CameraRecordingTool } from "./tools.cn.ts";

const text = (value: string) => ({ type: "text" as const, text: value });

const image = (base64: string) => ({
  type: "image" as const,
  data: new Uint8Array(Buffer.from(base64, "base64")),
  mimeType: "image/jpeg" as const,
});

export const cameraLookResult = (encodedResult: unknown) => {
  const { data, ...metadata } = encodedResult as (typeof CameraLookTool.successSchema)["Encoded"];
  return new McpSchema.CallToolResult({
    isError: false,
    structuredContent: metadata,
    content: [text(JSON.stringify(metadata)), image(data)],
  });
};

export const cameraRecordingResult = (encodedResult: unknown) => {
  const { frames, ...clip } =
    encodedResult as (typeof CameraRecordingTool.successSchema)["Encoded"];
  const metadata = { ...clip, frames: frames.map(({ atMs }) => ({ atMs })) };
  return new McpSchema.CallToolResult({
    isError: false,
    structuredContent: metadata,
    content: [
      text(JSON.stringify(metadata)),
      ...frames.flatMap(({ atMs, data }) => [text(`+${(atMs / 1000).toFixed(1)}s`), image(data)]),
    ],
  });
};
