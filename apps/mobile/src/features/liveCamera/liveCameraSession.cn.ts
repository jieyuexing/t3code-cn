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
  /** 手机存储快满，录不成或提前结束；已录部分保留。 */
  | "recording-storage-full"
  /** 到了附件大小上限，录制提前结束。 */
  | "recording-size-limit"
  /** 麦克风中途被系统静音或抢走，片段有一部分没声音。 */
  | "recording-silent"
  /** 连着的电脑不收视频附件，录了也送不出去。 */
  | "recording-unavailable"
  /** 电脑还没收到画面，不能开录。 */
  | "offline"
  /** 这个连接没有写文件的权限。 */
  | "forbidden"
  /** 同一会话被另一次实况接管。 */
  | "superseded"
  | "background";

export interface LiveCameraClip {
  /** 录像文件的名字，重启后也不变；放进输入框的附件沿用它，不会重复放。 */
  readonly id: string;
  readonly threadKey: string;
  /** 开始录制的时间，毫秒时间戳。 */
  readonly startedAt: number;
  readonly uri: string;
  readonly durationMs: number;
  readonly sizeBytes: number;
  /** 录制期间麦克风一直有声音输入；重启后找回的片段只看得出有没有音轨。 */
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
  | (LiveCameraClip & {
      /** 不是用户停的，也没到时长。 */
      readonly endedBy?: "storage-full" | "size-limit";
    })
  | { readonly error: "recording-failed" };

export interface LiveCameraDevice {
  start(facing: CameraFacing): Promise<void>;
  stop(): Promise<void>;
  captureFrame(): Promise<LiveCameraFrame>;
  /** 录像存进 App 的持久目录并记下 `threadKey`，App 重启后仍找得到。 */
  startRecording(
    threadKey: string,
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
  /** 返回 HTTP 状态码，连不上返回 null。带 `recordingId` 的帧才会存进电脑上的那一段。 */
  putFrame(
    frame: LiveCameraFrame,
    options: { readonly recordingId: string | null; readonly signal: AbortSignal },
  ): Promise<number | null>;
  /** 让电脑新开一段；只有成功时才有 `started`。 */
  startRecording(): Promise<{
    readonly status: number | null;
    readonly started?: { readonly recordingId: string; readonly maxSeconds: number };
  }>;
  stopRecording(recordingId: string): Promise<void>;
  stop(): Promise<void>;
}

export interface LiveCameraDependencies {
  readonly device: LiveCameraDevice | null;
  requestCameraPermission(): Promise<boolean>;
  requestMicrophonePermission(): Promise<boolean>;
  acquireCamera(): (() => void) | null;
  acquireMicrophone(): (() => void) | null;
  keepAwake(): () => void;
  /** 把片段放进所属会话的输入框并存好；没做成返回 false，录像原件保持不动。 */
  attachClip(clip: LiveCameraClip): Promise<boolean>;
  /** 上次运行留下、还没放进输入框的片段。 */
  leftoverClips(): Promise<ReadonlyArray<LiveCameraClip>>;
  now(): number;
}

export interface LiveCameraTarget {
  readonly threadKey: string;
  readonly uplink: LiveCameraUplink;
}

export const FRAME_INTERVAL_MS = 1_000;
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
  "recording-storage-full",
]);

function deviceError(code: unknown, fallback: LiveCameraError): LiveCameraError {
  return typeof code === "string" && DEVICE_ERRORS.has(code) ? (code as LiveCameraError) : fallback;
}

/** 重试也不会好的答复；其余失败留着镜头继续试。 */
function finalError(status: number | null): LiveCameraError | null {
  if (status === 409) return "superseded";
  return status === 401 || status === 403 ? "forbidden" : null;
}

/** 片段照样可用，但和用户以为录到的不一样。 */
function endingNote(
  clip: Exclude<NativeRecordingResult, { readonly error: string }>,
): LiveCameraError | null {
  if (clip.endedBy) return `recording-${clip.endedBy}`;
  return clip.hasAudio ? null : "recording-silent";
}

const codeOf = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error ? error.code : null;

/** 从能取帧到关闭、翻转或停帧为止。结束后，它名下在途的取帧和上传都作废。 */
interface Lens {
  readonly closed: AbortController;
  sending: boolean;
}

const openLens = (): Lens => ({ closed: new AbortController(), sending: false });

/** 一次实况。异步操作只认自己手里的这个对象，`ended` 之后什么都不再做。 */
interface Session {
  readonly target: LiveCameraTarget;
  ended: boolean;
  /** 已经让手机打开镜头；之前的镜头事件说的是上一次实况。 */
  opened: boolean;
  lens: Lens;
  release: () => void;
  /** 开始送帧后才有。 */
  timer: ReturnType<typeof setInterval> | null;
  /** 最近一帧送到电脑的时间；uplink 为 online 时才有意义。 */
  lastDeliveredAt: number;
}

interface ActiveRecording {
  readonly session: Session;
  readonly releaseMicrophone: () => void;
  readonly finished: PromiseWithResolvers<LiveCameraClip | null>;
  /** 电脑上的那一段。 */
  recordingId: string | null;
  /** 本机已经动手录，要等它收尾。 */
  onDevice: boolean;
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
  /** 最近一次实况，`state` 说的就是它；可能已经结束。 */
  let session: Session | null = null;
  let recording: ActiveRecording | null = null;
  /** 开关镜头依次执行：先开后关的一定以关结束。 */
  let deviceQueue: Promise<unknown> = Promise.resolve();
  let released: Promise<void> = Promise.resolve();

  const update = (changes: Partial<LiveCameraState>) => {
    state = { ...state, ...changes };
    for (const listener of listeners) listener();
  };

  const queued = (operation: () => Promise<void>): Promise<void> => {
    const result = deviceQueue.then(operation);
    deviceQueue = result.catch(() => {});
    return result;
  };

  const end = (current: Session, error: LiveCameraError | null): Promise<void> => {
    if (current.ended) return released;
    current.ended = true;
    current.lens.closed.abort();
    if (recording && !recording.onDevice) {
      recording.releaseMicrophone();
      recording = null;
    }
    update({ ...OFF, recording: recording ? "stopping" : "idle", error });
    const streaming = current.timer !== null;
    if (current.timer !== null) clearInterval(current.timer);
    // 先放开硬件再通知电脑，断网时也不会拖着相机。
    released = queued(async () => {
      if (current.opened) await device?.stop();
    })
      .catch(() => {})
      .then(() => {
        current.release();
        if (streaming) void current.target.uplink.stop().catch(() => {});
      });
    return released;
  };

  const claimedRecording = () =>
    state.recording === "recording" ? (recording?.recordingId ?? null) : null;

  const sendFrame = async (current: Session) => {
    const { lens } = current;
    const { signal } = lens.closed;
    // 上一张还没送完就丢掉这一次，不排队。
    if (!device || signal.aborted || lens.sending) return;
    lens.sending = true;
    try {
      const claimed = claimedRecording();
      const frame = await device.captureFrame();
      if (signal.aborted) return;
      // 取帧前后都在录同一段才认领：开录前的画面不进这一段，停止请求丢了电脑也不会多存。
      const recordingId = claimedRecording() === claimed ? claimed : null;
      const status = await current.target.uplink
        .putFrame(frame, { recordingId, signal })
        .catch(() => null);
      if (signal.aborted) return;
      const fatal = finalError(status);
      if (fatal) return void end(current, fatal);
      if (status !== null && status >= 200 && status < 300) {
        current.lastDeliveredAt = dependencies.now();
        update({ uplink: "online", lastFrameAt: frame.capturedAt });
      } else if (state.uplink !== "failing") {
        update({ uplink: "failing" });
      }
    } catch (error) {
      if (!signal.aborted) void end(current, deviceError(codeOf(error), "camera-failed"));
    } finally {
      lens.sending = false;
    }
  };

  // 断流只改状态：录像文件是主要成果，手机照常录下去，网络恢复后画面自己续上。
  const tick = (current: Session) => {
    if (
      state.uplink === "online" &&
      !state.framesPaused &&
      dependencies.now() - current.lastDeliveredAt >= STALE_FRAME_MS
    ) {
      update({ uplink: "failing" });
    }
    void sendFrame(current);
  };

  const start = async (target: LiveCameraTarget, facing: CameraFacing = "back") => {
    const { threadKey } = target;
    if (!device) return update({ threadKey, error: "unsupported" });
    if (session && !session.ended) {
      if (session.target.threadKey === threadKey) return;
      void end(session, null);
    }
    // 先登记再等待，离开会话时才停得掉还没打开的这一次。
    const current: Session = {
      target,
      ended: false,
      opened: false,
      lens: openLens(),
      release: () => {},
      timer: null,
      lastDeliveredAt: 0,
    };
    session = current;
    update({ ...OFF, phase: "starting", threadKey, facing, error: null });
    try {
      // 等上一次把相机放开、把录像写完，免得状态串到新实况上。
      await released;
      await recording?.finished.promise;
      if (current.ended) return;
      const releaseCamera = dependencies.acquireCamera();
      if (!releaseCamera) return await end(current, "camera-busy");
      const releaseAwake = dependencies.keepAwake();
      current.release = () => {
        releaseAwake();
        releaseCamera();
      };
      const granted = await dependencies.requestCameraPermission();
      if (!granted) return await end(current, "camera-permission");
      await queued(async () => {
        if (current.ended) return;
        current.opened = true;
        await device.start(facing);
      });
    } catch (error) {
      return await end(current, deviceError(codeOf(error), "camera-failed"));
    }
    if (current.ended) return;
    update({ phase: "live" });
    current.timer = setInterval(() => tick(current), FRAME_INTERVAL_MS);
    void sendFrame(current);
  };

  /** 镜头开着、没在翻转也没在录。 */
  const ready = (): Session | null =>
    session &&
    !session.lens.closed.signal.aborted &&
    state.phase === "live" &&
    state.recording === "idle"
      ? session
      : null;

  const switchCamera = async () => {
    const current = ready();
    if (!device || !current) return;
    const facing = state.facing === "back" ? "front" : "back";
    current.lens.closed.abort();
    try {
      await queued(() => device.start(facing));
      if (current.ended) return;
      update({ facing, error: null });
    } catch (error) {
      if (current.ended) return;
      // 没有另一个镜头时原来的还开着。
      if (codeOf(error) !== "no-camera") {
        return await end(current, deviceError(codeOf(error), "camera-failed"));
      }
      update({ error: "no-camera" });
    }
    current.lens = openLens();
  };

  const startRecording = async (limits: RecordingLimits) => {
    const current = ready();
    if (!device || !current) return;
    if (limits.maxBytes <= 0) return update({ error: "recording-unavailable" });
    const releaseMicrophone = dependencies.acquireMicrophone();
    if (!releaseMicrophone) return update({ error: "microphone-busy" });
    const attempt: ActiveRecording = {
      session: current,
      releaseMicrophone,
      finished: Promise.withResolvers(),
      recordingId: null,
      onDevice: false,
    };
    recording = attempt;
    update({ recording: "starting", error: null });
    const abandon = (error: LiveCameraError) => {
      if (recording !== attempt) return;
      recording = null;
      releaseMicrophone();
      attempt.finished.resolve(null);
      if (session === current) {
        update({ recording: "idle", ...(current.ended ? {} : { error }) });
      }
      if (attempt.recordingId !== null && !current.ended) stopOnComputer(attempt);
    };
    try {
      const granted = await dependencies.requestMicrophonePermission();
      if (current.ended) return;
      if (!granted) return abandon("microphone-permission");
      if (state.uplink !== "online") return abandon("offline");
      const { status, started } = await current.target.uplink.startRecording();
      if (current.ended) return;
      if (!started) {
        const fatal = finalError(status);
        return fatal ? await end(current, fatal) : abandon("offline");
      }
      attempt.recordingId = started.recordingId;
      attempt.onDevice = true;
      const recordingMaxSeconds = Math.min(started.maxSeconds, limits.maxSeconds);
      const { framesPaused } = await device.startRecording(
        current.target.threadKey,
        limits.maxBytes,
        recordingMaxSeconds * 1_000,
        limits.height,
      );
      // 刚开始就被停止时，结束事件会先到。
      if (current.ended || recording !== attempt) return;
      if (framesPaused) current.lens.closed.abort();
      update({
        recording: "recording",
        recordingStartedAt: dependencies.now(),
        recordingMaxSeconds,
        framesPaused,
      });
    } catch (error) {
      abandon(deviceError(codeOf(error), "recording-failed"));
    }
  };

  const stopOnComputer = ({ session: { target }, recordingId }: ActiveRecording) => {
    if (recordingId !== null) void target.uplink.stopRecording(recordingId).catch(() => {});
  };

  /** 停止并等文件写完；没有在录时返回 null。 */
  const stopRecording = async (): Promise<LiveCameraClip | null> => {
    const current = recording;
    if (!device || !current?.onDevice) return null;
    if (state.recording === "recording") update({ recording: "stopping" });
    await device.stopRecording();
    return current.finished.promise;
  };

  const attach = async (clip: LiveCameraClip) => {
    const attached = await dependencies.attachClip(clip).catch(() => false);
    update({
      clips: attached
        ? state.clips.filter((other) => other.id !== clip.id)
        : state.clips.map((other) =>
            other.id === clip.id ? { ...other, attachFailed: true } : other,
          ),
    });
  };

  device?.onInterrupted((reason) => {
    if (session?.opened) void end(session, deviceError(reason, "camera-failed"));
  });
  device?.onRecordingFinished((result) => {
    const finished = recording;
    if (!finished?.onDevice) return;
    recording = null;
    finished.releaseMicrophone();
    const clip = "error" in result ? null : result;
    const error = clip === null ? "recording-failed" : endingNote(clip);
    if (state.framesPaused && !finished.session.ended) finished.session.lens = openLens();
    update({
      ...(session === finished.session
        ? {
            recording: "idle" as const,
            recordingStartedAt: null,
            framesPaused: false,
            ...(state.framesPaused ? { uplink: "connecting" as const } : {}),
            ...(error ? { error } : {}),
          }
        : {}),
      ...(clip ? { clips: [...state.clips, { ...clip, attachFailed: false }] } : {}),
    });
    if (clip) void attach(clip);
    finished.finished.resolve(clip);
    // 整个实况结束时电脑会自己收尾，只在镜头还开着时单独停。
    if (!finished.session.ended) stopOnComputer(finished);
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
      if (session?.target.threadKey === threadKey) await end(session, reason);
    },
    dismissError: () => update({ error: null }),
    switchCamera,
    startRecording,
    stopRecording,
    /** 把上次运行没放进输入框的片段找回来，等用户重试。启动后调用一次。 */
    recoverClips: async () => {
      const leftover = await dependencies.leftoverClips();
      const recovered = leftover.filter((clip) => !state.clips.some(({ id }) => id === clip.id));
      if (recovered.length === 0) return;
      update({
        clips: [...recovered.map((clip) => ({ ...clip, attachFailed: true })), ...state.clips],
      });
    },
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
