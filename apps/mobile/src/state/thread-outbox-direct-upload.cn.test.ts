import {
  PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import { mSource } from "gt-react-native";
import { describe, expect, it } from "vite-plus/test";

import { resolveThreadOutboxDispatchStep } from "./thread-outbox-model";

const video = [{ name: "clip.mp4", sizeBytes: 60 * 1024 * 1024 }];

describe("outbox route upload limit (cn)", () => {
  it("sends a 60 MB video when the route allows 2 GB", () => {
    expect(
      resolveThreadOutboxDispatchStep({
        deliveryAction: "send",
        fileAttachments: video,
        serverConfig: { maxFileUploadBytes: PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES },
      }),
    ).toEqual({ step: "send" });
  });

  it("returns a 60 MB video to the composer when the route allows 50 MB", () => {
    const step = resolveThreadOutboxDispatchStep({
      deliveryAction: "send",
      fileAttachments: video,
      serverConfig: { maxFileUploadBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES },
    });
    expect(step.step === "restore" && step.reason(mSource)).toBe(
      "'clip.mp4' exceeds the 50 MB attachment limit.",
    );
  });
});
