// oxlint-disable effecttsgo/node-builtin-import -- 清理前要区分真目录与符号链接，Effect FileSystem 没有 lstat / Dirent。
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";

import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as State from "./liveCameraState.cn.ts";

const LIVE_CAMERA_DIRECTORY = "live-camera";
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

// 清理只认这两层命名；目录里别的东西一概不动。
const THREAD_DIRECTORY = /^[0-9a-f]{32}$/;
const RECORDING_DIRECTORY = /^(\d+)-[0-9a-f]{8}$/;
const FRAME_FILE = /^(\d+)\.jpg$/;

export class LiveCameraStaleSession extends Schema.TaggedError<LiveCameraStaleSession>()(
  "LiveCameraStaleSession",
  {},
) {}

export class LiveCameraNoRecording extends Schema.TaggedError<LiveCameraNoRecording>()(
  "LiveCameraNoRecording",
  {},
) {}

export class LiveCameraStorageError extends Schema.TaggedError<LiveCameraStorageError>()(
  "LiveCameraStorageError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "实况镜头读写录制文件失败。";
  }
}

export interface LiveCameraClip {
  readonly recordingId: string;
  readonly recording: boolean;
  readonly durationMs: number;
  readonly frameCount: number;
  readonly frames: ReadonlyArray<{ readonly atMs: number; readonly jpeg: Uint8Array }>;
}

export class LiveCamera extends Context.Service<
  LiveCamera,
  {
    readonly putFrame: (
      threadId: ThreadId,
      sessionId: string,
      recordingId: string | null,
      frame: State.LiveFrame,
    ) => Effect.Effect<void, LiveCameraStaleSession | LiveCameraStorageError>;
    readonly startRecording: (
      threadId: ThreadId,
      sessionId: string,
    ) => Effect.Effect<
      { readonly recordingId: string; readonly maxSeconds: number },
      LiveCameraStaleSession | LiveCameraStorageError
    >;
    readonly stopRecording: (
      threadId: ThreadId,
      sessionId: string,
      recordingId: string,
    ) => Effect.Effect<State.RecordingSummary, LiveCameraStaleSession | LiveCameraNoRecording>;
    readonly stop: (
      threadId: ThreadId,
      sessionId: string,
    ) => Effect.Effect<void, LiveCameraStaleSession>;
    readonly latestFrame: (
      threadId: ThreadId,
    ) => Effect.Effect<(State.LiveFrame & { readonly ageMs: number }) | null>;
    /** 省略 recordingId 时取最近一段；找不到返回 null，没收到画面的那段 frameCount 为 0。 */
    readonly clip: (
      threadId: ThreadId,
      query: {
        readonly recordingId?: string | undefined;
        readonly fromMs?: number | undefined;
        readonly toMs?: number | undefined;
      },
    ) => Effect.Effect<LiveCameraClip | null, LiveCameraStorageError>;
    readonly removeExpired: Effect.Effect<void, LiveCameraStorageError>;
  }
>()("t3/liveCamera/LiveCamera.cn/LiveCamera") {}

const threadDirectoryName = (threadId: ThreadId) =>
  NodeCrypto.createHash("sha256").update(threadId).digest("hex").slice(0, 32);

const realDirectories = async (parent: string, name: RegExp) => {
  try {
    const entries = await NodeFSP.readdir(parent, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory() && name.test(entry.name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
};

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const root = path.join(stateDir, LIVE_CAMERA_DIRECTORY);
  const cameras = new Map<ThreadId, State.Camera>();
  // 帧率约每秒一张，一把锁就够；它保证停止时的帧数与落盘一致。
  const lock = yield* Semaphore.make(1);

  const settled = (threadId: ThreadId, now: number) => State.settleIn(cameras, threadId, now);

  const toStorageError = (cause: unknown) => new LiveCameraStorageError({ cause });

  const putFrame: LiveCamera["Service"]["putFrame"] = Effect.fn("LiveCamera.putFrame")(function* (
    threadId,
    sessionId,
    recordingId,
    frame,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const accepted = State.acceptFrame(settled(threadId, now), sessionId, recordingId, frame, now);
    if (accepted === null) return yield* new LiveCameraStaleSession();
    if (accepted.write !== null) {
      const directory = path.join(root, threadDirectoryName(threadId), accepted.write.recordingId);
      const file = path.join(directory, `${accepted.write.offsetMs}.jpg`);
      yield* fileSystem
        .writeFile(`${file}.part`, frame.jpeg)
        .pipe(
          Effect.andThen(fileSystem.rename(`${file}.part`, file)),
          Effect.mapError(toStorageError),
        );
    }
    cameras.set(threadId, accepted.camera);
  }, lock.withPermits(1));

  const startRecording: LiveCamera["Service"]["startRecording"] = Effect.fn(
    "LiveCamera.startRecording",
  )(function* (threadId, sessionId) {
    const now = yield* Clock.currentTimeMillis;
    const recordingId = `${now}-${NodeCrypto.randomBytes(4).toString("hex")}`;
    const started = State.startRecording(settled(threadId, now), sessionId, recordingId, now);
    if (started === null) return yield* new LiveCameraStaleSession();
    // 开录就建目录：一帧都没收到时，「最近一段」仍是这一段，而不是更早的录像。
    yield* fileSystem
      .makeDirectory(path.join(root, threadDirectoryName(threadId), recordingId), {
        recursive: true,
      })
      .pipe(Effect.mapError(toStorageError));
    cameras.set(threadId, started);
    return { recordingId, maxSeconds: State.LIVE_CAMERA_MAX_RECORDING_SECONDS };
  }, lock.withPermits(1));

  const stopRecording: LiveCamera["Service"]["stopRecording"] = Effect.fn(
    "LiveCamera.stopRecording",
  )(function* (threadId, sessionId, recordingId) {
    const now = yield* Clock.currentTimeMillis;
    const stopped = State.stopRecording(settled(threadId, now), sessionId, recordingId, now);
    if (stopped === null) return yield* new LiveCameraStaleSession();
    cameras.set(threadId, stopped.camera);
    if (stopped.summary === null) return yield* new LiveCameraNoRecording();
    return stopped.summary;
  }, lock.withPermits(1));

  const stop: LiveCamera["Service"]["stop"] = Effect.fn("LiveCamera.stop")(function* (
    threadId,
    sessionId,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const stopped = State.stopLive(settled(threadId, now), sessionId);
    if (stopped === null) return yield* new LiveCameraStaleSession();
    cameras.set(threadId, stopped);
  }, lock.withPermits(1));

  const latestFrame: LiveCamera["Service"]["latestFrame"] = Effect.fn("LiveCamera.latestFrame")(
    function* (threadId) {
      const now = yield* Clock.currentTimeMillis;
      const { live } = settled(threadId, now);
      if (live === null || live.frame === null) return null;
      return { ...live.frame, ageMs: now - live.lastFrameAt };
    },
    lock.withPermits(1),
  );

  const clip: LiveCamera["Service"]["clip"] = Effect.fn("LiveCamera.clip")(function* (
    threadId,
    query,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const threadRoot = path.join(root, threadDirectoryName(threadId));
    // 只从本会话目录的现有条目里挑，调用方给的 recordingId 不拼进路径。
    const recordingIds = (yield* Effect.tryPromise({
      try: () => realDirectories(threadRoot, RECORDING_DIRECTORY),
      catch: toStorageError,
    }))
      .map((entry) => entry.name)
      .filter((name) => now - Number.parseInt(name, 10) <= RETENTION_MS)
      .sort((left, right) => Number.parseInt(left, 10) - Number.parseInt(right, 10));
    const recordingId =
      query.recordingId === undefined
        ? recordingIds.at(-1)
        : recordingIds.find((name) => name === query.recordingId);
    if (recordingId === undefined) return null;
    const directory = path.join(threadRoot, recordingId);
    const offsets = (yield* fileSystem
      .readDirectory(directory)
      .pipe(Effect.mapError(toStorageError)))
      .flatMap((name) => {
        const match = FRAME_FILE.exec(name);
        return match ? [Number(match[1])] : [];
      })
      .sort((left, right) => left - right);
    const frames = yield* Effect.forEach(State.sampleOffsets(offsets, query), (atMs) =>
      fileSystem.readFile(path.join(directory, `${atMs}.jpg`)).pipe(
        Effect.map((jpeg) => ({ atMs, jpeg })),
        Effect.mapError(toStorageError),
      ),
    );
    return {
      recordingId,
      recording: settled(threadId, now).live?.recording?.recordingId === recordingId,
      durationMs: offsets.at(-1) ?? 0,
      frameCount: offsets.length,
      frames,
    };
  }, lock.withPermits(1));

  const removeExpired: LiveCamera["Service"]["removeExpired"] = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    // 只放掉画面，不忘掉停用过的手机：断网很久的旧手机重连时仍要拒绝。
    for (const threadId of cameras.keys()) settled(threadId, now);
    yield* Effect.tryPromise({
      try: async () => {
        for (const thread of await realDirectories(root, THREAD_DIRECTORY)) {
          const threadRoot = path.join(root, thread.name);
          for (const recording of await realDirectories(threadRoot, RECORDING_DIRECTORY)) {
            if (now - Number.parseInt(recording.name, 10) <= RETENTION_MS) continue;
            await NodeFSP.rm(path.join(threadRoot, recording.name), {
              recursive: true,
              force: true,
            });
          }
          if ((await NodeFSP.readdir(threadRoot)).length === 0) await NodeFSP.rmdir(threadRoot);
        }
      },
      catch: toStorageError,
    });
  }).pipe(lock.withPermits(1), Effect.withSpan("LiveCamera.removeExpired"));

  yield* removeExpired.pipe(
    Effect.catch((error) => Effect.logWarning("实况镜头过期录制清理失败", { cause: error })),
    Effect.repeat(Schedule.spaced("1 hour")),
    Effect.forkScoped,
  );

  return LiveCamera.of({
    putFrame,
    startRecording,
    stopRecording,
    stop,
    latestFrame,
    clip,
    removeExpired,
  });
});

export const layer = Layer.effect(LiveCamera, make);
