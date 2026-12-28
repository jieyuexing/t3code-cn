/** 实况镜头一个会话的状态机。时间一律由调用方传入，这里不读时钟、不碰磁盘。 */
export const LIVE_CAMERA_IDLE_MS = 10_000;
export const LIVE_CAMERA_MAX_RECORDING_SECONDS = 180;
const MAX_RECORDING_MS = LIVE_CAMERA_MAX_RECORDING_SECONDS * 1000;
// 防止停掉的旧手机会话复活，只需记住最近几个。
const MAX_RETIRED_SESSIONS = 32;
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
  /** 本会话最后一段已收尾的录制，断流或满时长后手机来停止时仍能拿到。 */
  readonly finished: RecordingSummary | null;
}

export interface Camera {
  readonly live: LiveSession | null;
  readonly retired: ReadonlyArray<string>;
}

export const emptyCamera: Camera = { live: null, retired: [] };

const retire = (retired: ReadonlyArray<string>, sessionId: string) =>
  [...retired.filter((id) => id !== sessionId), sessionId].slice(-MAX_RETIRED_SESSIONS);

const finish = (live: LiveSession, endedAt: number): LiveSession => {
  if (live.recording === null) return live;
  const { recordingId, frameCount, startedAt } = live.recording;
  const durationMs = Math.min(Math.max(endedAt - startedAt, 0), MAX_RECORDING_MS);
  return { ...live, recording: null, finished: { recordingId, frameCount, durationMs } };
};

/** 按当前时间结算：满时长的录制收尾；断流则清掉最新帧并收尾录制。 */
export const settle = (camera: Camera, now: number): Camera => {
  let live = camera.live;
  if (live === null) return camera;
  const { recording } = live;
  if (recording !== null) {
    const heardAt = Math.max(live.lastFrameAt, recording.startedAt);
    if (now - heardAt >= LIVE_CAMERA_IDLE_MS) live = finish(live, live.lastFrameAt);
    else if (now - recording.startedAt > MAX_RECORDING_MS) live = finish(live, now);
  }
  if (now - live.lastFrameAt >= LIVE_CAMERA_IDLE_MS && live.frame !== null) {
    live = { ...live, frame: null };
  }
  return live === camera.live ? camera : { ...camera, live };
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

/** 返回 null 表示这个 sessionId 已经过时。 */
export const acceptFrame = (
  camera: Camera,
  sessionId: string,
  frame: LiveFrame,
  now: number,
): AcceptedFrame | null => {
  if (camera.retired.includes(sessionId)) return null;
  const current = camera.live?.sessionId === sessionId ? camera.live : null;
  const retired =
    current === null && camera.live !== null
      ? retire(camera.retired, camera.live.sessionId)
      : camera.retired;
  const recording = current?.recording ?? null;
  const offsetMs =
    recording === null ? 0 : Math.max(now - recording.startedAt, recording.lastOffsetMs + 1);
  return {
    camera: {
      retired,
      live: {
        sessionId,
        lastFrameAt: now,
        frame,
        finished: current?.finished ?? null,
        recording:
          recording === null
            ? null
            : { ...recording, frameCount: recording.frameCount + 1, lastOffsetMs: offsetMs },
      },
    },
    write: recording === null ? null : { recordingId: recording.recordingId, offsetMs },
  };
};

/** 已在录制时沿用原录制。返回 null 表示 sessionId 不是当前实况。 */
export const startRecording = (
  camera: Camera,
  sessionId: string,
  recordingId: string,
  now: number,
): { readonly camera: Camera; readonly recordingId: string } | null => {
  const live = camera.live;
  if (live?.sessionId !== sessionId) return null;
  if (live.recording !== null) return { camera, recordingId: live.recording.recordingId };
  const recording = { recordingId, startedAt: now, frameCount: 0, lastOffsetMs: -1 };
  return { camera: { ...camera, live: { ...live, recording } }, recordingId };
};

/** 返回 null 表示 sessionId 不是当前实况；summary 为 null 表示本会话没录过。 */
export const stopRecording = (
  camera: Camera,
  sessionId: string,
  now: number,
): { readonly camera: Camera; readonly summary: RecordingSummary | null } | null => {
  if (camera.live?.sessionId !== sessionId) return null;
  const live = finish(camera.live, now);
  return { camera: { ...camera, live }, summary: live.finished };
};

/** 结束实况。还没传过帧的新 sessionId 也记为结束，晚到的首帧不会重新打开它。 */
export const stopLive = (camera: Camera, sessionId: string): Camera | null => {
  if (camera.retired.includes(sessionId)) return null;
  return {
    live: camera.live?.sessionId === sessionId ? null : camera.live,
    retired: retire(camera.retired, sessionId),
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
