/** 实况镜头一个会话的状态机。时间一律由调用方传入，这里不读时钟、不碰磁盘。 */
const LIVE_CAMERA_IDLE_MS = 10_000;
export const LIVE_CAMERA_MAX_RECORDING_SECONDS = 600;
const MAX_RECORDING_MS = LIVE_CAMERA_MAX_RECORDING_SECONDS * 1000;
/** 手机的请求最多在路上 8 秒；这么久没动静，就不会再有旧请求要拒绝。 */
const FORGET_AFTER_MS = 60_000;
/** 停掉的手机会话和已收尾的录制，各只记最近几个。 */
const MAX_REMEMBERED = 32;
const MAX_SAMPLED_FRAMES = 8;

export interface LiveFrame {
  readonly jpeg: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly capturedAt: number;
}

interface Recording {
  readonly recordingId: string;
  readonly startedAt: number;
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
  readonly lastFrameAt: number;
  readonly frame: LiveFrame | null;
  readonly recording: Recording | null;
  /** 已收尾的录制，手机迟到的停止仍能拿到自己那段的结果。 */
  readonly finished: ReadonlyArray<RecordingSummary>;
}

export interface Camera {
  readonly live: LiveSession | null;
  readonly retired: ReadonlyArray<string>;
  /** 手机最近一次改动状态的时间。 */
  readonly changedAt: number;
}

export const emptyCamera: Camera = { live: null, retired: [], changedAt: 0 };

const retire = (retired: ReadonlyArray<string>, sessionId: string) =>
  [...retired.filter((id) => id !== sessionId), sessionId].slice(-MAX_REMEMBERED);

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
    const savedAt = recording.startedAt + Math.max(recording.lastOffsetMs, 0);
    if (now - savedAt >= LIVE_CAMERA_IDLE_MS) live = finish(live, savedAt);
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

/** 结算所有会话，没有画面又许久没动静的整条忘掉。 */
export const releaseIdle = <Id>(cameras: Map<Id, Camera>, now: number): void => {
  for (const threadId of cameras.keys()) {
    const { live, changedAt } = settleIn(cameras, threadId, now);
    if (!live?.frame && now - changedAt >= FORGET_AFTER_MS) cameras.delete(threadId);
  }
};

export interface FrameWrite {
  readonly recordingId: string;
  readonly offsetMs: number;
}

export interface AcceptedFrame {
  readonly camera: Camera;
  /** 录制中时要落盘的位置。 */
  readonly write: FrameWrite | null;
}

/** `recordingId` 是这一帧认领的录制，对得上才落盘。返回 null 表示这个 sessionId 已经过时。 */
export const acceptFrame = (
  camera: Camera,
  sessionId: string,
  recordingId: string | null,
  frame: LiveFrame,
  now: number,
): AcceptedFrame | null => {
  if (camera.retired.includes(sessionId)) return null;
  const current = camera.live?.sessionId === sessionId ? camera.live : null;
  const retired =
    current === null && camera.live !== null
      ? retire(camera.retired, camera.live.sessionId)
      : camera.retired;
  const live: LiveSession = {
    sessionId,
    lastFrameAt: now,
    frame,
    finished: current?.finished ?? [],
    recording: current?.recording ?? null,
  };
  const { recording } = live;
  if (recording === null || recording.recordingId !== recordingId) {
    return { camera: { live, retired, changedAt: now }, write: null };
  }
  const offsetMs = Math.max(now - recording.startedAt, recording.lastOffsetMs + 1);
  const extended = { ...recording, frameCount: recording.frameCount + 1, lastOffsetMs: offsetMs };
  return {
    camera: { live: { ...live, recording: extended }, retired, changedAt: now },
    write: { recordingId, offsetMs },
  };
};

/** 总是新开一段；上一段还没收尾就先收尾。返回 null 表示 sessionId 不是当前实况。 */
export const startRecording = (
  camera: Camera,
  sessionId: string,
  recordingId: string,
  now: number,
): Camera | null => {
  if (camera.live?.sessionId !== sessionId) return null;
  const recording = { recordingId, startedAt: now, frameCount: 0, lastOffsetMs: -1 };
  return { ...camera, live: { ...finish(camera.live, now), recording }, changedAt: now };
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
  return { camera: { ...camera, live, changedAt: now }, summary };
};

/** 结束实况。还没传过帧的新 sessionId 也记为结束，晚到的首帧不会重新打开它。 */
export const stopLive = (camera: Camera, sessionId: string, now: number): Camera | null => {
  if (camera.retired.includes(sessionId)) return null;
  return {
    live: camera.live?.sessionId === sessionId ? null : camera.live,
    retired: retire(camera.retired, sessionId),
    changedAt: now,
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
