/** 实时摄像头一个会话的状态机。时间一律由调用方传入，这里不读时钟、不碰磁盘。 */
const LIVE_CAMERA_IDLE_MS = 10_000;
export const LIVE_CAMERA_MAX_RECORDING_SECONDS = 600;
const MAX_RECORDING_MS = LIVE_CAMERA_MAX_RECORDING_SECONDS * 1000;
/** 停掉的手机会话和已收尾的录制，各只记最近几个。 */
const MAX_REMEMBERED = 32;
const MAX_SAMPLED_FRAMES = 8;

export interface LiveFrame {
  readonly jpeg: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly capturedAt: number;
}

/** Agent 让手机做的一件事。 */
export type CameraAction =
  | { readonly action: "start_recording"; readonly maxSeconds?: number | undefined }
  | { readonly action: "stop_recording" }
  | { readonly action: "flip" }
  | { readonly action: "zoom"; readonly zoom: number }
  | { readonly action: "torch"; readonly on: boolean };

export type CameraCommand = CameraAction & { readonly id: string };

/** 一个实况同时只有一条在途指令；`sent` 之后不会再发第二次。 */
export interface PendingCommand {
  readonly command: CameraCommand;
  readonly sent: boolean;
  /** 开录指令已经批准的那一段。 */
  readonly recordingId: string | null;
}

interface Recording {
  readonly recordingId: string;
  readonly startedAt: number;
  /** 手机最近一次说「正在录这一段」的时间。 */
  readonly claimedAt: number;
  readonly frameCount: number;
  readonly lastOffsetMs: number;
}

export interface RecordingSummary {
  readonly recordingId: string;
  readonly frameCount: number;
  readonly durationMs: number;
}

interface LiveSession {
  readonly sessionId: string;
  /** 手机最近一次来信，不带画面的心跳也算。 */
  readonly lastSeenAt: number;
  readonly lastFrameAt: number;
  readonly frame: LiveFrame | null;
  /** 手机最近一次来信里说正在录的那一段；抽帧收尾后手机可能还在录。 */
  readonly claimed: string | null;
  readonly command: PendingCommand | null;
  readonly recording: Recording | null;
  /** 已收尾的录制，手机迟到的停止仍能拿到自己那段的结果。 */
  readonly finished: ReadonlyArray<RecordingSummary>;
}

export interface Camera {
  readonly live: LiveSession | null;
  readonly retired: ReadonlyArray<string>;
  /** 手机说过已经停下的录制。断线不算说过：手机可能还在录。 */
  readonly stopped: ReadonlyArray<string>;
}

export const emptyCamera: Camera = { live: null, retired: [], stopped: [] };

const remember = (ids: ReadonlyArray<string>, ...added: ReadonlyArray<string | null | undefined>) =>
  [
    ...ids.filter((id) => !added.includes(id)),
    ...added.filter((id) => id !== null && id !== undefined),
  ].slice(-MAX_REMEMBERED);

const finish = (live: LiveSession, endedAt: number): LiveSession => {
  if (live.recording === null) return live;
  const { recordingId, frameCount, startedAt } = live.recording;
  const durationMs = Math.min(Math.max(endedAt - startedAt, 0), MAX_RECORDING_MS);
  const summary = { recordingId, frameCount, durationMs };
  return { ...live, recording: null, finished: [...live.finished, summary].slice(-MAX_REMEMBERED) };
};

/** 按当前时间结算：满时长或没有画面认领的录制收尾，断流则清掉最新帧。 */
const settle = (camera: Camera, now: number): Camera => {
  let live = camera.live;
  if (live === null) return camera;
  const { recording } = live;
  if (recording !== null) {
    if (now - recording.claimedAt >= LIVE_CAMERA_IDLE_MS) live = finish(live, recording.claimedAt);
    else if (now - recording.startedAt > MAX_RECORDING_MS) live = finish(live, now);
  }
  if (now - live.lastFrameAt >= LIVE_CAMERA_IDLE_MS && live.frame !== null) {
    live = { ...live, frame: null };
  }
  return live === camera.live ? camera : { ...camera, live };
};

/** 取一个会话的当前状态，并把结算结果写回去，断流的画面这时才真正离开内存。 */
export const settleIn = <Id>(cameras: Map<Id, Camera>, threadId: Id, now: number): Camera => {
  const camera = cameras.get(threadId);
  if (camera === undefined) return emptyCamera;
  const settled = settle(camera, now);
  cameras.set(threadId, settled);
  return settled;
};

/** 手机还连着。画面可能没有：开不了三路的手机录制时只发心跳。 */
export const isConnected = ({ live }: Camera, now: number): boolean =>
  live !== null && now - live.lastSeenAt < LIVE_CAMERA_IDLE_MS;

export const isStopped = (camera: Camera, recordingId: string): boolean =>
  camera.stopped.includes(recordingId);

/** 连着的手机此刻就在录这一段；为 false 时可能只是断线，不等于停了。 */
export const isConfirmed = (camera: Camera, recordingId: string, now: number): boolean =>
  isConnected(camera, now) &&
  (camera.live?.recording?.recordingId === recordingId || camera.live?.claimed === recordingId);

/** 被换下的手机说它停了。正在录的那段不归它管。 */
export const markStopped = (camera: Camera, recordingId: string): Camera =>
  camera.live?.recording?.recordingId === recordingId || camera.live?.claimed === recordingId
    ? camera
    : { ...camera, stopped: remember(camera.stopped, recordingId) };

export interface FrameWrite {
  readonly recordingId: string;
  readonly offsetMs: number;
  readonly jpeg: Uint8Array;
}

export interface AcceptedFrame {
  readonly camera: Camera;
  /** 录制中时要落盘的位置。 */
  readonly write: FrameWrite | null;
  /** 随答复带给手机的指令。 */
  readonly command: CameraCommand | null;
}

/**
 * `recordingId` 是手机这时正在录的一段，对得上才落盘；`frame` 为 null 是心跳。
 * 返回 null 表示这个 sessionId 已经过时。
 */
export const acceptFrame = (
  camera: Camera,
  sessionId: string,
  recordingId: string | null,
  frame: LiveFrame | null,
  now: number,
): AcceptedFrame | null => {
  if (camera.retired.includes(sessionId)) return null;
  const current = camera.live?.sessionId === sessionId ? camera.live : null;
  const retired =
    current === null && camera.live !== null
      ? remember(camera.retired, camera.live.sessionId)
      : camera.retired;
  // 上一次还说在录、这一次不说了，就是停了；停止请求丢了也看得出来。
  const ended = recordingId === null ? current?.claimed : null;
  const stopped = remember(camera.stopped, ended).filter((id) => id !== recordingId);
  const waiting = current?.command?.sent === false ? current.command : null;
  const live: LiveSession = {
    sessionId,
    lastSeenAt: now,
    lastFrameAt: frame === null ? (current?.lastFrameAt ?? now) : now,
    // 心跳说明手机现在给不出画面，旧的那张不能再当成现在的。
    frame,
    claimed: recordingId,
    command: waiting === null ? (current?.command ?? null) : { ...waiting, sent: true },
    finished: current?.finished ?? [],
    recording: current?.recording ?? null,
  };
  const { recording } = live;
  const command = waiting?.command ?? null;
  if (recording === null || recording.recordingId !== recordingId) {
    return { camera: { live, retired, stopped }, write: null, command };
  }
  if (frame === null) {
    const claimed = { ...recording, claimedAt: now };
    return {
      camera: { live: { ...live, recording: claimed }, retired, stopped },
      write: null,
      command,
    };
  }
  const offsetMs = Math.max(now - recording.startedAt, recording.lastOffsetMs + 1);
  const extended = {
    ...recording,
    claimedAt: now,
    frameCount: recording.frameCount + 1,
    lastOffsetMs: offsetMs,
  };
  return {
    camera: { live: { ...live, recording: extended }, retired, stopped },
    write: { recordingId, offsetMs, jpeg: frame.jpeg },
    command,
  };
};

/** 排上一条指令，等手机下一次来信带走。手机没连着、上一条还没完或已经在录时说明原因。 */
export const issueCommand = (
  camera: Camera,
  command: CameraCommand,
  now: number,
): Camera | "not-connected" | "busy" | "already-recording" => {
  if (camera.live === null || !isConnected(camera, now)) return "not-connected";
  if (camera.live.command !== null) return "busy";
  const { claimed, recording } = camera.live;
  // 排在用户正在录的后面，等他停下就会突然又录一段。
  if (
    command.action === "start_recording" &&
    (claimed !== null || (recording !== null && !isStopped(camera, recording.recordingId)))
  ) {
    return "already-recording";
  }
  return {
    ...camera,
    live: { ...camera.live, command: { command, sent: false, recordingId: null } },
  };
};

/** 这条指令已经有结果或不再等了；不是它就原样返回。 */
export const clearCommand = (camera: Camera, commandId: string): Camera =>
  camera.live?.command?.command.id === commandId
    ? { ...camera, live: { ...camera.live, command: null } }
    : camera;

/** 手机正在执行的那条。 */
export const isExecuting = ({ live }: Camera, sessionId: string, commandId: string): boolean =>
  live?.sessionId === sessionId &&
  live.command?.sent === true &&
  live.command.command.id === commandId;

/** 总是新开一段；上一段还没收尾就先收尾。`commandId` 是 Agent 的那条指令。返回 null 表示 sessionId 不是当前实况。 */
export const startRecording = (
  camera: Camera,
  sessionId: string,
  recordingId: string,
  commandId: string | null,
  now: number,
): Camera | null => {
  if (camera.live?.sessionId !== sessionId) return null;
  const recording = {
    recordingId,
    startedAt: now,
    claimedAt: now,
    frameCount: 0,
    lastOffsetMs: -1,
  };
  const { claimed, command } = camera.live;
  return {
    ...camera,
    live: {
      ...finish(camera.live, now),
      claimed: null,
      recording,
      command:
        command !== null && command.command.id === commandId
          ? { ...command, recordingId }
          : command,
    },
    // 手机同时只录一段。
    stopped: remember(camera.stopped, claimed, camera.live.recording?.recordingId),
  };
};

/** 只结束指定的那一段。返回 null 表示 sessionId 不是当前实况；summary 为 null 表示没有这一段。 */
export const stopRecording = (
  camera: Camera,
  sessionId: string,
  recordingId: string,
  now: number,
): { readonly camera: Camera; readonly summary: RecordingSummary | null } | null => {
  if (camera.live?.sessionId !== sessionId) return null;
  const live =
    camera.live.recording?.recordingId === recordingId ? finish(camera.live, now) : camera.live;
  const summary = live.finished.find((other) => other.recordingId === recordingId) ?? null;
  const claimed = live.claimed === recordingId ? null : live.claimed;
  return {
    camera: {
      ...camera,
      live: { ...live, claimed },
      stopped: remember(camera.stopped, recordingId),
    },
    summary,
  };
};

/** 结束实况。还没传过帧的新 sessionId 也记为结束，晚到的首帧不会重新打开它。 */
export const stopLive = (camera: Camera, sessionId: string): Camera | null => {
  if (camera.retired.includes(sessionId)) return null;
  const closing = camera.live?.sessionId === sessionId ? camera.live : null;
  return {
    live: closing === null ? camera.live : null,
    retired: remember(camera.retired, sessionId),
    stopped: remember(camera.stopped, closing?.claimed, closing?.recording?.recordingId),
  };
};

/** 在 [fromMs, toMs] 内按时间均匀取最多 8 个时间点，每个取最近的一帧。offsets 须升序。 */
export const sampleOffsets = (
  offsets: ReadonlyArray<number>,
  range: { readonly fromMs?: number | undefined; readonly toMs?: number | undefined },
): ReadonlyArray<number> => {
  const inRange = offsets.filter(
    (offset) => offset >= (range.fromMs ?? 0) && offset <= (range.toMs ?? Number.POSITIVE_INFINITY),
  );
  if (inRange.length <= MAX_SAMPLED_FRAMES) return inRange;
  const first = inRange[0]!;
  const step = (inRange.at(-1)! - first) / (MAX_SAMPLED_FRAMES - 1);
  const picked = new Set<number>();
  for (let index = 0; index < MAX_SAMPLED_FRAMES; index++) {
    const target = first + step * index;
    picked.add(
      inRange.reduce((best, offset) =>
        Math.abs(offset - target) < Math.abs(best - target) ? offset : best,
      ),
    );
  }
  return [...picked];
};

/** 读基线/渐进式 JPEG 帧头里的宽高；不是 JPEG 或没有帧头返回 null。 */
export const jpegSize = (
  bytes: Uint8Array,
): { readonly width: number; readonly height: number } | null => {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 3 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // SOS 之后是熵编码数据，帧头必须在它之前。
    if (marker === 0xda || marker === 0xd9) return null;
    const isFrameHeader =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrameHeader) {
      if (at + 8 >= bytes.length) return null;
      const height = (bytes[at + 5]! << 8) | bytes[at + 6]!;
      const width = (bytes[at + 7]! << 8) | bytes[at + 8]!;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    at += 2 + ((bytes[at + 2]! << 8) | bytes[at + 3]!);
  }
  return null;
};
