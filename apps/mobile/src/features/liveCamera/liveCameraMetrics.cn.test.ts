import { describe, expect, it } from "vite-plus/test";

import {
  liveCameraPictureHeight,
  recordingClock,
  recordingLimits,
  recordingStamp,
} from "./liveCameraMetrics.cn";

const phone = { width: 388, height: 780, keyboardHeight: 0, composerHeight: 160, chromeHeight: 64 };

describe("liveCameraPictureHeight", () => {
  it("is three quarters of the width when there is room", () => {
    expect(liveCameraPictureHeight(phone)).toBe(291);
  });

  it("shrinks for the keyboard so one message and the whole composer stay visible", () => {
    const keyboardHeight = 300;
    const picture = liveCameraPictureHeight({ ...phone, keyboardHeight });
    const left = phone.height - keyboardHeight - phone.composerHeight - phone.chromeHeight;
    expect(picture).toBeLessThan(291);
    expect(left - picture).toBeGreaterThanOrEqual(88);
  });

  it("keeps the status readable when nothing fits", () => {
    expect(liveCameraPictureHeight({ ...phone, keyboardHeight: 700 })).toBe(40);
  });
});

it("writes recording time as minutes and seconds", () => {
  expect([0, 42, 600].map(recordingClock)).toEqual(["0:00", "0:42", "10:00"]);
});

it("records 1080p for ten minutes on a direct connection and 720p for three through a relay", () => {
  const mb = 1024 * 1024;
  expect(recordingLimits(2048 * mb)).toMatchObject({ maxSeconds: 600, height: 1080 });
  expect(recordingLimits(50 * mb)).toMatchObject({ maxSeconds: 180, height: 720 });
  for (const limit of [2048 * mb, 50 * mb]) {
    expect(recordingLimits(limit).maxBytes).toBeLessThanOrEqual(limit - 2 * mb);
  }
  expect(recordingLimits(0).maxBytes).toBeLessThanOrEqual(0);
});

it("names a recording by when it started", () => {
  expect(recordingStamp(new Date(2026, 11, 28, 6, 42, 5).getTime())).toBe("20261228-064205");
});
