// fork：会话实况镜头的状态机。手机当 Agent 的眼睛：每秒送一帧给电脑，可同时录一段带声音的 mp4。
// 同一时刻全 App 只有一个实况；录好的片段放进所属会话的输入框，放不进去就留在状态里等重试。
export type CameraFacing = "back" | "front";

export type LiveCameraError =
  | "unsupported"
  | "camera-permission"
  | "microphone-permission"
  | "camera-busy"
  | "microphone-busy"
  | "camera-failed"
  | "no-camera"
  | "recording-failed"
  /** 连着的电脑不收视频附件，录了也送不出去。 */
  | "recording-unavailable"
  /** 录制中断流，电脑那边已收尾；本地已录部分保留。 */
  | "recording-interrupted"
  /** 电脑还没收到画面，不能开录。 */
  | "offline"
  /** 这个连接没有写文件的权限。 */
  | "forbidden"
  /** 同一会话被另一次实况接管。 */
  | "superseded"
  | "background";

export interface LiveCameraClip {
  readonly threadKey: string;
  /** 开始录制的时间，毫秒时间戳。 */
  readonly startedAt: number;
  readonly uri: string;
  readonly durationMs: number;
  readonly sizeBytes: number;
  /** 录制期间麦克风一直有声音输入；系统静音或被别的 App 抢走时为 false。 */
  readonly hasAudio: boolean;
}

/** 一段录像的上限，由当前连接决定。 */
export interface RecordingLimits {
  readonly maxBytes: number;
  readonly maxSeconds: number;
  readonly height: 1080 | 720;
}

export interface UnattachedClip extends LiveCameraClip {
  /** 为 false 时正在放进输入框。 */
  readonly attachFailed: boolean;
}

export interface LiveCameraState {
  readonly phase: "idle" | "starting" | "live";
  /** 停止后仍指向刚才那个会话，`error` 说的就是它。 */
  readonly threadKey: string | null;
  readonly facing: CameraFacing;
  readonly recording: "idle" | "starting" | "recording" | "stopping";
  readonly recordingStartedAt: number | null;
  /** 这一段最长能录多少秒。 */
  readonly recordingMaxSeconds: number;
  /** 帧送到电脑的情况；断网时为 failing，恢复后自动变回 online。 */
  readonly uplink: "connecting" | "online" | "failing";
  readonly lastFrameAt: number | null;
  /** 这台手机开不了三路，录制期间不送帧。 */
  readonly framesPaused: boolean;
  readonly error: LiveCameraError | null;
  readonly clips: ReadonlyArray<UnattachedClip>;
}

export interface LiveCameraFrame {
  readonly jpeg: Uint8Array<ArrayBuffer>;
  readonly capturedAt: number;
}

export type NativeRecordingResult =
  | Omit<LiveCameraClip, "threadKey" | "startedAt">
  | { readonly error: "recording-failed" };

export interface LiveCameraDevice {
  start(facing: CameraFacing): Promise<void>;
  stop(): Promise<void>;
  captureFrame(): Promise<LiveCameraFrame>;
  startRecording(
    maxBytes: number,
    maxMillis: number,
    height: RecordingLimits["height"],
  ): Promise<{ readonly framesPaused: boolean }>;
  stopRecording(): Promise<void>;
  /** 镜头被系统收走：进后台、锁屏、被别的 App 占用或硬件出错。 */
  onInterrupted(listener: (reason: string) => void): void;
  onRecordingFinished(listener: (result: NativeRecordingResult) => void): void;
}

export interface LiveCameraUplink {
  /** 返回 HTTP 状态码，连不上返回 null。 */
  putFrame(frame: LiveCameraFrame): Promise<number | null>;
  /** 让电脑同时留存收到的帧；只有成功时才有 `maxSeconds`。 */
  startRecording(): Promise<{ readonly status: number | null; readonly maxSeconds?: number }>;
  stopRecording(): Promise<void>;
  stop(): Promise<void>;
}

export interface LiveCameraDependencies {
  readonly device: LiveCameraDevice | null;
  requestCameraPermission(): Promise<boolean>;
  requestMicrophonePermission(): Promise<boolean>;
  acquireCamera(): (() => void) | null;
  acquireMicrophone(): (() => void) | null;
  keepAwake(): () => void;
  /** 把片段放进所属会话的输入框；放不下返回 false，片段文件保持不动。 */
  attachClip(clip: LiveCameraClip): Promise<boolean>;
  now(): number;
}

export interface LiveCameraTarget {
  readonly threadKey: string;
  readonly uplink: LiveCameraUplink;
}

export const FRAME_INTERVAL_MS = 1_000;
/** 电脑 10 秒收不到帧就结束录制且不会自动续；手机按确认时间算，提前 1 秒收住。 */
export const RECORDING_GAP_MS = 9_000;
/** 一帧卡在路上时请求迟迟不失败；这么久没有新画面送到，就不再说 Agent 看得到。 */
export const STALE_FRAME_MS = 3_000;

const OFF = {
  phase: "idle",
  recording: "idle",
  recordingStartedAt: null,
  recordingMaxSeconds: 0,
  uplink: "connecting",
  lastFrameAt: null,
  framesPaused: false,
} as const;

const DEVICE_ERRORS: ReadonlySet<string> = new Set<LiveCameraError>([
  "camera-busy",
  "microphone-permission",
  "no-camera",
  "background",
]);

function deviceError(code: unknown, fallback: LiveCameraError): LiveCameraError {
  return typeof code === "string" && DEVICE_ERRORS.has(code) ? (code as LiveCameraError) : fallback;
}

/** 重试也不会好的答复；其余失败留着镜头继续试。 */
function finalError(status: number | null): LiveCameraError | null {
  if (status === 409) return "superseded";
  return status === 401 || status === 403 ? "forbidden" : null;
}

const codeOf = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error ? error.code : null;

interface Session {
  readonly target: LiveCameraTarget;
  readonly release: () => void;
  timer: ReturnType<typeof setInterval> | null;
  sending: boolean;
  switching: boolean;
  lastDeliveredAt: number | null;
}

interface ActiveRecording {
  readonly session: Session;
  readonly releaseMicrophone: () => void;
  readonly finished: PromiseWithResolvers<LiveCameraClip | null>;
}

export function createLiveCamera(dependencies: LiveCameraDependencies) {
  const { device } = dependencies;
  const listeners = new Set<() => void>();
  let state: LiveCameraState = {
    ...OFF,
    threadKey: null,
    facing: "back",
    error: null,
    clips: [],
  };
  let session: Session | null = null;
  let recording: ActiveRecording | null = null;
  let closing: Promise<void> = Promise.resolve();

  const update = (changes: Partial<LiveCameraState>) => {
    state = { ...state, ...changes };
    for (const listener of listeners) listener();
  };

  const end = (error: LiveCameraError | null): Promise<void> => {
    const ending = session;
    if (!ending) return closing;
    session = null;
    if (ending.timer !== null) clearInterval(ending.timer);
    update({ ...OFF, recording: recording ? "stopping" : "idle", error });
    // 先放开硬件再通知电脑，断网时也不会拖着相机。
    closing = (device?.stop() ?? Promise.resolve())
      .catch(() => {})
      .then(() => {
        ending.release();
        void ending.target.uplink.stop().catch(() => {});
      });
    return closing;
  };

  const sendFrame = async (current: Session) => {
    // 上一张还没送完就丢掉这一次，不排队。
    if (!device || current.sending || current.switching || state.framesPaused) return;
    current.sending = true;
    try {
      const frame = await device.captureFrame();
      const status = await current.target.uplink.putFrame(frame).catch(() => null);
      if (session !== current) return;
      const fatal = finalError(status);
      if (fatal) return void end(fatal);
      if (status !== null && status >= 200 && status < 300) {
        current.lastDeliveredAt = dependencies.now();
        update({ uplink: "online", lastFrameAt: frame.capturedAt });
      } else if (state.uplink !== "failing") {
        update({ uplink: "failing" });
      }
    } catch (error) {
      if (session === current && !current.switching && !state.framesPaused) {
        void end(deviceError(codeOf(error), "camera-failed"));
      }
    } finally {
      current.sending = false;
    }
  };

  const isDelivering = (current: Session, within = RECORDING_GAP_MS) =>
    current.lastDeliveredAt !== null && dependencies.now() - current.lastDeliveredAt < within;

  const tick = (current: Session) => {
    if (
      state.uplink === "online" &&
      !state.framesPaused &&
      !isDelivering(current, STALE_FRAME_MS)
    ) {
      update({ uplink: "failing" });
    }
    if (state.recording === "recording" && !state.framesPaused && !isDelivering(current)) {
      update({ error: "recording-interrupted" });
      void stopRecording();
    }
    void sendFrame(current);
  };

  const start = async (target: LiveCameraTarget, facing: CameraFacing = "back") => {
    const { threadKey } = target;
    if (!device) return update({ threadKey, error: "unsupported" });
    if (session?.target.threadKey === threadKey) return;
    // 别的会话还开着就先关掉它；刚停下又立刻打开时，等上一次把相机放开。
    await end(null);
    if (session) return;
    const releaseCamera = dependencies.acquireCamera();
    if (!releaseCamera) return update({ threadKey, error: "camera-busy" });
    const current: Session = {
      target,
      release: () => {
        releaseAwake();
        releaseCamera();
      },
      timer: null,
      sending: false,
      switching: false,
      lastDeliveredAt: null,
    };
    const releaseAwake = dependencies.keepAwake();
    session = current;
    update({ ...OFF, phase: "starting", threadKey, facing, error: null });
    try {
      // 上一段还在收尾时等它写完，免得状态串到新实况上。
      await recording?.finished.promise;
      const granted = await dependencies.requestCameraPermission();
      if (session !== current) return;
      if (!granted) return await end("camera-permission");
      await device.start(facing);
    } catch (error) {
      if (session === current) await end(deviceError(codeOf(error), "camera-failed"));
      return;
    }
    if (session !== current) {
      // 打开途中已被停止，而停止先于打开完成；没有新实况接手时补关一次。
      if (!session) await device.stop().catch(() => {});
      return;
    }
    update({ phase: "live" });
    current.timer = setInterval(() => tick(current), FRAME_INTERVAL_MS);
    void sendFrame(current);
  };

  const switchCamera = async () => {
    const current = session;
    if (!device || !current || state.phase !== "live" || state.recording !== "idle") return;
    if (current.switching) return;
    const facing = state.facing === "back" ? "front" : "back";
    current.switching = true;
    try {
      await device.start(facing);
      if (session === current) update({ facing, error: null });
      else if (!session) await device.stop().catch(() => {});
    } catch (error) {
      if (session !== current) return;
      // 没有另一个镜头时原来的还开着。
      if (codeOf(error) === "no-camera") update({ error: "no-camera" });
      else await end(deviceError(codeOf(error), "camera-failed"));
    } finally {
      current.switching = false;
    }
  };

  const startRecording = async (limits: RecordingLimits) => {
    const current = session;
    if (!device || !current || state.phase !== "live" || state.recording !== "idle") return;
    if (current.switching) return;
    if (limits.maxBytes <= 0) return update({ error: "recording-unavailable" });
    const releaseMicrophone = dependencies.acquireMicrophone();
    if (!releaseMicrophone) return update({ error: "microphone-busy" });
    update({ recording: "starting", error: null });
    let askedComputer = false;
    const abandon = async (error: LiveCameraError) => {
      recording = null;
      releaseMicrophone();
      if (session !== current) {
        if (state.recording !== "idle") update({ recording: "idle" });
        return;
      }
      update({ recording: "idle", framesPaused: false, error });
      if (askedComputer) await current.target.uplink.stopRecording().catch(() => {});
    };
    try {
      const granted = await dependencies.requestMicrophonePermission();
      if (!granted || session !== current) return await abandon("microphone-permission");
      if (state.uplink !== "online" || !isDelivering(current)) return await abandon("offline");
      askedComputer = true;
      const { status, maxSeconds } = await current.target.uplink.startRecording();
      if (session !== current) return await abandon("recording-failed");
      if (maxSeconds === undefined) {
        const fatal = finalError(status);
        await abandon(fatal ?? "offline");
        if (fatal) await end(fatal);
        return;
      }
      recording = { session: current, releaseMicrophone, finished: Promise.withResolvers() };
      const recordingMaxSeconds = Math.min(maxSeconds, limits.maxSeconds);
      const { framesPaused } = await device.startRecording(
        limits.maxBytes,
        recordingMaxSeconds * 1_000,
        limits.height,
      );
      // 刚开始就被停止时，结束事件会先到并清掉 recording。
      if (session !== current || recording === null) return;
      update({
        recording: "recording",
        recordingStartedAt: dependencies.now(),
        recordingMaxSeconds,
        framesPaused,
      });
    } catch (error) {
      recording?.finished.resolve(null);
      await abandon(deviceError(codeOf(error), "recording-failed"));
    }
  };

  /** 停止并等文件写完；没有在录时返回 null。 */
  const stopRecording = async (): Promise<LiveCameraClip | null> => {
    const current = recording;
    if (!device || !current) return null;
    if (state.recording === "recording") update({ recording: "stopping" });
    await device.stopRecording();
    return current.finished.promise;
  };

  const attach = async (clip: LiveCameraClip) => {
    const attached = await dependencies.attachClip(clip).catch(() => false);
    update({
      clips: attached
        ? state.clips.filter((other) => other.uri !== clip.uri)
        : state.clips.map((other) =>
            other.uri === clip.uri ? { ...other, attachFailed: true } : other,
          ),
    });
  };

  device?.onInterrupted((reason) => void end(deviceError(reason, "camera-failed")));
  device?.onRecordingFinished((result) => {
    const finished = recording;
    if (!finished) return;
    recording = null;
    finished.releaseMicrophone();
    const clip =
      "error" in result
        ? null
        : {
            ...result,
            threadKey: finished.session.target.threadKey,
            startedAt: dependencies.now() - result.durationMs,
          };
    update({
      recording: "idle",
      recordingStartedAt: null,
      framesPaused: false,
      ...(state.framesPaused ? { uplink: "connecting" as const } : {}),
      ...(clip
        ? { clips: [...state.clips, { ...clip, attachFailed: false }] }
        : { error: "recording-failed" as const }),
    });
    if (clip) void attach(clip);
    finished.finished.resolve(clip);
    // 整个实况结束时电脑会自己收尾，只在镜头还开着时单独停。
    if (session === finished.session) {
      void finished.session.target.uplink.stopRecording().catch(() => {});
    }
  });

  return {
    get: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start,
    /** 只停这个会话的实况，别的会话不受影响。不是用户点的关闭要给出原因。 */
    stop: async (threadKey: string, reason: LiveCameraError | null = null) => {
      if (session?.target.threadKey === threadKey) await end(reason);
    },
    dismissError: () => update({ error: null }),
    switchCamera,
    startRecording,
    stopRecording,
    /** 再把这个会话没放进去的片段放一次。 */
    retryClips: async (threadKey: string) => {
      const failed = state.clips.filter(
        (clip) => clip.threadKey === threadKey && clip.attachFailed,
      );
      update({
        clips: state.clips.map((clip) =>
          failed.includes(clip) ? { ...clip, attachFailed: false } : clip,
        ),
      });
      for (const clip of failed) await attach(clip);
    },
  };
}
