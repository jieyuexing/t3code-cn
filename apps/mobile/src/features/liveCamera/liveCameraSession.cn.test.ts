import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";

import { abortComposerDraftOperations } from "../../state/composerDraftOperations";
import { type AgentVideo, createAgentVideoSender } from "./liveCameraAgentVideo.cn";
import { createLiveCameraClips } from "./liveCameraClips.cn";

import {
  createLiveCamera,
  FRAME_INTERVAL_MS,
  STALE_FRAME_MS,
  type LiveCameraClip,
  type LiveCameraCommand,
  type LiveCameraDependencies,
  type LiveCameraDevice,
  type LiveCameraFrame,
  type LiveCameraUplink,
  type NativeRecordingResult,
  type RecordingLimits,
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
const LIMITS: RecordingLimits = { maxBytes: 50_000_000, maxSeconds: 180, height: 720 };
const AT_REST = { zoom: 1, minZoom: 1, maxZoom: 8, torch: false };
/** 电脑收下了一张画面，没有指令。 */
const TAKEN = { status: 204, command: null };
/** 比电脑那边 10 秒的断流判定长得多。 */
const OUTAGE_MS = 30_000;

type DistributiveOmit<T, Key extends PropertyKey> = T extends unknown ? Omit<T, Key> : never;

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
    controls: vi.fn<LiveCameraDevice["controls"]>(async () => AT_REST),
    setZoom: vi.fn(async () => {}),
    setTorch: vi.fn(async () => {}),
    onInterrupted: (listener) => {
      interrupted = listener;
    },
    onRecordingFinished: (listener) => {
      finished = listener;
    },
  } satisfies LiveCameraDevice;
  let recordings = 0;
  let commands = 0;
  const uplink = {
    putFrame: vi.fn<LiveCameraUplink["putFrame"]>(async () => TAKEN),
    startRecording: vi.fn<LiveCameraUplink["startRecording"]>(async () => ({
      status: 200,
      started: { recordingId: `r${++recordings}`, maxSeconds: 600 },
    })),
    stopRecording: vi.fn<LiveCameraUplink["stopRecording"]>(async () => {}),
    reportCommand: vi.fn<LiveCameraUplink["reportCommand"]>(async () => 204),
    stop: vi.fn(async () => {}),
  } satisfies LiveCameraUplink;
  const limits = vi.fn(() => LIMITS);
  const target = { threadKey: "mac:t1", uplink, limits };
  const sendVideo = vi.fn<LiveCameraDependencies["sendVideo"]>(async () => {});
  const requestMicrophonePermission = vi.fn(async () => granted.microphone);
  const attachClip = vi.fn(async () => true);
  const leftoverClips = vi.fn<LiveCameraDependencies["leftoverClips"]>(async () => []);
  const camera = createLiveCamera({
    device,
    attachClip,
    leftoverClips,
    requestCameraPermission: async () => granted.camera,
    requestMicrophonePermission,
    microphoneGranted: async () => granted.microphone,
    sendVideo,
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
    /** Agent 的一条指令随下一帧的答复到达手机。 */
    command: async (command: DistributiveOmit<LiveCameraCommand, "id">) => {
      const id = `c${++commands}`;
      uplink.putFrame.mockResolvedValueOnce({ status: 200, command: { ...command, id } });
      await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
      return id;
    },
    device,
    uplink,
    limits,
    sendVideo,
    requestMicrophonePermission,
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
    const slow = Promise.withResolvers<typeof TAKEN>();
    uplink.putFrame.mockReturnValueOnce(slow.promise);
    await camera.start(target);
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS * 3);
    expect(device.captureFrame).toHaveBeenCalledTimes(1);
    expect(camera.get()).toMatchObject({ phase: "live", uplink: "connecting" });

    slow.resolve(TAKEN);
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    expect(device.captureFrame).toHaveBeenCalledTimes(2);
    expect(camera.get()).toMatchObject({ uplink: "online", lastFrameAt: 1_234 });
  });

  it("shows a failing uplink, keeps the camera on and recovers", async () => {
    const { camera, uplink, target } = setup();
    uplink.putFrame.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...TAKEN, status: 500 });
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
    uplink.putFrame.mockResolvedValueOnce({ ...TAKEN, status });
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
    await camera.startRecording();
    expect(camera.get()).toMatchObject({ recording: "recording", recordingStartedAt: 5_000 });
    expect(device.startRecording).toHaveBeenCalledWith(
      "mac:t1",
      LIMITS.maxBytes,
      180_000,
      720,
      null,
    );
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
    const { camera, device, uplink, limits, goLive } = setup();
    limits.mockReturnValue({ maxBytes: 2_000_000_000, maxSeconds: route, height: 1080 });
    uplink.startRecording.mockResolvedValueOnce({
      status: 200,
      started: { recordingId: "r1", maxSeconds: computer },
    });
    await goLive();
    await camera.startRecording();
    expect(device.startRecording).toHaveBeenCalledWith(
      "mac:t1",
      2_000_000_000,
      max * 1_000,
      1080,
      null,
    );
    expect(camera.get().recordingMaxSeconds).toBe(max);
  });

  it("keeps a clip that did not fit in the composer until a retry works", async () => {
    const { camera, attachClip, goLive, finishRecording } = setup();
    attachClip.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("disk full"));
    await goLive();
    await camera.startRecording();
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
    await camera.startRecording();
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
    await camera.startRecording();
    expect(camera.get()).toMatchObject({ phase, error, recording: "idle" });
    expect(device.startRecording).not.toHaveBeenCalled();
    expect(held.microphone).toBe(false);
  });

  it.each(["fail at once", "hang"])(
    "keeps recording while frames %s, then recovers",
    async (how) => {
      const { camera, device, uplink, attachClip, goLive, finishRecording } = setup();
      await goLive();
      await camera.startRecording();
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

      uplink.putFrame.mockResolvedValue(TAKEN);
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
      await camera.startRecording();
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
    await camera.startRecording();
    uplink.putFrame.mockResolvedValue(null);
    await vi.advanceTimersByTimeAsync(OUTAGE_MS);
    if (status === null) {
      void camera.stop("mac:t1", "background");
      await vi.advanceTimersByTimeAsync(0);
    } else {
      uplink.putFrame.mockResolvedValue({ ...TAKEN, status });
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
    await camera.startRecording();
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
    await camera.startRecording();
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
    expect(device.stop).toHaveBeenCalledTimes(1);
    opening.resolve();
    await Promise.all([starting, stopping]);
    expect(device.stop).toHaveBeenCalledTimes(2);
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
    await camera.startRecording();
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
    await camera.startRecording();
    expect(camera.get()).toMatchObject({ error, phase, recording: "idle" });
    expect(held[name]).toBe(false);
  });

  it("says when storage is already too full to start recording", async () => {
    const { camera, device, uplink, held, goLive } = setup();
    device.startRecording.mockRejectedValueOnce({ code: "recording-storage-full" });
    await goLive();
    await camera.startRecording();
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
    await camera.startRecording();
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
    await camera.startRecording();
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
    const next = { ...uplink, putFrame: vi.fn<LiveCameraUplink["putFrame"]>(async () => TAKEN) };
    const closing = camera.stop("mac:t1");
    const opening = camera.start({ ...target, threadKey: "mac:t2", uplink: next });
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
    const refused = camera.startRecording();
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    expect(camera.get()).toMatchObject({ phase: "idle", recording: "idle", error: "forbidden" });
    expect(uplink.putFrame.mock.calls.length).toBe(sent);
    expect(uplink.stopRecording).not.toHaveBeenCalled();
    await refused;

    await goLive();
    const answer = Promise.withResolvers<{ status: number }>();
    uplink.startRecording.mockReturnValueOnce(answer.promise);
    const late = camera.startRecording();
    await vi.advanceTimersByTimeAsync(0);
    await camera.start({ ...target, threadKey: "mac:t2" });
    await vi.advanceTimersByTimeAsync(0);
    await camera.startRecording();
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
    const answer = Promise.withResolvers<typeof TAKEN>();
    uplink.putFrame.mockReturnValueOnce(answer.promise);
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    const { signal } = uplink.putFrame.mock.lastCall![1];
    expect(signal.aborted).toBe(false);
    await camera.stop("mac:t1");
    expect(signal.aborted).toBe(true);
    await camera.start({ ...target, threadKey: "mac:t2" });
    await vi.advanceTimersByTimeAsync(0);
    answer.resolve({ ...TAKEN, status: 500 });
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
    await camera.startRecording();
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

describe("the agent's camera commands", () => {
  beforeEach(() => void vi.useFakeTimers({ now: 5_000 }));
  afterEach(() => void vi.useRealTimers());

  it("asks for the microphone when the camera opens, and still shows a picture without it", async () => {
    const { camera, granted, requestMicrophonePermission, command, goLive, uplink } = setup();
    granted.microphone = false;
    await goLive();
    expect(requestMicrophonePermission).toHaveBeenCalledTimes(1);
    expect(camera.get()).toMatchObject({ phase: "live", uplink: "online", error: null });
    // Agent 开录时手机上没人点弹窗，只查不问。
    const id = await command({ action: "start_recording" });
    expect(requestMicrophonePermission).toHaveBeenCalledTimes(1);
    expect(uplink.reportCommand).toHaveBeenCalledExactlyOnceWith(id, {
      error: "microphone-permission",
    });
    expect(camera.get()).toMatchObject({ phase: "live", recording: "idle", error: null });
  });

  it("records, stops and sends the file straight to the computer", async () => {
    const { camera, device, uplink, sendVideo, attachClip, command, goLive, finishRecording } =
      setup();
    await goLive();
    const start = await command({ action: "start_recording", maxSeconds: 30 });
    expect(uplink.startRecording).toHaveBeenCalledExactlyOnceWith(start);
    expect(device.startRecording).toHaveBeenCalledWith(
      "mac:t1",
      LIMITS.maxBytes,
      30_000,
      720,
      "r1",
    );
    expect(uplink.reportCommand).toHaveBeenLastCalledWith(start, {
      ...AT_REST,
      facing: "back",
      recordingId: "r1",
      maxSeconds: 30,
    });
    expect(camera.get()).toMatchObject({ recording: "recording", agentRecording: true });

    device.stopRecording.mockImplementationOnce(async () => finishRecording());
    const stop = await command({ action: "stop_recording" });
    expect(uplink.reportCommand).toHaveBeenLastCalledWith(stop, {
      ...AT_REST,
      facing: "back",
      recordingId: "r1",
    });
    expect(sendVideo).toHaveBeenCalledExactlyOnceWith(
      { threadKey: "mac:t1", recordingId: "r1", clip: CLIP, problem: null },
      expect.any(Function),
    );
    expect(attachClip).not.toHaveBeenCalled();
    expect(camera.get()).toMatchObject({ agentRecording: false, clips: [], uploads: [] });

    // 再说一次停，仍指向刚才那段，不报错也不另录。
    const again = await command({ action: "stop_recording" });
    expect(uplink.reportCommand).toHaveBeenLastCalledWith(
      again,
      expect.objectContaining({ recordingId: "r1" }),
    );
    expect(device.stopRecording).toHaveBeenCalledTimes(1);
  });

  it("lets the user stop the agent's recording, but not the other way round", async () => {
    const { camera, device, uplink, sendVideo, attachClip, command, goLive, finishRecording } =
      setup();
    await goLive();
    const early = await command({ action: "stop_recording" });
    expect(uplink.reportCommand).toHaveBeenLastCalledWith(early, { error: "not-recording" });

    await command({ action: "start_recording" });
    const stopped = camera.stopRecording();
    finishRecording();
    await stopped;
    expect(sendVideo).toHaveBeenCalledTimes(1);
    expect(attachClip).not.toHaveBeenCalled();

    await camera.startRecording();
    expect(camera.get().agentRecording).toBe(false);
    const stop = await command({ action: "stop_recording" });
    expect(uplink.reportCommand).toHaveBeenLastCalledWith(stop, { error: "user-recording" });
    const start = await command({ action: "start_recording" });
    expect(uplink.reportCommand).toHaveBeenLastCalledWith(start, { error: "already-recording" });
    expect(device.stopRecording).toHaveBeenCalledTimes(1);
    expect(camera.get().recording).toBe("recording");
    finishRecording();
    await vi.advanceTimersByTimeAsync(0);
    expect(attachClip).toHaveBeenCalledTimes(1);
  });

  it("switches camera, zooms and lights up, and reports what the phone really did", async () => {
    const { camera, device, uplink, command, goLive } = setup();
    await goLive();
    const flip = await command({ action: "flip" });
    expect(device.start).toHaveBeenLastCalledWith("front");
    expect(camera.get().facing).toBe("front");
    expect(uplink.reportCommand).toHaveBeenLastCalledWith(flip, { ...AT_REST, facing: "front" });

    device.controls.mockResolvedValueOnce({ ...AT_REST, zoom: 8 });
    const zoom = await command({ action: "zoom", zoom: 50 });
    expect(device.setZoom).toHaveBeenCalledExactlyOnceWith(50);
    expect(uplink.reportCommand).toHaveBeenLastCalledWith(
      zoom,
      expect.objectContaining({ zoom: 8 }),
    );

    device.setTorch.mockRejectedValueOnce({ code: "no-torch" });
    const torch = await command({ action: "torch", on: true });
    expect(uplink.reportCommand).toHaveBeenLastCalledWith(torch, { error: "no-torch" });

    // 录制中换镜头会让后面的画面录不进文件，所以不碰镜头，照旧录着。
    await command({ action: "start_recording" });
    device.start.mockClear();
    const refused = await command({ action: "flip" });
    expect(uplink.reportCommand).toHaveBeenLastCalledWith(refused, {
      error: "flip-while-recording",
    });
    await camera.switchCamera();
    expect(device.start).not.toHaveBeenCalled();
    expect(camera.get()).toMatchObject({ facing: "front", recording: "recording", phase: "live" });
    const before = device.captureFrame.mock.calls.length;
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    expect(device.captureFrame.mock.calls.length).toBe(before + 1);
  });

  it("ignores a command that arrives late or after the camera closed", async () => {
    const { camera, device, uplink, goLive, target } = setup();
    const answer = { status: 200, command: { id: "old", action: "start_recording" } } as const;
    await goLive();
    const stuck = Promise.withResolvers<typeof answer>();
    uplink.putFrame.mockReturnValueOnce(stuck.promise);
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS + 3_001);
    stuck.resolve(answer);
    await vi.advanceTimersByTimeAsync(0);
    expect(uplink.reportCommand).toHaveBeenCalledExactlyOnceWith("old", { error: "late" });

    const closing = Promise.withResolvers<typeof answer>();
    uplink.putFrame.mockReturnValueOnce(closing.promise);
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    await camera.stop("mac:t1", "background");
    await camera.start({ ...target, threadKey: "mac:t2" });
    closing.resolve(answer);
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    expect(uplink.reportCommand).toHaveBeenCalledTimes(1);
    expect(uplink.startRecording).not.toHaveBeenCalled();
    expect(device.startRecording).not.toHaveBeenCalled();
  });

  it("drops a start that was on its way when the user pressed stop, but not a later one", async () => {
    const { camera, device, uplink, command, goLive, finishRecording } = setup();
    await goLive();
    await camera.startRecording();
    const onItsWay = Promise.withResolvers<{ status: number; command: LiveCameraCommand }>();
    uplink.putFrame.mockReturnValueOnce(onItsWay.promise);
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    const stopped = camera.stopRecording();
    finishRecording();
    await stopped;
    await vi.advanceTimersByTimeAsync(400);
    onItsWay.resolve({ status: 200, command: { id: "old", action: "start_recording" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(uplink.reportCommand).toHaveBeenLastCalledWith("old", { error: "user-acted" });
    expect(device.startRecording).toHaveBeenCalledTimes(1);

    await command({ action: "start_recording" });
    expect(camera.get()).toMatchObject({ recording: "recording", agentRecording: true });
  });

  it("drops a start when the user stops or switches while the lens state is being read", async () => {
    const stopping = setup();
    await stopping.goLive();
    await stopping.camera.startRecording();
    const reading = Promise.withResolvers<typeof AT_REST>();
    stopping.device.controls.mockReturnValueOnce(reading.promise);
    await stopping.command({ action: "start_recording" });
    const stopped = stopping.camera.stopRecording();
    stopping.finishRecording();
    await stopped;
    reading.resolve(AT_REST);
    await vi.advanceTimersByTimeAsync(0);
    expect(stopping.uplink.reportCommand).toHaveBeenLastCalledWith(expect.anything(), {
      error: "user-acted",
    });
    expect(stopping.device.startRecording).toHaveBeenCalledTimes(1);

    const { camera, device, uplink, goLive, command } = setup();
    await goLive();
    const slow = Promise.withResolvers<typeof AT_REST>();
    device.controls.mockReturnValueOnce(slow.promise);
    await command({ action: "start_recording" });
    device.start.mockReturnValueOnce(new Promise(() => {}));
    void camera.switchCamera();
    slow.resolve(AT_REST);
    await vi.advanceTimersByTimeAsync(0);
    expect(uplink.reportCommand).toHaveBeenLastCalledWith(expect.anything(), { error: "busy" });
    expect(device.startRecording).not.toHaveBeenCalled();
  });

  it("closes at once while the lens is still zooming or switching", async () => {
    const zooming = setup();
    await zooming.goLive();
    await zooming.command({ action: "start_recording" });
    zooming.device.setZoom.mockReturnValueOnce(new Promise(() => {}));
    await zooming.command({ action: "zoom", zoom: 2 });
    await zooming.camera.stop("mac:t1");
    expect(zooming.device.stop).toHaveBeenCalled();
    expect(zooming.held.camera).toBe(false);

    // 镜头正在打开时关掉：马上关一次，等它开完再关一次，最后一定是关着的。
    const { camera, device, held, uplink, goLive, command } = setup();
    const order: string[] = [];
    const opening = Promise.withResolvers<void>();
    await goLive();
    device.stop.mockImplementation(async () => void order.push("stop"));
    device.start.mockImplementationOnce(async () => {
      await opening.promise;
      order.push("open");
    });
    await command({ action: "flip" });
    const closed = camera.stop("mac:t1");
    expect(order).toEqual(["stop"]);
    opening.resolve();
    await closed;
    expect(order).toEqual(["stop", "open", "stop"]);
    expect(held.camera).toBe(false);
    expect(uplink.reportCommand).not.toHaveBeenCalled();
    expect(camera.get()).toMatchObject({ phase: "idle", facing: "back" });
  });

  it("does not blame the camera when the user switches it during a zoom", async () => {
    const { camera, device, uplink, command, goLive } = setup();
    await goLive();
    const zoom = Promise.withResolvers<void>();
    device.setZoom.mockReturnValueOnce(zoom.promise);
    const id = await command({ action: "zoom", zoom: 2 });
    await camera.switchCamera();
    zoom.reject({ code: "camera-failed" });
    await vi.advanceTimersByTimeAsync(0);
    expect(uplink.reportCommand).toHaveBeenLastCalledWith(id, { error: "busy" });
  });

  it("does not keep recording once the computer gave up on the start", async () => {
    const { camera, device, uplink, sendVideo, command, goLive, finishRecording } = setup();
    await goLive();
    uplink.startRecording.mockResolvedValueOnce({ status: 410 });
    const expired = await command({ action: "start_recording" });
    expect(device.startRecording).not.toHaveBeenCalled();
    expect(uplink.reportCommand).toHaveBeenLastCalledWith(expired, { error: "late" });
    expect(camera.get()).toMatchObject({ phase: "live", recording: "idle" });

    uplink.reportCommand.mockResolvedValueOnce(410);
    await command({ action: "start_recording" });
    expect(device.stopRecording).toHaveBeenCalledTimes(1);
    finishRecording();
    await vi.advanceTimersByTimeAsync(0);
    expect(sendVideo).toHaveBeenCalledTimes(1);

    // 回报只是没送到：手机照常录，恢复后电脑看得到这一段。
    uplink.reportCommand.mockResolvedValueOnce(null);
    await command({ action: "start_recording" });
    expect(camera.get().recording).toBe("recording");
    expect(device.stopRecording).toHaveBeenCalledTimes(1);
  });

  it("can still be stopped on a phone that records without frames", async () => {
    const { camera, device, uplink, command, goLive, finishRecording } = setup();
    device.startRecording.mockResolvedValueOnce({ framesPaused: true });
    await goLive();
    await command({ action: "start_recording" });
    const captured = device.captureFrame.mock.calls.length;
    await vi.advanceTimersByTimeAsync(OUTAGE_MS);
    expect(device.captureFrame.mock.calls.length).toBe(captured);
    expect(uplink.putFrame).toHaveBeenLastCalledWith(
      null,
      expect.objectContaining({ recordingId: "r1" }),
    );
    expect(camera.get()).toMatchObject({ framesPaused: true, uplink: "online" });

    device.stopRecording.mockImplementationOnce(async () => finishRecording());
    const stop = await command({ action: "stop_recording" });
    expect(uplink.reportCommand).toHaveBeenLastCalledWith(
      stop,
      expect.objectContaining({ recordingId: "r1" }),
    );
    await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    expect(device.captureFrame.mock.calls.length).toBe(captured + 1);
  });

  it.each([
    [{ ...CLIP, endedBy: "storage-full" }, "recording-storage-full"],
    [{ ...CLIP, hasAudio: false }, "recording-silent"],
    [{ error: "recording-failed" }, "recording-failed"],
  ] as const)("tells the computer how the recording ended: %o", async (result, problem) => {
    const { camera, sendVideo, command, goLive, finishRecording } = setup();
    await goLive();
    await command({ action: "start_recording" });
    finishRecording(result);
    expect(sendVideo.mock.lastCall![0]).toEqual({
      threadKey: "mac:t1",
      recordingId: "r1",
      clip: "error" in result ? null : result,
      problem,
    });
    expect(camera.get()).toMatchObject({ error: problem, clips: [] });
  });

  it("never records behind an error about the lens", async () => {
    const { device, uplink, command, goLive } = setup();
    await goLive();
    device.controls.mockRejectedValueOnce(new Error("unavailable"));
    const id = await command({ action: "start_recording" });
    expect(uplink.reportCommand).toHaveBeenLastCalledWith(id, { error: "camera-failed" });
    expect(device.startRecording).not.toHaveBeenCalled();
  });

  it("tells the computer there is no file when the phone could not start", async () => {
    const { device, uplink, sendVideo, command, goLive } = setup();
    device.startRecording.mockRejectedValueOnce({ code: "recording-storage-full" });
    await goLive();
    const id = await command({ action: "start_recording" });
    expect(uplink.reportCommand).toHaveBeenLastCalledWith(id, { error: "recording-storage-full" });
    expect(sendVideo.mock.lastCall![0]).toMatchObject({
      recordingId: "r1",
      clip: null,
      problem: "recording-failed",
    });
  });

  it("goes on sending after a restart, apart from the user's own clips", async () => {
    const { camera, leftoverClips, sendVideo } = setup();
    const mine = { ...CLIP, id: "clip-2", agentRecordingId: "r7" };
    leftoverClips.mockResolvedValue([CLIP, mine]);
    const sending = Promise.withResolvers<void>();
    sendVideo.mockReturnValueOnce(sending.promise);
    await camera.recoverClips();
    expect(sendVideo.mock.lastCall![0]).toMatchObject({ recordingId: "r7", clip: mine });
    expect(camera.get().clips).toEqual([{ ...CLIP, attachFailed: true }]);
    expect(camera.get().uploads).toEqual([
      { threadKey: "mac:t1", recordingId: "r7", delayed: false },
    ]);
    sendVideo.mock.lastCall![1]();
    expect(camera.get().uploads[0]!.delayed).toBe(true);
    sending.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(camera.get().uploads).toEqual([]);
  });
});

describe("sending the agent's video", () => {
  const FILE = Uint8Array.from({ length: 25 }, (_, index) => index);
  const VIDEO: AgentVideo = {
    threadKey: "mac:t1",
    recordingId: "r1",
    clip: { ...CLIP, sizeBytes: FILE.length },
    problem: null,
  };
  const setupSender = () => {
    let received = new Uint8Array();
    const removed: string[] = [];
    const waits: number[] = [];
    const accept = (offset: number, bytes: Uint8Array) => {
      if (offset === received.length) received = Uint8Array.from([...received, ...bytes]);
      return {
        status: 200,
        receivedBytes: received.length,
        complete: received.length === FILE.length,
      };
    };
    const put = vi.fn<Parameters<typeof createAgentVideoSender>[0]["put"]>(
      async (_, offset, bytes) => accept(offset, bytes),
    );
    const sender = createAgentVideoSender({
      chunkBytes: 10,
      read: async (_, offset, length) => FILE.slice(offset, offset + length),
      put,
      remove: async (id) => void removed.push(id),
      sleep: async (ms) => void waits.push(ms),
    });
    return { ...sender, put, accept, removed, waits, received: () => [...received] };
  };

  it("resumes where the computer left off and deletes the original last", async () => {
    const { send, put, accept, removed, waits, received } = setupSender();
    // App 重启前已经传到 7，不在整块的边界上。
    accept(0, FILE.slice(0, 7));
    const delayed = vi.fn();
    put
      .mockImplementationOnce(async (_, offset, bytes) => accept(offset, bytes))
      // 这一块其实到了，答复丢在路上。
      .mockImplementationOnce(async (_, offset, bytes) => {
        accept(offset, bytes);
        return null;
      })
      .mockResolvedValueOnce({ status: 500, receivedBytes: 0, complete: false });
    put.mockImplementation(async (_, offset, bytes) => {
      expect(removed).toEqual([]);
      return accept(offset, bytes);
    });
    await send(VIDEO, delayed);
    expect(put.mock.calls.map(([, offset]) => offset)).toEqual([0, 7, 7, 7, 17]);
    expect(received()).toEqual([...FILE]);
    expect(removed).toEqual(["clip-1"]);
    expect(waits.length).toBe(2);
    expect(delayed).toHaveBeenCalled();
  });

  it("keeps trying however long the computer is away, whatever it answers meanwhile", async () => {
    const { send, put, removed, waits } = setupSender();
    let attempts = 0;
    put.mockImplementation(async () => {
      expect(removed).toEqual([]);
      if (++attempts < 40) {
        return attempts % 2 ? null : { status: 410, receivedBytes: 0, complete: false };
      }
      return { status: 200, receivedBytes: 25, complete: true };
    });
    await send(VIDEO, () => {});
    expect(attempts).toBe(40);
    expect(Math.max(...waits)).toBeLessThanOrEqual(10_000);
    expect(removed).toEqual(["clip-1"]);
  });

  it("gives up on a request the computer can never accept, but keeps the file", async () => {
    const { send, put, removed } = setupSender();
    put.mockResolvedValueOnce({ status: 400, receivedBytes: 0, complete: false });
    await send(VIDEO, () => {});
    expect(put).toHaveBeenCalledTimes(1);
    expect(removed).toEqual([]);
  });

  it("reports a recording without a file", async () => {
    const { send, put, removed } = setupSender();
    put.mockResolvedValueOnce({ status: 200, receivedBytes: 0, complete: true });
    await send({ ...VIDEO, clip: null, problem: "recording-failed" }, () => {});
    expect(put).toHaveBeenCalledTimes(1);
    expect(removed).toEqual([]);
  });
});

describe("live camera clips", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const DAY_MS = 24 * 60 * 60 * 1_000;
  const setupClips = (
    options: {
      readonly exists?: boolean | null;
      readonly now?: number;
      readonly clip?: LiveCameraClip;
    } = {},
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
        list: async () => [options.clip ?? CLIP],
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

  it("leaves the agent's videos to the sender", async () => {
    const { leftover, calls } = setupClips({
      exists: false,
      now: CLIP.startedAt + 8 * DAY_MS,
      clip: { ...CLIP, agentRecordingId: "r1" },
    });
    expect(await leftover()).toMatchObject([{ agentRecordingId: "r1" }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([]);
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
