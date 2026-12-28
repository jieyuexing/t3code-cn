import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";

import {
  createLiveCamera,
  FRAME_INTERVAL_MS,
  STALE_FRAME_MS,
  type LiveCameraDevice,
  type LiveCameraFrame,
  type LiveCameraUplink,
  type NativeRecordingResult,
} from "./liveCameraSession.cn";

const CLIP = { uri: "file:///clip.mp4", durationMs: 4_000, sizeBytes: 9_000, hasAudio: true };
const LIMITS = { maxBytes: 50_000_000, maxSeconds: 180, height: 720 } as const;
/** 比电脑那边 10 秒的断流判定长得多。 */
const OUTAGE_MS = 30_000;

function setup() {
  const held = { camera: false, microphone: false, awake: false };
  const granted = { camera: true, microphone: true };
  const lease = (name: "camera" | "microphone") => () => {
    if (held[name]) return null;
    held[name] = true;
    return () => {
      held[name] = false;
    };
  };
  let interrupted: (reason: string) => void = () => {};
  let finished: (result: NativeRecordingResult) => void = () => {};
  const frame: LiveCameraFrame = { jpeg: new Uint8Array(3), capturedAt: 1_234 };
  const device = {
    start: vi.fn<LiveCameraDevice["start"]>(async () => {}),
    stop: vi.fn(async () => {}),
    captureFrame: vi.fn(async () => frame),
    startRecording: vi.fn(async () => ({ framesPaused: false })),
    stopRecording: vi.fn(async () => {}),
    onInterrupted: (listener) => {
      interrupted = listener;
    },
    onRecordingFinished: (listener) => {
      finished = listener;
    },
  } satisfies LiveCameraDevice;
  const uplink = {
    putFrame: vi.fn<LiveCameraUplink["putFrame"]>(async () => 204),
    startRecording: vi.fn<LiveCameraUplink["startRecording"]>(async () => ({
      status: 200,
      maxSeconds: 600,
    })),
    stopRecording: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
  } satisfies LiveCameraUplink;
  const target = { threadKey: "mac:t1", uplink };
  const attachClip = vi.fn(async () => true);
  const camera = createLiveCamera({
    device,
    attachClip,
    requestCameraPermission: async () => granted.camera,
    requestMicrophonePermission: async () => granted.microphone,
    acquireCamera: lease("camera"),
    acquireMicrophone: lease("microphone"),
    keepAwake: () => {
      held.awake = true;
      return () => {
        held.awake = false;
      };
    },
    now: Date.now,
  });
  return {
    camera,
    /** 开实况并等第一帧送到。 */
    goLive: async () => {
      await camera.start(target);
      await vi.advanceTimersByTimeAsync(0);
    },
    device,
    uplink,
    attachClip,
    held,
    granted,
    target,
    interrupt: (reason: string) => interrupted(reason),
    finishRecording: (result: NativeRecordingResult = CLIP) => finished(result),
  };
}

describe("live camera", () => {
  beforeEach(() => void vi.useFakeTimers({ now: 5_000 }));
  afterEach(() => void vi.useRealTimers());

  it("drops new frames while one is still uploading", async () => {
    const { camera, device, uplink, target } = setup();
    const slow = Promise.withResolvers<number>();
    uplink.putFrame.mockReturnValueOnce(slow.promise);
    await camera.start(target);
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS * 3);
    expect(device.captureFrame).toHaveBeenCalledTimes(1);
    expect(camera.get()).toMatchObject({ phase: "live", uplink: "connecting" });

    slow.resolve(204);
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    expect(device.captureFrame).toHaveBeenCalledTimes(2);
    expect(camera.get()).toMatchObject({ uplink: "online", lastFrameAt: 1_234 });
  });

  it("shows a failing uplink, keeps the camera on and recovers", async () => {
    const { camera, uplink, target } = setup();
    uplink.putFrame.mockResolvedValueOnce(null).mockResolvedValueOnce(500);
    await camera.start(target);
    await vi.advanceTimersByTimeAsync(0);
    expect(camera.get()).toMatchObject({ phase: "live", uplink: "failing" });
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    expect(camera.get().uplink).toBe("failing");
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    expect(camera.get().uplink).toBe("online");
  });

  it.each([
    [409, "superseded"],
    [403, "forbidden"],
  ] as const)("stops when the computer answers a frame with %i", async (status, error) => {
    const { camera, device, uplink, held, target } = setup();
    uplink.putFrame.mockResolvedValueOnce(status);
    await camera.start(target);
    await vi.advanceTimersByTimeAsync(0);
    expect(camera.get()).toMatchObject({ phase: "idle", error });
    expect(device.stop).toHaveBeenCalled();
    expect(held).toEqual({ camera: false, microphone: false, awake: false });
  });

  it("stops claiming the agent can see once frames are stuck in flight", async () => {
    const { camera, uplink, goLive } = setup();
    await goLive();
    uplink.putFrame.mockReturnValueOnce(new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(STALE_FRAME_MS - FRAME_INTERVAL_MS);
    expect(camera.get().uplink).toBe("online");
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    expect(camera.get()).toMatchObject({ phase: "live", uplink: "failing" });
  });

  it("records alongside frames and puts the clip in its thread's composer", async () => {
    const { camera, device, uplink, attachClip, held, goLive, finishRecording } = setup();
    await goLive();
    await camera.startRecording(LIMITS);
    expect(camera.get()).toMatchObject({ recording: "recording", recordingStartedAt: 5_000 });
    expect(device.startRecording).toHaveBeenCalledWith(LIMITS.maxBytes, 180_000, 720);
    const before = uplink.putFrame.mock.calls.length;
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS * 2);
    expect(uplink.putFrame.mock.calls.length).toBe(before + 2);

    const stopped = camera.stopRecording();
    expect(camera.get().recording).toBe("stopping");
    finishRecording();
    expect(await stopped).toEqual({ ...CLIP, threadKey: "mac:t1", startedAt: 3_000 });
    expect(camera.get()).toMatchObject({ phase: "live", recording: "idle" });
    expect(uplink.stopRecording).toHaveBeenCalledTimes(1);
    expect(held).toEqual({ camera: true, microphone: false, awake: true });
    expect(attachClip).toHaveBeenCalledExactlyOnceWith({
      ...CLIP,
      threadKey: "mac:t1",
      startedAt: 3_000,
    });
    expect(camera.get().clips).toEqual([]);
  });

  it.each([
    [600, 180, 180],
    [600, 600, 600],
    [180, 600, 180],
  ])("computer allows %is, connection allows %is: records %is", async (computer, route, max) => {
    const { camera, device, uplink, goLive } = setup();
    uplink.startRecording.mockResolvedValueOnce({ status: 200, maxSeconds: computer });
    await goLive();
    await camera.startRecording({ maxBytes: 2_000_000_000, maxSeconds: route, height: 1080 });
    expect(device.startRecording).toHaveBeenCalledWith(2_000_000_000, max * 1_000, 1080);
    expect(camera.get().recordingMaxSeconds).toBe(max);
  });

  it("keeps a clip that did not fit in the composer until a retry works", async () => {
    const { camera, attachClip, goLive, finishRecording } = setup();
    attachClip.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("disk full"));
    await goLive();
    await camera.startRecording(LIMITS);
    finishRecording();
    await vi.advanceTimersByTimeAsync(0);
    const kept = [{ uri: CLIP.uri, threadKey: "mac:t1", attachFailed: true }];
    expect(camera.get().clips).toMatchObject(kept);
    await camera.retryClips("mac:t2");
    expect(attachClip).toHaveBeenCalledTimes(1);
    await camera.retryClips("mac:t1");
    expect(camera.get().clips).toMatchObject(kept);
    await camera.retryClips("mac:t1");
    expect(camera.get().clips).toEqual([]);
  });

  it("does not record until the computer has a frame", async () => {
    const { camera, device, uplink, held, target } = setup();
    uplink.putFrame.mockResolvedValue(null);
    await camera.start(target);
    await vi.advanceTimersByTimeAsync(0);
    await camera.startRecording(LIMITS);
    expect(camera.get()).toMatchObject({ recording: "idle", error: "offline" });
    expect(uplink.startRecording).not.toHaveBeenCalled();
    expect(device.startRecording).not.toHaveBeenCalled();
    expect(held.microphone).toBe(false);
  });

  it.each([
    [{ status: 409 }, "idle", "superseded"],
    [{ status: null }, "live", "offline"],
    [{ status: 403 }, "idle", "forbidden"],
  ] as const)("does not record when the computer answers %o", async (answer, phase, error) => {
    const { camera, device, uplink, held, goLive } = setup();
    uplink.startRecording.mockResolvedValueOnce(answer);
    await goLive();
    await camera.startRecording(LIMITS);
    expect(camera.get()).toMatchObject({ phase, error, recording: "idle" });
    expect(device.startRecording).not.toHaveBeenCalled();
    expect(held.microphone).toBe(false);
  });

  it.each(["fail at once", "hang"])(
    "keeps recording while frames %s, then recovers",
    async (how) => {
      const { camera, device, uplink, attachClip, goLive, finishRecording } = setup();
      await goLive();
      await camera.startRecording(LIMITS);
      const stuck = Promise.withResolvers<null>();
      uplink.putFrame.mockReturnValue(how === "hang" ? stuck.promise : Promise.resolve(null));
      await vi.advanceTimersByTimeAsync(OUTAGE_MS);
      expect(camera.get()).toMatchObject({
        phase: "live",
        recording: "recording",
        recordingStartedAt: 5_000,
        uplink: "failing",
        error: null,
      });

      uplink.putFrame.mockResolvedValue(204);
      stuck.resolve(null);
      await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
      expect(camera.get()).toMatchObject({
        recording: "recording",
        recordingStartedAt: 5_000,
        uplink: "online",
        error: null,
      });
      expect(device.startRecording).toHaveBeenCalledTimes(1);
      expect(device.stopRecording).not.toHaveBeenCalled();
      expect(attachClip).not.toHaveBeenCalled();

      const durationMs = OUTAGE_MS + FRAME_INTERVAL_MS;
      const stopped = camera.stopRecording();
      finishRecording({ ...CLIP, durationMs });
      expect(await stopped).toMatchObject({ durationMs, startedAt: 5_000 });
      expect(attachClip).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["the time limit", "the user"])(
    "keeps the clip when %s ends a recording during an outage",
    async (ending) => {
      const { camera, uplink, attachClip, held, goLive, finishRecording } = setup();
      await goLive();
      await camera.startRecording(LIMITS);
      uplink.putFrame.mockResolvedValue(null);
      uplink.stopRecording.mockRejectedValue(new Error("offline"));
      await vi.advanceTimersByTimeAsync(OUTAGE_MS);
      expect(camera.get().recording).toBe("recording");

      if (ending === "the user") void camera.stopRecording();
      finishRecording();
      await vi.advanceTimersByTimeAsync(0);
      expect(attachClip).toHaveBeenCalledTimes(1);
      expect(camera.get()).toMatchObject({
        phase: "live",
        recording: "idle",
        uplink: "failing",
        error: null,
        clips: [],
      });
      expect(held).toEqual({ camera: true, microphone: false, awake: true });
    },
  );

  it.each([
    ["the connection is refused", 401, "forbidden"],
    ["the phone may not send files", 403, "forbidden"],
    ["another device took over", 409, "superseded"],
    ["the user left the chat", null, "background"],
  ] as const)("stops at once and keeps the clip when %s", async (_, status, error) => {
    const { camera, device, uplink, attachClip, held, goLive, finishRecording } = setup();
    await goLive();
    await camera.startRecording(LIMITS);
    uplink.putFrame.mockResolvedValue(null);
    await vi.advanceTimersByTimeAsync(OUTAGE_MS);
    if (status === null) {
      void camera.stop("mac:t1", "background");
    } else {
      uplink.putFrame.mockResolvedValue(status);
      await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    }
    expect(camera.get()).toMatchObject({ phase: "idle", recording: "stopping", error });
    expect(device.stop).toHaveBeenCalledTimes(1);
    finishRecording();
    await vi.advanceTimersByTimeAsync(0);
    expect(attachClip).toHaveBeenCalledTimes(1);
    expect(held).toEqual({ camera: false, microphone: false, awake: false });
  });

  it("keeps recording without frames on a phone that cannot run three streams", async () => {
    const { camera, device, goLive, finishRecording } = setup();
    device.startRecording.mockResolvedValueOnce({ framesPaused: true });
    await goLive();
    await camera.startRecording(LIMITS);
    expect(camera.get()).toMatchObject({ recording: "recording", framesPaused: true });
    const before = device.captureFrame.mock.calls.length;
    await vi.advanceTimersByTimeAsync(OUTAGE_MS);
    expect(device.captureFrame.mock.calls.length).toBe(before);
    expect(device.stopRecording).not.toHaveBeenCalled();

    // 电脑这么久没收到帧，已经看不到了；等下一帧送到再说能看到。
    finishRecording();
    expect(camera.get()).toMatchObject({ framesPaused: false, uplink: "connecting" });
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    expect(device.captureFrame.mock.calls.length).toBe(before + 1);
    expect(camera.get().uplink).toBe("online");
  });

  it("releases everything in the background and still keeps the clip", async () => {
    const { camera, attachClip, held, goLive, interrupt, finishRecording } = setup();
    await goLive();
    await camera.startRecording(LIMITS);
    interrupt("background");
    expect(camera.get()).toMatchObject({
      phase: "idle",
      threadKey: "mac:t1",
      recording: "stopping",
      error: "background",
    });
    finishRecording();
    await vi.advanceTimersByTimeAsync(0);
    expect(held).toEqual({ camera: false, microphone: false, awake: false });
    expect(camera.get().recording).toBe("idle");
    expect(attachClip).toHaveBeenCalledExactlyOnceWith({
      ...CLIP,
      threadKey: "mac:t1",
      startedAt: 1_000,
    });
  });

  it("closes a camera that opens after it was stopped", async () => {
    const { camera, device, held, target } = setup();
    const opening = Promise.withResolvers<void>();
    device.start.mockReturnValueOnce(opening.promise);
    const starting = camera.start(target);
    await vi.advanceTimersByTimeAsync(0);
    await camera.stop("mac:t1");
    device.stop.mockClear();
    opening.resolve();
    await starting;
    expect(device.stop).toHaveBeenCalledTimes(1);
    expect(camera.get().phase).toBe("idle");
    expect(held).toEqual({ camera: false, microphone: false, awake: false });
  });

  it.each([
    ["camera", "camera-busy"],
    ["microphone", "microphone-busy"],
  ] as const)("reports a %s already in use and leaves it alone", async (name, error) => {
    const { camera, held, goLive } = setup();
    held[name] = true;
    await goLive();
    await camera.startRecording(LIMITS);
    expect(camera.get()).toMatchObject({ error, recording: "idle" });
    expect(held[name]).toBe(true);
  });

  it.each([
    ["camera", "camera-permission", "idle"],
    ["microphone", "microphone-permission", "live"],
  ] as const)("reports a denied %s permission", async (name, error, phase) => {
    const { camera, held, granted, goLive } = setup();
    granted[name] = false;
    await goLive();
    await camera.startRecording(LIMITS);
    expect(camera.get()).toMatchObject({ error, phase, recording: "idle" });
    expect(held[name]).toBe(false);
  });

  it("stops only its own thread, says why it closed, and moves when opened elsewhere", async () => {
    const { camera, device, held, target } = setup();
    await camera.start(target);
    await camera.stop("mac:t2");
    expect(camera.get().phase).toBe("live");

    await camera.start({ ...target, threadKey: "mac:t2" });
    expect(device.stop).toHaveBeenCalledTimes(1);
    expect(camera.get()).toMatchObject({ phase: "live", threadKey: "mac:t2", error: null });

    await camera.stop("mac:t2", "background");
    expect(camera.get()).toMatchObject({
      phase: "idle",
      threadKey: "mac:t2",
      error: "background",
    });
    expect(held.camera).toBe(false);
    camera.dismissError();
    expect(camera.get().error).toBe(null);
  });
});
