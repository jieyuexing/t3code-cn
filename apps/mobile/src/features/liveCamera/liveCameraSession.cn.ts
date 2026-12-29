// fork：会话实时摄像头的状态机。手机每秒送一帧给电脑，电脑的答复里带着 Agent 的指令。
// 同一时刻全 App 只有一个实况。用户自己录的放进所属会话的输入框，Agent 录的直接传到电脑。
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
  /** 有值时不进输入框，直接传到电脑上的这一段。 */
  readonly agentRecordingId?: string;
}

export interface AgentVideo {
  readonly threadKey: string;
  /** 电脑上的那一段。 */
  readonly recordingId: string;
  /** 没录成时为 null，只告诉电脑不用等。 */
  readonly clip: LiveCameraClip | null;
  readonly problem: LiveCameraError | null;
}

/** Agent 让手机做的一件事，跟着送帧的答复来。 */
export type LiveCameraCommand = { readonly id: string } & (
  | { readonly action: "start_recording"; readonly maxSeconds?: number }
  | { readonly action: "stop_recording" }
  | { readonly action: "flip" }
  | { readonly action: "zoom"; readonly zoom: number }
  | { readonly action: "torch"; readonly on: boolean }
);

/** 镜头此刻的实际状态；没有补光灯时 `torch` 为 null。 */
export interface LensControls {
  readonly zoom: number;
  readonly minZoom: number;
  readonly maxZoom: number;
  readonly torch: boolean | null;
}

export type CommandReport =
  | (LensControls & {
      readonly facing: CameraFacing;
      readonly recordingId?: string;
      readonly maxSeconds?: number;
    })
  | { readonly error: string };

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
  readonly agentRecording: boolean;
  /** 这台手机开不了三路，录制期间不送帧。 */
  readonly framesPaused: boolean;
  readonly error: LiveCameraError | null;
  readonly clips: ReadonlyArray<UnattachedClip>;
  /** Agent 录的、还没全部传到电脑的；`delayed` 表示传得不顺，正在重试。 */
  readonly uploads: ReadonlyArray<{
    readonly threadKey: string;
    readonly recordingId: string;
    readonly delayed: boolean;
  }>;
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
    agentRecordingId: string | null,
  ): Promise<{ readonly framesPaused: boolean }>;
  stopRecording(): Promise<void>;
  controls(): Promise<LensControls>;
  /** 超出镜头能力时取最接近的倍数。 */
  setZoom(zoom: number): Promise<void>;
  setTorch(on: boolean): Promise<void>;
  /** 镜头被系统收走：进后台、锁屏、被别的 App 占用或硬件出错。 */
  onInterrupted(listener: (reason: string) => void): void;
  onRecordingFinished(listener: (result: NativeRecordingResult) => void): void;
}

export interface LiveCameraUplink {
  /**
   * 连不上返回 null。带 `recordingId` 的帧才会存进电脑上的那一段；`frame` 为 null 是心跳，
   * 开不了三路的手机录制时靠它取指令。
   */
  putFrame(
    frame: LiveCameraFrame | null,
    options: { readonly recordingId: string | null; readonly signal: AbortSignal },
  ): Promise<{ readonly status: number; readonly command: LiveCameraCommand | null } | null>;
  /** 回报指令的结果，返回 HTTP 状态码；410 表示电脑已经不等它了。 */
  reportCommand(commandId: string, report: CommandReport): Promise<number | null>;
  /** 让电脑新开一段；`commandId` 是 Agent 的那条指令。只有成功时才有 `started`。 */
  startRecording(commandId: string | null): Promise<{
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
  /** 只查不弹窗。 */
  microphoneGranted(): Promise<boolean>;
  acquireCamera(): (() => void) | null;
  acquireMicrophone(): (() => void) | null;
  keepAwake(): () => void;
  /** 把片段放进所属会话的输入框并存好；没做成返回 false，录像原件保持不动。 */
  attachClip(clip: LiveCameraClip): Promise<boolean>;
  /** 把 Agent 录的视频传到电脑，传完或确定传不了才返回；没传上要等一会儿时调用 `onDelayed`。 */
  sendVideo(video: AgentVideo, onDelayed: () => void): Promise<void>;
  /** 上次运行留下、还没放进输入框或没传完的片段。 */
  leftoverClips(): Promise<ReadonlyArray<LiveCameraClip>>;
  now(): number;
}

export interface LiveCameraTarget {
  readonly threadKey: string;
  readonly uplink: LiveCameraUplink;
  /** 按此刻的连接方式算。 */
  limits(): RecordingLimits;
}

export const FRAME_INTERVAL_MS = 1_000;
/** 一帧卡在路上时请求迟迟不失败；这么久没有新画面送到，就不再说 Agent 看得到。 */
export const STALE_FRAME_MS = 3_000;
/** 从送出这一帧算起，指令晚于这么久才到就不做：电脑那边可能已经告诉 Agent 没做成。 */
const COMMAND_FRESH_MS = 3_000;

const OFF = {
  phase: "idle",
  recording: "idle",
  recordingStartedAt: null,
  recordingMaxSeconds: 0,
  agentRecording: false,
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

/** 从能送帧到关闭、翻转、停帧或恢复送帧为止。结束后，它名下在途的取帧和上传都作废。 */
interface Lens {
  readonly closed: AbortController;
  /** 录制时开不了送帧这一路，只发心跳。 */
  readonly framesPaused: boolean;
  sending: boolean;
}

const openLens = (framesPaused = false): Lens => ({
  closed: new AbortController(),
  framesPaused,
  sending: false,
});

/** 一次实况。异步操作只认自己手里的这个对象，`ended` 之后什么都不再做。 */
interface Session {
  readonly target: LiveCameraTarget;
  ended: boolean;
  /** 已经让手机打开镜头；之前的镜头事件说的是上一次实况。 */
  opened: boolean;
  /** 正在打开或换镜头。 */
  opening: Promise<void> | null;
  lens: Lens;
  release: () => void;
  /** 开始送帧后才有。 */
  timer: ReturnType<typeof setInterval> | null;
  /** 最近一帧送到电脑的时间；uplink 为 online 时才有意义。 */
  lastDeliveredAt: number;
  lastAgentRecordingId: string | null;
}

interface ActiveRecording {
  readonly session: Session;
  readonly releaseMicrophone: () => void;
  readonly finished: PromiseWithResolvers<LiveCameraClip | null>;
  /** Agent 发起的；用户点的为 false。 */
  readonly byAgent: boolean;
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
    uploads: [],
  };
  /** 最近一次实况，`state` 说的就是它；可能已经结束。 */
  let session: Session | null = null;
  let recording: ActiveRecording | null = null;
  /** 用户点过几次开始或停止录制。 */
  let userActions = 0;
  let released: Promise<void> = Promise.resolve();

  const update = (changes: Partial<LiveCameraState>) => {
    state = { ...state, ...changes };
    for (const listener of listeners) listener();
  };

  const openCamera = async (camera: LiveCameraDevice, current: Session, facing: CameraFacing) => {
    current.opened = true;
    const opening = camera.start(facing);
    current.opening = opening;
    await opening;
    current.opening = null;
  };

  /** 立刻关，不等正在做的变焦、补光或换镜头；赶上镜头正在打开，等它开完再关一次。 */
  const closeCamera = async ({ opened, opening }: Session) => {
    if (!opened) return;
    await device?.stop().catch(() => {});
    if (!opening) return;
    await opening.catch(() => {});
    await device?.stop().catch(() => {});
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
    released = closeCamera(current).then(() => {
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
      const frame = lens.framesPaused ? null : await device.captureFrame();
      if (signal.aborted) return;
      // 取帧前后都在录同一段才认领：开录前的画面不进这一段，停止请求丢了电脑也不会多存。
      const recordingId = claimedRecording() === claimed ? claimed : null;
      const sent = { at: dependencies.now(), userActions };
      const answer = await current.target.uplink
        .putFrame(frame, { recordingId, signal })
        .catch(() => null);
      if (signal.aborted) return;
      if (answer?.command) void obey(current, answer.command, sent);
      const status = answer?.status ?? null;
      const fatal = finalError(status);
      if (fatal) return void end(current, fatal);
      if (status !== null && status >= 200 && status < 300) {
        current.lastDeliveredAt = dependencies.now();
        update({ uplink: "online", ...(frame ? { lastFrameAt: frame.capturedAt } : {}) });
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
      opening: null,
      lens: openLens(),
      release: () => {},
      timer: null,
      lastDeliveredAt: 0,
      lastAgentRecordingId: null,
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
      // Agent 开录时手机边没有人点弹窗，现在一并问好；不给也能看画面。
      await dependencies.requestMicrophonePermission().catch(() => false);
      if (current.ended) return;
      await openCamera(device, current, facing);
    } catch (error) {
      return await end(current, deviceError(codeOf(error), "camera-failed"));
    }
    if (current.ended) return;
    update({ phase: "live" });
    current.timer = setInterval(() => tick(current), FRAME_INTERVAL_MS);
    void sendFrame(current);
  };

  /** 镜头开着、没在翻转。 */
  const ready = (): Session | null =>
    session && !session.lens.closed.signal.aborted && state.phase === "live" ? session : null;

  /** 换到另一个镜头；没换成时返回原因，手机没有那个镜头时原来的还开着。 */
  const flip = async (current: Session): Promise<LiveCameraError | null> => {
    if (!device) return "unsupported";
    const facing = state.facing === "back" ? "front" : "back";
    current.lens.closed.abort();
    let refused: LiveCameraError | null = null;
    try {
      await openCamera(device, current, facing);
      if (!current.ended) update({ facing, error: null });
    } catch (error) {
      refused = deviceError(codeOf(error), "camera-failed");
      if (!current.ended && refused !== "no-camera") await end(current, refused);
    }
    if (!current.ended) current.lens = openLens();
    return refused;
  };

  const switchCamera = async () => {
    const current = ready();
    if (!current || recording) return;
    const error = await flip(current);
    if (error && !current.ended) update({ error });
  };

  /** 开始录一段。没录成时返回原因；镜头因此关掉的，原因已写进状态。 */
  const record = async (
    current: Session,
    limits: RecordingLimits,
    commandId: string | null,
  ): Promise<
    | { readonly recordingId: string; readonly maxSeconds: number }
    | { readonly error: LiveCameraError | "late" }
  > => {
    const byAgent = commandId !== null;
    if (!device) return { error: "unsupported" };
    if (limits.maxBytes <= 0) return { error: "recording-unavailable" };
    const releaseMicrophone = dependencies.acquireMicrophone();
    if (!releaseMicrophone) return { error: "microphone-busy" };
    const attempt: ActiveRecording = {
      session: current,
      releaseMicrophone,
      finished: Promise.withResolvers(),
      byAgent,
      recordingId: null,
      onDevice: false,
    };
    recording = attempt;
    update({ recording: "starting", agentRecording: byAgent, error: null });
    const abandon = <Reason extends LiveCameraError | "late">(error: Reason) => {
      const { recordingId } = attempt;
      if (byAgent && recordingId !== null) {
        void deliver(current.target.threadKey, recordingId, null, "recording-failed");
      }
      if (recording === attempt) {
        recording = null;
        releaseMicrophone();
        attempt.finished.resolve(null);
        if (session === current) update({ recording: "idle", agentRecording: false });
        if (!current.ended) stopOnComputer(attempt);
      }
      return { error };
    };
    try {
      const granted = await (byAgent
        ? dependencies.microphoneGranted()
        : dependencies.requestMicrophonePermission());
      if (current.ended) return abandon("background");
      if (!granted) return abandon("microphone-permission");
      if (state.uplink !== "online") return abandon("offline");
      const { status, started } = await current.target.uplink.startRecording(commandId);
      attempt.recordingId = started?.recordingId ?? null;
      if (current.ended) return abandon("background");
      if (!started) {
        const fatal = finalError(status);
        if (fatal) await end(current, fatal);
        return abandon(fatal ?? (status === 410 ? "late" : "offline"));
      }
      attempt.onDevice = true;
      const recordingMaxSeconds = Math.min(started.maxSeconds, limits.maxSeconds);
      const { framesPaused } = await device.startRecording(
        current.target.threadKey,
        limits.maxBytes,
        recordingMaxSeconds * 1_000,
        limits.height,
        byAgent ? started.recordingId : null,
      );
      if (byAgent) current.lastAgentRecordingId = started.recordingId;
      // 刚开始就被停止时，结束事件会先到。
      if (!current.ended && recording === attempt) {
        if (framesPaused) {
          current.lens.closed.abort();
          current.lens = openLens(true);
        }
        update({
          recording: "recording",
          recordingStartedAt: dependencies.now(),
          recordingMaxSeconds,
          framesPaused,
        });
      }
      return { recordingId: started.recordingId, maxSeconds: recordingMaxSeconds };
    } catch (error) {
      return abandon(deviceError(codeOf(error), "recording-failed"));
    }
  };

  const startRecording = async () => {
    userActions += 1;
    const current = ready();
    if (!current || state.recording !== "idle") return;
    const result = await record(current, current.target.limits(), null);
    if ("error" in result && result.error !== "late" && session === current && !current.ended) {
      update({ error: result.error });
    }
  };

  /**
   * 照 Agent 的指令做，返回手机上的实际结果。用户正在做的事优先，撞上就拒绝。
   * `userActionsSeen` 是带回这条指令的那一帧送出时的 `userActions`。
   */
  const perform = async (
    current: Session,
    command: LiveCameraCommand,
    userActionsSeen: number,
  ): Promise<CommandReport> => {
    if (!device || ready() !== current) return { error: "busy" };
    const { signal } = current.lens.closed;
    const done = async (extra: { recordingId?: string } = {}) => ({
      ...(await device.controls()),
      facing: state.facing,
      ...extra,
    });
    const adjust = async (change: Promise<void>): Promise<CommandReport> => {
      try {
        await change;
      } catch (error) {
        // 用户这时换了镜头，旧镜头上的调整自然做不完，不是相机坏了。
        if (signal.aborted) return { error: "busy" };
        throw error;
      }
      return done();
    };
    switch (command.action) {
      case "start_recording": {
        // 先读镜头状态：录上之后再出错，就会把录成的说成没录成。
        const before = await done();
        // 用户刚停下录制，路上的旧指令不能又录一段。
        if (userActionsSeen !== userActions) return { error: "user-acted" };
        if (recording) return { error: "already-recording" };
        if (ready() !== current) return { error: "busy" };
        const limits = current.target.limits();
        const maxSeconds = Math.min(limits.maxSeconds, command.maxSeconds ?? limits.maxSeconds);
        const result = await record(current, { ...limits, maxSeconds }, command.id);
        return "error" in result ? result : { ...before, ...result };
      }
      case "stop_recording": {
        if (recording && !recording.byAgent) return { error: "user-recording" };
        if (recording && (await finishRecording()) === null) return { error: "recording-failed" };
        // 用户或时限可能先把它停了，这时给的仍是那一段。
        const recordingId = current.lastAgentRecordingId;
        return recordingId === null ? { error: "not-recording" } : done({ recordingId });
      }
      case "flip": {
        // CameraX 录制中换镜头，之后的画面写不进文件，只剩声音。
        if (recording) return { error: "flip-while-recording" };
        const error = await flip(current);
        return error ? { error } : done();
      }
      case "zoom":
        return adjust(device.setZoom(command.zoom));
      case "torch":
        return adjust(device.setTorch(command.on));
    }
  };

  /** `sent` 是带回这条指令的那一帧送出时的情形。 */
  const obey = async (
    current: Session,
    command: LiveCameraCommand,
    sent: { readonly at: number; readonly userActions: number },
  ) => {
    const answer = (): Promise<CommandReport> | CommandReport => {
      if (dependencies.now() - sent.at > COMMAND_FRESH_MS) return { error: "late" };
      return perform(current, command, sent.userActions).catch((error) => {
        const code = codeOf(error);
        return { error: typeof code === "string" ? code : "camera-failed" };
      });
    };
    const report = await answer();
    // 实况已经结束时，电脑收到关闭就告诉 Agent 了。
    if (current.ended) return;
    const status = await current.target.uplink.reportCommand(command.id, report).catch(() => null);
    // 电脑已经告诉 Agent 没做成，不能自己录下去。
    const started = command.action === "start_recording" && "recordingId" in report;
    if (status === 410 && started && recording?.recordingId === report.recordingId) {
      void finishRecording();
    }
  };

  const stopOnComputer = ({ session: { target }, recordingId }: ActiveRecording) => {
    if (recordingId !== null) void target.uplink.stopRecording(recordingId).catch(() => {});
  };

  /** 停止并等文件写完；没有在录时返回 null。 */
  const finishRecording = async (): Promise<LiveCameraClip | null> => {
    const current = recording;
    if (!device || !current?.onDevice) return null;
    if (state.recording === "recording") update({ recording: "stopping" });
    await device.stopRecording();
    return current.finished.promise;
  };

  const stopRecording = () => {
    userActions += 1;
    return finishRecording();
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

  /** 把 Agent 录的一段传到电脑；没录成也要说，免得电脑一直等。 */
  const deliver = async (
    threadKey: string,
    recordingId: string,
    clip: LiveCameraClip | null,
    problem: LiveCameraError | null,
  ) => {
    update({ uploads: [...state.uploads, { threadKey, recordingId, delayed: false }] });
    const change = (uploads: LiveCameraState["uploads"]) => update({ uploads });
    await dependencies
      .sendVideo({ threadKey, recordingId, clip, problem }, () =>
        change(
          state.uploads.map((upload) =>
            upload.recordingId === recordingId ? { ...upload, delayed: true } : upload,
          ),
        ),
      )
      .catch(() => {});
    change(state.uploads.filter((upload) => upload.recordingId !== recordingId));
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
    if (state.framesPaused && !finished.session.ended) {
      finished.session.lens.closed.abort();
      finished.session.lens = openLens();
    }
    update({
      ...(session === finished.session
        ? {
            recording: "idle" as const,
            recordingStartedAt: null,
            agentRecording: false,
            framesPaused: false,
            ...(state.framesPaused ? { uplink: "connecting" as const } : {}),
            ...(error ? { error } : {}),
          }
        : {}),
      ...(clip && !finished.byAgent
        ? { clips: [...state.clips, { ...clip, attachFailed: false }] }
        : {}),
    });
    if (finished.byAgent && finished.recordingId !== null) {
      void deliver(finished.session.target.threadKey, finished.recordingId, clip, error);
    } else if (clip) {
      void attach(clip);
    }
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
    /** 找回上次运行留下的：Agent 录的接着传，没放进输入框的等用户重试。启动后调用一次。 */
    recoverClips: async () => {
      const leftover = await dependencies.leftoverClips();
      for (const clip of leftover) {
        const recordingId = clip.agentRecordingId;
        if (recordingId === undefined) continue;
        void deliver(clip.threadKey, recordingId, clip, endingNote(clip));
      }
      const recovered = leftover.filter(
        (clip) =>
          clip.agentRecordingId === undefined && !state.clips.some(({ id }) => id === clip.id),
      );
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
