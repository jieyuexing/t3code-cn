import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";

import { abortComposerDraftOperations } from "../../state/composerDraftOperations";
import { createLiveCameraClips } from "./liveCameraClips.cn";

import {
  createLiveCamera,
  FRAME_INTERVAL_MS,
  STALE_FRAME_MS,
  type LiveCameraClip,
  type LiveCameraDependencies,
  type LiveCameraDevice,
  type LiveCameraFrame,
  type LiveCameraUplink,
  type NativeRecordingResult,
} from "./liveCameraSession.cn";

const CLIP = {
  id: "clip-1",
  threadKey: "mac:t1",
  startedAt: 1_000,
  uri: "file:///clip.mp4",
  durationMs: 4_000,
  sizeBytes: 9_000,
  hasAudio: true,
};
const LIMITS = { maxBytes: 50_000_000, maxSeconds: 180, height: 720 } as const;
/** 比电脑那边 10 秒的断流判定长得多。 */
const OUTAGE_MS = 30_000;

function setup() {
  const held = { camera: false, microphone: false, awake: false };
  const granted: { camera: boolean | Promise<boolean>; microphone: boolean } = {
    camera: true,
    microphone: true,
  };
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
    startRecording: vi.fn<LiveCameraDevice["startRecording"]>(async () => ({
      framesPaused: false,
    })),
    stopRecording: vi.fn(async () => {}),
    onInterrupted: (listener) => {
      interrupted = listener;
    },
    onRecordingFinished: (listener) => {
      finished = listener;
    },
  } satisfies LiveCameraDevice;
  let recordings = 0;
  const uplink = {
    putFrame: vi.fn<LiveCameraUplink["putFrame"]>(async () => 204),
    startRecording: vi.fn<LiveCameraUplink["startRecording"]>(async () => ({
      status: 200,
      started: { recordingId: `r${++recordings}`, maxSeconds: 600 },
    })),
    stopRecording: vi.fn<LiveCameraUplink["stopRecording"]>(async () => {}),
    stop: vi.fn(async () => {}),
  } satisfies LiveCameraUplink;
  const target = { threadKey: "mac:t1", uplink };
  const attachClip = vi.fn(async () => true);
  const leftoverClips = vi.fn<LiveCameraDependencies["leftoverClips"]>(async () => []);
  const camera = createLiveCamera({
    device,
    attachClip,
    leftoverClips,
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
    leftoverClips,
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
    expect(device.startRecording).toHaveBeenCalledWith("mac:t1", LIMITS.maxBytes, 180_000, 720);
    const before = uplink.putFrame.mock.calls.length;
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS * 2);
    expect(uplink.putFrame.mock.calls.length).toBe(before + 2);

    const stopped = camera.stopRecording();
    expect(camera.get().recording).toBe("stopping");
    finishRecording();
    expect(await stopped).toEqual(CLIP);
    expect(camera.get()).toMatchObject({ phase: "live", recording: "idle" });
    expect(uplink.stopRecording).toHaveBeenCalledExactlyOnceWith("r1");
    expect(held).toEqual({ camera: true, microphone: false, awake: true });
    expect(attachClip).toHaveBeenCalledExactlyOnceWith(CLIP);
    expect(camera.get().clips).toEqual([]);
  });

  it.each([
    [600, 180, 180],
    [600, 600, 600],
    [180, 600, 180],
  ])("computer allows %is, connection allows %is: records %is", async (computer, route, max) => {
    const { camera, device, uplink, goLive } = setup();
    uplink.startRecording.mockResolvedValueOnce({
      status: 200,
      started: { recordingId: "r1", maxSeconds: computer },
    });
    await goLive();
    await camera.startRecording({ maxBytes: 2_000_000_000, maxSeconds: route, height: 1080 });
    expect(device.startRecording).toHaveBeenCalledWith("mac:t1", 2_000_000_000, max * 1_000, 1080);
    expect(camera.get().recordingMaxSeconds).toBe(max);
  });

  it("keeps a clip that did not fit in the composer until a retry works", async () => {
    const { camera, attachClip, goLive, finishRecording } = setup();
    attachClip.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("disk full"));
    await goLive();
    await camera.startRecording(LIMITS);
    finishRecording();
    await vi.advanceTimersByTimeAsync(0);
    const kept = [{ ...CLIP, attachFailed: true }];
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
      expect(await stopped).toMatchObject({ durationMs });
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
      await vi.advanceTimersByTimeAsync(0);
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
    expect(attachClip).toHaveBeenCalledExactlyOnceWith(CLIP);
  });

  it("closes a camera that opens after it was stopped", async () => {
    const { camera, device, held, target } = setup();
    const opening = Promise.withResolvers<void>();
    device.start.mockReturnValueOnce(opening.promise);
    const starting = camera.start(target);
    await vi.advanceTimersByTimeAsync(0);
    const stopping = camera.stop("mac:t1");
    opening.resolve();
    await Promise.all([starting, stopping]);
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

  it("says when storage is already too full to start recording", async () => {
    const { camera, device, uplink, held, goLive } = setup();
    device.startRecording.mockRejectedValueOnce({ code: "recording-storage-full" });
    await goLive();
    await camera.startRecording(LIMITS);
    expect(camera.get()).toMatchObject({
      phase: "live",
      recording: "idle",
      error: "recording-storage-full",
    });
    expect(uplink.stopRecording).toHaveBeenCalledWith("r1");
    expect(held.microphone).toBe(false);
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

  it("claims frames for the computer's recording only while it is recording", async () => {
    const { camera, device, uplink, goLive, finishRecording } = setup();
    const claims = () => uplink.putFrame.mock.calls.map(([, { recordingId }]) => recordingId);
    const second = () => vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    await goLive();
    // 停止请求一直到不了电脑。
    uplink.stopRecording.mockReturnValue(new Promise(() => {}));
    await camera.startRecording(LIMITS);
    await second();
    expect(claims()).toEqual([null, "r1"]);

    // 停止前取的帧到停止后才压好，也不再认领。
    const encoding = Promise.withResolvers<LiveCameraFrame>();
    device.captureFrame.mockReturnValueOnce(encoding.promise);
    await second();
    void camera.stopRecording();
    encoding.resolve({ jpeg: new Uint8Array(3), capturedAt: 6_000 });
    await second();
    finishRecording();
    await second();
    expect(claims()).toEqual([null, "r1", null, null, null]);

    // 开录前取的帧到开录后才压好，不算进新的这一段。
    const beforeStart = Promise.withResolvers<LiveCameraFrame>();
    device.captureFrame.mockReturnValueOnce(beforeStart.promise);
    await second();
    await camera.startRecording(LIMITS);
    beforeStart.resolve({ jpeg: new Uint8Array(3), capturedAt: 9_000 });
    await second();
    expect(claims().slice(5)).toEqual([null, "r2"]);

    // 手机自己到时限结束时没有「停止中」这一步，同样立刻不认领。
    finishRecording();
    await second();
    expect(claims().slice(7)).toEqual([null]);
    expect(uplink.stopRecording.mock.calls).toEqual([["r1"], ["r2"]]);
  });

  it("never opens a camera for a chat the user already left", async () => {
    const { camera, device, uplink, held, granted, target, goLive } = setup();
    await goLive();
    const releasing = Promise.withResolvers<void>();
    device.stop.mockReturnValueOnce(releasing.promise);
    const next = { ...uplink, putFrame: vi.fn<LiveCameraUplink["putFrame"]>(async () => 204) };
    const closing = camera.stop("mac:t1");
    const opening = camera.start({ threadKey: "mac:t2", uplink: next });
    void camera.stop("mac:t2", "background");
    // 同一会话快速关掉、重开、又离开。
    const reopening = camera.start(target);
    void camera.stop("mac:t1", "background");
    releasing.resolve();
    await Promise.all([closing, opening, reopening]);
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    expect(device.start).toHaveBeenCalledTimes(1);
    expect(next.putFrame).not.toHaveBeenCalled();
    expect(camera.get()).toMatchObject({ phase: "idle", error: "background" });

    // 权限弹窗还开着就离开，之后才点允许。
    const allowed = Promise.withResolvers<boolean>();
    granted.camera = allowed.promise;
    const asking = camera.start(target);
    await vi.advanceTimersByTimeAsync(0);
    await camera.stop("mac:t1");
    allowed.resolve(true);
    await asking;
    expect(device.start).toHaveBeenCalledTimes(1);
    expect(held).toEqual({ camera: false, microphone: false, awake: false });
  });

  it("a refused or late recording start of one chat leaves the next chat's camera on", async () => {
    const { camera, device, uplink, held, target, goLive } = setup();
    await goLive();
    uplink.startRecording.mockResolvedValueOnce({ status: 403 });
    uplink.stopRecording.mockReturnValue(new Promise(() => {}));
    const sent = uplink.putFrame.mock.calls.length;
    const refused = camera.startRecording(LIMITS);
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    expect(camera.get()).toMatchObject({ phase: "idle", recording: "idle", error: "forbidden" });
    expect(uplink.putFrame.mock.calls.length).toBe(sent);
    expect(uplink.stopRecording).not.toHaveBeenCalled();
    await refused;

    await goLive();
    const answer = Promise.withResolvers<{ status: number }>();
    uplink.startRecording.mockReturnValueOnce(answer.promise);
    const late = camera.startRecording(LIMITS);
    await vi.advanceTimersByTimeAsync(0);
    await camera.start({ ...target, threadKey: "mac:t2" });
    await vi.advanceTimersByTimeAsync(0);
    await camera.startRecording(LIMITS);
    answer.resolve({ status: 403 });
    await late;
    expect(camera.get()).toMatchObject({
      phase: "live",
      threadKey: "mac:t2",
      recording: "recording",
      error: null,
    });
    expect(device.stop).toHaveBeenCalledTimes(2);
    expect(held).toEqual({ camera: true, microphone: true, awake: true });
  });

  it("drops frames taken before a close or a flip, whatever they end in", async () => {
    const { camera, device, uplink, goLive, target } = setup();
    await goLive();
    const flipped = Promise.withResolvers<LiveCameraFrame>();
    device.captureFrame.mockReturnValueOnce(flipped.promise);
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    await camera.switchCamera();
    flipped.reject({ code: "stopped" });
    await vi.advanceTimersByTimeAsync(0);
    expect(camera.get()).toMatchObject({ phase: "live", facing: "front", error: null });
    const sent = uplink.putFrame.mock.calls.length;
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    expect(uplink.putFrame.mock.calls.length).toBe(sent + 1);

    // 上传还在路上时关闭，请求当场取消，迟到的失败不算数。
    const answer = Promise.withResolvers<number>();
    uplink.putFrame.mockReturnValueOnce(answer.promise);
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    const { signal } = uplink.putFrame.mock.lastCall![1];
    expect(signal.aborted).toBe(false);
    await camera.stop("mac:t1");
    expect(signal.aborted).toBe(true);
    await camera.start({ ...target, threadKey: "mac:t2" });
    await vi.advanceTimersByTimeAsync(0);
    answer.resolve(500);
    await vi.advanceTimersByTimeAsync(0);
    expect(camera.get()).toMatchObject({
      phase: "live",
      threadKey: "mac:t2",
      uplink: "online",
      error: null,
    });

    const closed = Promise.withResolvers<LiveCameraFrame>();
    device.captureFrame.mockReturnValueOnce(closed.promise);
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    const before = uplink.putFrame.mock.calls.length;
    await camera.stop("mac:t2");
    closed.resolve({ jpeg: new Uint8Array(3), capturedAt: 9_000 });
    await vi.advanceTimersByTimeAsync(0);
    expect(uplink.putFrame.mock.calls.length).toBe(before);
  });

  it.each([
    [{ endedBy: "storage-full" }, "recording-storage-full"],
    [{ endedBy: "size-limit" }, "recording-size-limit"],
    [{ hasAudio: false }, "recording-silent"],
    [{}, null],
  ] as const)("keeps a clip that ended with %o and says so", async (ending, error) => {
    const { camera, attachClip, goLive, finishRecording } = setup();
    await goLive();
    await camera.startRecording(LIMITS);
    finishRecording({ ...CLIP, ...ending });
    await vi.advanceTimersByTimeAsync(0);
    expect(camera.get()).toMatchObject({ phase: "live", recording: "idle", error });
    expect(attachClip).toHaveBeenCalledTimes(1);
  });

  it("offers clips left over from the last run for a retry, once each", async () => {
    const { camera, attachClip, leftoverClips } = setup();
    leftoverClips.mockResolvedValue([CLIP]);
    await camera.recoverClips();
    await camera.recoverClips();
    expect(camera.get().clips).toEqual([{ ...CLIP, attachFailed: true }]);
    expect(attachClip).not.toHaveBeenCalled();
    await camera.retryClips("mac:t1");
    expect(attachClip).toHaveBeenCalledTimes(1);
    expect(camera.get().clips).toEqual([]);
  });
});

describe("live camera clips", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const DAY_MS = 24 * 60 * 60 * 1_000;
  const setupClips = (
    options: { readonly exists?: boolean | null; readonly now?: number } = {},
  ) => {
    const calls: string[] = [];
    const drafts = new Map<string, string>();
    const save = vi.fn(async () => void calls.push("save"));
    const copy = vi.fn(async (clip: LiveCameraClip): Promise<string | null> => clip.id);
    const discardCopy = vi.fn(async () => {});
    const insert = vi.fn((draftKey: string, attachment: string) => {
      drafts.set(draftKey, attachment);
      return true;
    });
    const clips = createLiveCameraClips<string>({
      recordings: {
        list: async () => [CLIP],
        remove: async (id) => void calls.push(`remove ${id}`),
      },
      drafts: {
        loaded: async () => {},
        holds: (id) => [...drafts.values()].includes(id),
        copy,
        discardCopy,
        insert,
        save,
      },
      threadExists: async () => (options.exists === undefined ? true : options.exists),
      now: () => options.now ?? CLIP.startedAt,
    });
    return { ...clips, calls, drafts, save, copy, discardCopy, insert };
  };

  it("deletes the original only once the draft holding it is on disk", async () => {
    const { attach, leftover, calls, drafts, save, copy } = setupClips();
    save.mockRejectedValueOnce(new Error("disk full"));
    await expect(attach(CLIP)).rejects.toThrow("disk full");
    expect(drafts.get(CLIP.threadKey)).toBe(CLIP.id);
    expect(calls).toEqual([]);

    // 存储腾出来后重试，不会再放一份。
    expect(await attach(CLIP)).toBe(true);
    expect(copy).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["save", "remove clip-1"]);

    // 草稿存好、原件没删就被杀：重启后不再提示，只补删原件。
    expect(await leftover()).toEqual([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(["save", "remove clip-1", "save", "remove clip-1"]);
  });

  it("keeps the original when the draft took it for a file it already has", async () => {
    const { attach, calls, insert } = setupClips();
    insert.mockReturnValueOnce(true);
    expect(await attach(CLIP)).toBe(false);
    expect(calls).toEqual([]);
  });

  it("does not bring back the draft of a deleted chat, and keeps the recording", async () => {
    const deletedWhileCopying = setupClips();
    deletedWhileCopying.copy.mockImplementationOnce(async (clip) => {
      abortComposerDraftOperations(clip.threadKey);
      return clip.id;
    });
    const full = setupClips();
    full.copy.mockResolvedValueOnce(null);
    // 问不到电脑时也先留着，等用户重试。
    for (const { attach, calls, drafts, discardCopy, copies } of [
      { ...deletedWhileCopying, copies: 1 },
      { ...setupClips({ exists: false }), copies: 1 },
      { ...setupClips({ exists: null }), copies: 1 },
      { ...full, copies: 0 },
    ]) {
      expect(await attach(CLIP)).toBe(false);
      expect(drafts.size).toBe(0);
      expect(discardCopy).toHaveBeenCalledTimes(copies);
      expect(calls).toEqual([]);
    }
  });

  it.each([
    [false, 8, ["remove clip-1"]],
    [false, 6, []],
    [null, 8, []],
    [true, 8, []],
  ])("chat exists: %s, recording %i days old: %o", async (exists, days, expected) => {
    const { leftover, calls } = setupClips({ exists, now: CLIP.startedAt + days * DAY_MS });
    expect(await leftover()).toEqual([CLIP]);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(expected);
  });
});
