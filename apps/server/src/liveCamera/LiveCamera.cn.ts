// oxlint-disable effecttsgo/node-builtin-import -- 清理前要区分真目录与符号链接，Effect FileSystem 没有 lstat / Dirent。
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";

import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as State from "./liveCameraState.cn.ts";
import * as Video from "./liveCameraVideo.cn.ts";

const LIVE_CAMERA_DIRECTORY = "live-camera";
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** 手机每秒来取一次指令；这么久没来取就收回，之后再连上也不会执行。 */
const PICKUP_TIMEOUT = "5 seconds";
/** 手机取走后做完并回报的时间；开录要等相机真的写出画面。 */
const EXECUTE_TIMEOUT = "15 seconds";
const VIDEO_POLL = "500 millis";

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
    return "实时摄像头读写录制文件失败。";
  }
}

/** 录制太旧，已经或即将被清理，不再收它的视频。 */
export class LiveCameraRecordingExpired extends Schema.TaggedError<LiveCameraRecordingExpired>()(
  "LiveCameraRecordingExpired",
  {},
) {}

/** 指令已经收回、超时或换了实况，手机不能再照它做。 */
export class LiveCameraCommandExpired extends Schema.TaggedError<LiveCameraCommandExpired>()(
  "LiveCameraCommandExpired",
  {},
) {}

/** Agent 的指令没有得到手机「做完了」的答复。 */
export class LiveCameraControlFailed extends Schema.TaggedError<LiveCameraControlFailed>()(
  "LiveCameraControlFailed",
  {
    /** 手机自己的拒绝原因照原样带出。 */
    reason: Schema.String,
  },
) {}

/** 手机执行后的实际状态。 */
export const CameraReport = Schema.Struct({
  facing: Schema.Literals(["back", "front"]),
  zoom: Schema.Finite,
  minZoom: Schema.Finite,
  maxZoom: Schema.Finite,
  /** 这个镜头没有补光灯时为 null。 */
  torch: Schema.NullOr(Schema.Boolean),
  /** 开始或停止的那一段。 */
  recordingId: Schema.optional(Schema.String),
  maxSeconds: Schema.optional(Schema.Finite),
});
export type CameraReport = typeof CameraReport.Type;

export interface LiveCameraView {
  /** 手机连着但没有画面，说明它录制时开不了送帧这一路。 */
  readonly connected: boolean;
  readonly frames: ReadonlyArray<State.LiveFrame & { readonly atMs: number }>;
}

export interface LiveCameraVideo extends Omit<Video.AgentVideo, "status"> {
  readonly status: "recording" | Video.AgentVideo["status"];
}

export interface LiveCameraClip {
  readonly recordingId: string;
  readonly recording: boolean;
  readonly durationMs: number;
  readonly frameCount: number;
  /** Agent 录的才有；用户自己录的视频走输入框附件。 */
  readonly video: LiveCameraVideo | null;
  readonly frames: ReadonlyArray<{ readonly atMs: number; readonly jpeg: Uint8Array }>;
}

export class LiveCamera extends Context.Service<
  LiveCamera,
  {
    readonly putFrame: (
      threadId: ThreadId,
      sessionId: string,
      recordingId: string | null,
      frame: State.LiveFrame | null,
    ) => Effect.Effect<State.CameraCommand | null, LiveCameraStaleSession | LiveCameraStorageError>;
    /** `commandId` 是 Agent 让它录的那条指令；已过期就不开这一段。 */
    readonly startRecording: (
      threadId: ThreadId,
      sessionId: string,
      commandId: string | null,
    ) => Effect.Effect<
      { readonly recordingId: string; readonly maxSeconds: number },
      LiveCameraStaleSession | LiveCameraCommandExpired | LiveCameraStorageError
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
    /** 让手机做一件事，等它做完并回报。 */
    readonly control: (
      threadId: ThreadId,
      action: State.CameraAction,
    ) => Effect.Effect<CameraReport, LiveCameraControlFailed>;
    readonly reportCommand: (
      threadId: ThreadId,
      sessionId: string,
      commandId: string,
      report: CameraReport | { readonly error: string },
    ) => Effect.Effect<void, LiveCameraCommandExpired>;
    /** 最新一张；给了秒数就从最新一张起接着看这么久，按时间均匀取最多 8 张。 */
    readonly look: (threadId: ThreadId, seconds?: number) => Effect.Effect<LiveCameraView>;
    /** 收 Agent 所录视频的一块。不看实况还在不在：断网或 App 重启后接着传。 */
    readonly saveVideo: (
      threadId: ThreadId,
      recordingId: string,
      chunk: Video.VideoChunk,
    ) => Effect.Effect<
      { readonly receivedBytes: number; readonly complete: boolean },
      LiveCameraRecordingExpired | LiveCameraStorageError
    >;
    /** 等到录像不再是录制中或上传中，或等够 `timeout`；不是 Agent 录的返回 null。 */
    readonly awaitVideo: (
      threadId: ThreadId,
      recordingId: string,
      timeout: Duration.Input,
    ) => Effect.Effect<LiveCameraVideo | null, LiveCameraStorageError>;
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

  /** 每条在途指令的答复，按指令编号。 */
  const answers = new Map<string, Deferred.Deferred<CameraReport, LiveCameraControlFailed>>();
  /** 正在连续看画面的工具调用。 */
  const viewers = new Map<ThreadId, Set<(frame: State.LiveFrame) => void>>();

  const settled = (threadId: ThreadId, now: number) => State.settleIn(cameras, threadId, now);

  const toStorageError = (cause: unknown) => new LiveCameraStorageError({ cause });

  const recordingDirectory = (threadId: ThreadId, recordingId: string) =>
    path.join(root, threadDirectoryName(threadId), recordingId);

  /** 换手机或关掉实况时，没做完的指令当场告诉 Agent，不等超时。 */
  const replaceCamera = Effect.fnUntraced(function* (
    threadId: ThreadId,
    next: State.Camera,
    reason: "closed" | "replaced",
  ) {
    const before = cameras.get(threadId)?.live;
    cameras.set(threadId, next);
    const command = before?.command?.command;
    if (command === undefined || next.live?.sessionId === before?.sessionId) return;
    const answer = answers.get(command.id);
    if (answer) yield* Deferred.fail(answer, new LiveCameraControlFailed({ reason }));
  });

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
      const directory = recordingDirectory(threadId, accepted.write.recordingId);
      const file = path.join(directory, `${accepted.write.offsetMs}.jpg`);
      yield* fileSystem
        .writeFile(`${file}.part`, accepted.write.jpeg)
        .pipe(
          Effect.andThen(fileSystem.rename(`${file}.part`, file)),
          Effect.mapError(toStorageError),
        );
    }
    yield* replaceCamera(threadId, accepted.camera, "replaced");
    if (frame !== null) for (const view of viewers.get(threadId) ?? []) view(frame);
    return accepted.command;
  }, lock.withPermits(1));

  const startRecording: LiveCamera["Service"]["startRecording"] = Effect.fn(
    "LiveCamera.startRecording",
  )(function* (threadId, sessionId, commandId) {
    const now = yield* Clock.currentTimeMillis;
    if (commandId !== null && !State.isExecuting(settled(threadId, now), sessionId, commandId)) {
      return yield* new LiveCameraCommandExpired();
    }
    const recordingId = `${now}-${NodeCrypto.randomBytes(4).toString("hex")}`;
    const started = State.startRecording(settled(threadId, now), sessionId, recordingId, now);
    if (started === null) return yield* new LiveCameraStaleSession();
    // 开录就建目录：一帧都没收到时，「最近一段」仍是这一段，而不是更早的录像。
    const directory = recordingDirectory(threadId, recordingId);
    yield* fileSystem
      .makeDirectory(directory, { recursive: true })
      .pipe(Effect.mapError(toStorageError));
    if (commandId !== null) {
      yield* Effect.tryPromise({
        try: () => Video.markAgentVideo(directory, null),
        catch: toStorageError,
      });
    }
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
    yield* replaceCamera(threadId, stopped, "closed");
  }, lock.withPermits(1));

  const control: LiveCamera["Service"]["control"] = Effect.fn("LiveCamera.control")(
    function* (threadId, action) {
      const command = { ...action, id: NodeCrypto.randomUUID() };
      const answer = yield* Deferred.make<CameraReport, LiveCameraControlFailed>();
      const issue = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const issued = State.issueCommand(settled(threadId, now), command, now);
        if (typeof issued === "string") {
          return yield* new LiveCameraControlFailed({ reason: issued });
        }
        cameras.set(threadId, issued);
        answers.set(command.id, answer);
      }).pipe(lock.withPermits(1));
      const withdraw = Effect.sync(() => {
        const camera = cameras.get(threadId);
        if (camera) cameras.set(threadId, State.clearCommand(camera, command.id));
        answers.delete(command.id);
      });
      // 看它取没取走和收回要在同一把锁里，否则手机可能正好在中间取走。
      const withdrawUnlessSent = Effect.suspend(() => {
        const pending = cameras.get(threadId)?.live?.command;
        const sent = pending?.sent === true && pending.command.id === command.id;
        return sent ? Effect.succeed(true) : Effect.as(withdraw, false);
      }).pipe(lock.withPermits(1));

      return yield* Effect.gen(function* () {
        yield* issue;
        const quick = yield* Deferred.await(answer).pipe(Effect.timeoutOption(PICKUP_TIMEOUT));
        if (Option.isSome(quick)) return quick.value;
        const sent = yield* withdrawUnlessSent;
        if (!sent) return yield* new LiveCameraControlFailed({ reason: "no-pickup" });
        const slow = yield* Deferred.await(answer).pipe(Effect.timeoutOption(EXECUTE_TIMEOUT));
        if (Option.isSome(slow)) return slow.value;
        return yield* new LiveCameraControlFailed({ reason: "unconfirmed" });
      }).pipe(Effect.ensuring(withdraw.pipe(lock.withPermits(1))));
    },
  );

  const reportCommand: LiveCamera["Service"]["reportCommand"] = Effect.fn(
    "LiveCamera.reportCommand",
  )(function* (threadId, sessionId, commandId, report) {
    const now = yield* Clock.currentTimeMillis;
    const camera = settled(threadId, now);
    const answer = answers.get(commandId);
    if (!answer || !State.isExecuting(camera, sessionId, commandId)) {
      return yield* new LiveCameraCommandExpired();
    }
    cameras.set(threadId, State.clearCommand(camera, commandId));
    yield* "error" in report
      ? Deferred.fail(answer, new LiveCameraControlFailed({ reason: report.error }))
      : Deferred.succeed(answer, report);
  }, lock.withPermits(1));

  const look: LiveCamera["Service"]["look"] = Effect.fn("LiveCamera.look")(function* (
    threadId,
    seconds = 0,
  ) {
    const startedAt = yield* Clock.currentTimeMillis;
    const camera = settled(threadId, startedAt);
    const seen: Array<State.LiveFrame> = camera.live?.frame ? [camera.live.frame] : [];
    const view = (frame: State.LiveFrame) => void seen.push(frame);
    const watching = viewers.get(threadId) ?? new Set();
    viewers.set(threadId, watching.add(view));
    yield* Effect.gen(function* () {
      for (let second = 0; second < seconds; second++) {
        // 镜头关掉或断线就不再等下去，已经看到的照样返回。
        if (!settled(threadId, yield* Clock.currentTimeMillis).live?.frame) return;
        yield* Effect.sleep("1 second");
      }
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          watching.delete(view);
          if (watching.size === 0) viewers.delete(threadId);
        }),
      ),
    );
    const first = seen[0]?.capturedAt ?? 0;
    const frames = seen.map((frame) => ({ ...frame, atMs: Math.max(0, frame.capturedAt - first) }));
    const times = State.sampleOffsets(
      frames.map(({ atMs }) => atMs),
      {},
    );
    const now = yield* Clock.currentTimeMillis;
    return {
      connected: State.isConnected(settled(threadId, now), now),
      frames: times.flatMap((atMs) => frames.find((frame) => frame.atMs === atMs) ?? []),
    };
  });

  const readVideo = Effect.fnUntraced(function* (threadId: ThreadId, recordingId: string) {
    const directory = recordingDirectory(threadId, recordingId);
    const video = yield* Effect.tryPromise({
      try: () => Video.readAgentVideo(directory),
      catch: toStorageError,
    });
    if (video === null) return null;
    const now = yield* Clock.currentTimeMillis;
    // 已经收到过一块，说明录完了，哪怕停止请求没送到。
    const recording =
      video.status === "uploading" &&
      video.receivedBytes === 0 &&
      State.isRecording(settled(threadId, now), recordingId, now);
    return recording ? { ...video, status: "recording" as const } : video;
  });

  const saveVideo: LiveCamera["Service"]["saveVideo"] = Effect.fn("LiveCamera.saveVideo")(
    function* (threadId, recordingId, chunk) {
      const now = yield* Clock.currentTimeMillis;
      const age = Math.abs(now - Number.parseInt(recordingId, 10));
      if (!RECORDING_DIRECTORY.test(recordingId) || age > RETENTION_MS) {
        return yield* new LiveCameraRecordingExpired();
      }
      return yield* Effect.tryPromise({
        try: () => Video.saveVideoChunk(recordingDirectory(threadId, recordingId), chunk),
        catch: toStorageError,
      });
    },
    lock.withPermits(1),
  );

  const awaitVideo: LiveCamera["Service"]["awaitVideo"] = Effect.fn("LiveCamera.awaitVideo")(
    function* (threadId, recordingId, timeout) {
      const read = readVideo(threadId, recordingId).pipe(lock.withPermits(1));
      const settledVideo = Effect.gen(function* () {
        while (true) {
          const video = yield* read;
          if (video?.status !== "recording" && video?.status !== "uploading") return video;
          yield* Effect.sleep(VIDEO_POLL);
        }
      });
      const arrived = yield* settledVideo.pipe(Effect.timeoutOption(timeout));
      return Option.isSome(arrived) ? arrived.value : yield* read;
    },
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
      recording: State.isRecording(settled(threadId, now), recordingId, now),
      video: yield* readVideo(threadId, recordingId),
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
    Effect.catch((error) => Effect.logWarning("实时摄像头过期录制清理失败", { cause: error })),
    Effect.repeat(Schedule.spaced("1 hour")),
    Effect.forkScoped,
  );

  return LiveCamera.of({
    putFrame,
    startRecording,
    stopRecording,
    stop,
    control,
    reportCommand,
    look,
    saveVideo,
    awaitVideo,
    clip,
    removeExpired,
  });
});

export const layer = Layer.effect(LiveCamera, make);
