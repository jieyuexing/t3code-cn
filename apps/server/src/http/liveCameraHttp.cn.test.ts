// oxlint-disable effecttsgo/node-builtin-import -- 在隔离临时目录里建符号链接，验证清理不越界。
// oxlint-disable effecttsgo/global-fetch-in-effect -- 要走真实 HTTP 服务端收发二进制请求体。
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as TestClock from "effect/testing/TestClock";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as LiveCamera from "../liveCamera/LiveCamera.cn.ts";
import * as State from "../liveCamera/liveCameraState.cn.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../mcp/McpToolAccess.testkit.ts";
import * as ToolFailures from "../mcp/ToolFailures.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { liveCameraRouteLayer } from "./liveCameraHttp.cn.ts";

const START = 1_800_000_000_000;
const PHONE = "11111111-1111-4111-8111-111111111111";
const NEXT_PHONE = "22222222-2222-4222-8222-222222222222";
const THREAD = "thread:camera";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** 只含帧头的最小 JPEG；tag 放在注释段里区分各帧。 */
const jpeg = (width: number, height: number, tag = 0) =>
  // prettier-ignore
  Uint8Array.of(
    0xff, 0xd8,
    0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0,
    0xff, 0xfe, 0, 3, tag,
    0xff, 0xd9,
  );

/** 让下一次打开收到一半的视频停住，像慢盘那样；`release` 之后才接着写。 */
const slowDisk = () => {
  const disk = NodeModule.createRequire(import.meta.url)("node:fs/promises") as {
    open: typeof NodeFSP.open;
  };
  const { open } = disk;
  const entered = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<void>();
  const restore = () => {
    disk.open = open;
    NodeModule.syncBuiltinESMExports();
  };
  disk.open = async (...args) => {
    if (!String(args[0]).endsWith("recording.mp4.part")) return open(...args);
    restore();
    entered.resolve();
    await resumed.promise;
    return open(...args);
  };
  NodeModule.syncBuiltinESMExports();
  return {
    entered: Effect.promise(() => entered.promise),
    release: () => {
      restore();
      resumed.resolve();
    },
  };
};

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const layerAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
);

/**
 * 和 server.ts 一样：路由与工具在同一个 HttpRouter.serve 里各自 provide LiveCamera.layer，
 * 靠记忆化拿到同一个实例。
 */
const layerUnderTest = HttpRouter.serve(
  Layer.mergeAll(
    liveCameraRouteLayer.pipe(Layer.provide(LiveCamera.layer)),
    McpHttpServer.layerLiveCameraToolkit.pipe(
      Layer.provideMerge(McpServer.McpServer.layer),
      Layer.provide(ToolFailures.layer),
      Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
    ),
    LiveCamera.layer,
  ),
  { disableListenLog: true, disableLogger: true },
).pipe(
  Layer.provideMerge(NodeHttpServer.layerTest),
  Layer.provideMerge(layerAuth),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-live-camera-test-" })),
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(NodeCrypto.layer),
);

const setup = Effect.gen(function* () {
  yield* TestClock.setTime(START);
  const services = yield* Layer.build(layerUnderTest);
  const auth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
  const camera = Context.get(services, LiveCamera.LiveCamera);
  const mcp = Context.get(services, McpServer.McpServer);
  const config = Context.get(services, ServerConfig.ServerConfig);
  const origin = HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address);
  const { token } = yield* auth.issueSession();
  const readOnly = yield* auth.issueSession({ scopes: [AuthFilesystemReadScope] });

  const send = (
    method: "PUT" | "POST",
    subpath: string,
    options: {
      readonly threadId?: string;
      readonly sessionId?: string;
      readonly recordingId?: string;
      readonly query?: Record<string, string>;
      readonly token?: string | null;
      readonly body?: Uint8Array;
      readonly headers?: Record<string, string>;
    } = {},
  ) =>
    Effect.promise(async (signal) => {
      const query = new URLSearchParams({
        threadId: options.threadId ?? THREAD,
        sessionId: options.sessionId ?? PHONE,
        ...(options.recordingId === undefined ? {} : { recordingId: options.recordingId }),
        ...options.query,
      });
      const bearer = options.token === undefined ? token : options.token;
      const response = await fetch(`${origin}/api/cn/live-camera${subpath}?${query.toString()}`, {
        method,
        headers: {
          ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }),
          ...options.headers,
        },
        ...(options.body === undefined ? {} : { body: Buffer.from(options.body) }),
        signal,
      });
      const text = await response.text();
      return { status: response.status, body: text === "" ? null : JSON.parse(text) };
    });

  const putFrame = (
    body: Uint8Array,
    options: Parameters<typeof send>[2] & { readonly capturedAt?: string } = {},
  ) =>
    send("PUT", "/frame", {
      ...options,
      body,
      headers: {
        "content-type": "image/jpeg",
        "x-captured-at": options.capturedAt ?? String(START),
        ...(options.recordingId === undefined ? {} : { "x-recording-id": options.recordingId }),
        ...options.headers,
      },
    });

  const callTool = (name: string, args: Record<string, unknown> = {}, threadId = THREAD) =>
    mcp.callTool({ name, arguments: args }).pipe(
      Effect.provideService(McpSchema.McpServerClient, client),
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment-camera-test"),
        requestNamespace: "provider-session-camera-test",
        thread: {
          threadId: ThreadId.make(threadId),
          providerSessionId: "provider-session-camera-test",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set<McpInvocationContext.McpCapability>(),
        issuedAt: 1,
      }),
      Effect.map((result) => ({
        isError: result.isError === true,
        text: result.content.flatMap((block) => (block.type === "text" ? [block.text] : [])),
        images: result.content.flatMap((block) =>
          block.type === "image" ? [{ mimeType: block.mimeType, data: [...block.data] }] : [],
        ),
        structured: result.structuredContent as any,
      })),
    );

  /** 不带画面的心跳。 */
  const beat = (recordingId?: string) =>
    send("PUT", "/frame", {
      headers: {
        "x-no-frame": "1",
        ...(recordingId === undefined ? {} : { "x-recording-id": recordingId }),
      },
    });

  /** Agent 发出指令，返回还在等的调用；排队后手机才来取。 */
  const control = Effect.fnUntraced(function* (args: Record<string, unknown>, threadId = THREAD) {
    const call = yield* callTool("camera_control", args, threadId).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    return Fiber.join(call);
  });

  const report = (commandId: string, result: Record<string, unknown>, sessionId = PHONE) =>
    send("POST", "/command", {
      sessionId,
      query: { commandId },
      body: new TextEncoder().encode(JSON.stringify(result)),
    });

  const saveVideo = (
    recordingId: string,
    bytes: Uint8Array,
    query: { offset: number; totalBytes: number; problem?: string },
  ) =>
    send("PUT", "/recording/video", {
      recordingId,
      query: Object.fromEntries(Object.entries(query).map(([key, value]) => [key, `${value}`])),
      body: bytes,
    });

  /** Agent 让手机开录，电脑已经批准，手机还没回报。 */
  const approve = Effect.gen(function* () {
    const starting = yield* control({ action: "start_recording" });
    const { id } = (yield* putFrame(jpeg(64, 48))).body.command;
    const started = yield* send("POST", "/recording/start", { query: { commandId: id } });
    return { starting, id: id as string, recordingId: started.body.recordingId as string };
  });

  /** Agent 开录并得到确认，返回这一段的编号。 */
  const record = Effect.gen(function* () {
    const { starting, id, recordingId } = yield* approve;
    yield* report(id, { ...READY, recordingId });
    yield* starting;
    return recordingId;
  });

  const path = Context.get(services, Path.Path);
  const fs = Context.get(services, FileSystem.FileSystem);
  const recordingsRoot = path.join(config.stateDir, "live-camera");

  return {
    send,
    putFrame,
    callTool,
    beat,
    control,
    report,
    saveVideo,
    approve,
    record,
    camera,
    config,
    path,
    fs,
    recordingsRoot,
    readOnlyToken: readOnly.token,
  };
});

const READY = { facing: "back", zoom: 1, minZoom: 1, maxZoom: 8, torch: false };

const frameTimes = (result: { readonly structured: any }): ReadonlyArray<number> =>
  result.structured.frames.map((frame: { atMs: number }) => frame.atMs);

describe("liveCameraHttp", () => {
  it.effect("rejects missing auth, missing scope and frames that are not small JPEGs", () =>
    Effect.gen(function* () {
      const { send, putFrame, callTool, readOnlyToken } = yield* setup;

      for (const subpath of ["/recording/start", "/recording/stop", "/stop"]) {
        expect((yield* send("POST", subpath, { token: null })).status).toBe(401);
      }
      expect((yield* putFrame(jpeg(64, 48), { token: null })).status).toBe(401);
      expect((yield* putFrame(jpeg(64, 48), { token: readOnlyToken })).status).toBe(403);

      const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
      expect((yield* putFrame(png)).status).toBe(415);
      expect(
        (yield* putFrame(jpeg(64, 48), { headers: { "content-type": "image/png" } })).status,
      ).toBe(415);
      expect((yield* putFrame(jpeg(1281, 720))).status).toBe(413);
      const oversize = new Uint8Array(1024 * 1024 + 1);
      oversize.set(jpeg(64, 48));
      expect((yield* putFrame(oversize)).status).toBe(413);
      expect((yield* putFrame(jpeg(64, 48), { capturedAt: "soon" })).status).toBe(400);
      expect((yield* putFrame(jpeg(64, 48), { sessionId: "not-a-uuid" })).status).toBe(400);

      // 被拒的请求不能开出实况。
      expect((yield* callTool("camera_look")).isError).toBe(true);
      expect((yield* putFrame(jpeg(1280, 720))).status).toBe(204);
    }),
  );

  it.effect("shows only the calling thread's live frame and drops it after 10 seconds", () =>
    Effect.gen(function* () {
      const { send, putFrame, callTool, fs, recordingsRoot } = yield* setup;
      const frame = jpeg(640, 480, 7);
      expect((yield* putFrame(frame, { capturedAt: String(START - 250) })).status).toBe(204);

      const seen = yield* callTool("camera_look");
      expect(seen.isError).toBe(false);
      expect(seen.images).toEqual([{ mimeType: "image/jpeg", data: [...frame] }]);
      expect(seen.structured).toEqual({
        frames: [{ capturedAt: "2027-01-15T07:59:59.750Z", atMs: 0, width: 640, height: 480 }],
      });

      const other = yield* callTool("camera_look", {}, "thread:other");
      expect(other.isError).toBe(true);
      expect(other.images).toEqual([]);
      expect(other.text.join()).toContain("手机没有打开实时摄像头");

      // 没在录制时画面只在内存里。
      expect(yield* fs.exists(recordingsRoot)).toBe(false);

      yield* TestClock.adjust("9999 millis");
      expect((yield* callTool("camera_look")).isError).toBe(false);
      yield* TestClock.adjust("1 millis");
      const stale = yield* callTool("camera_look");
      expect(stale.isError).toBe(true);
      expect(stale.images).toEqual([]);
      expect(stale.text.join()).toContain("手机没有打开实时摄像头");

      // 同一手机断流后恢复，仍是原实况。
      expect((yield* putFrame(frame)).status).toBe(204);
      expect((yield* send("POST", "/stop")).status).toBe(204);
      expect((yield* callTool("camera_look")).isError).toBe(true);
      expect((yield* putFrame(frame)).status).toBe(409);
    }),
  );

  it.effect("lets a new phone session take over and answers 409 to the old one", () =>
    Effect.gen(function* () {
      const { send, putFrame, callTool } = yield* setup;
      yield* putFrame(jpeg(64, 48, 1));
      const { recordingId } = (yield* send("POST", "/recording/start")).body;
      yield* TestClock.adjust("1 second");
      yield* putFrame(jpeg(64, 48, 2), { recordingId });

      expect((yield* putFrame(jpeg(64, 48, 3), { sessionId: NEXT_PHONE })).status).toBe(204);
      for (const subpath of ["/recording/start", "/recording/stop", "/stop"]) {
        expect((yield* send("POST", subpath, { recordingId })).status).toBe(409);
      }
      expect((yield* putFrame(jpeg(64, 48, 4))).status).toBe(409);
      expect((yield* callTool("camera_look")).images[0]?.data).toEqual([...jpeg(64, 48, 3)]);
      expect(
        (yield* send("POST", "/recording/stop", { sessionId: NEXT_PHONE, recordingId })).status,
      ).toBe(404);
      // 接管时旧录制收尾并保留。
      const clip = yield* callTool("camera_recording");
      expect(clip.structured).toMatchObject({
        recordingId,
        recording: false,
        frameCount: 1,
      });
    }),
  );

  it.effect("records only while asked, caps at 600 seconds and samples 8 frames", () =>
    Effect.gen(function* () {
      const { send, putFrame, callTool } = yield* setup;
      yield* putFrame(jpeg(64, 48, 99));
      const started = yield* send("POST", "/recording/start");
      expect(started.body).toEqual({ recordingId: expect.any(String), maxSeconds: 600 });
      const { recordingId } = started.body;
      // 每 9 秒一帧，最后一帧落在 612 秒。
      for (let index = 1; index <= 68; index++) {
        yield* TestClock.adjust("9 seconds");
        expect((yield* putFrame(jpeg(64, 48, index), { recordingId })).status).toBe(204);
      }
      const stopped = yield* send("POST", "/recording/stop", { recordingId });
      expect(stopped).toEqual({
        status: 200,
        body: { recordingId: started.body.recordingId, frameCount: 66, durationMs: 600_000 },
      });

      const clip = yield* callTool("camera_recording");
      expect(clip.structured).toMatchObject({
        recording: false,
        frameCount: 66,
        durationMs: 594_000,
      });
      expect(frameTimes(clip)).toEqual([
        9000, 90_000, 180_000, 261_000, 342_000, 423_000, 513_000, 594_000,
      ]);
      // 每张图按时间标注，内容就是那一刻传的帧。
      expect(clip.images.map((image) => image.data[19])).toEqual([1, 10, 20, 29, 38, 47, 57, 66]);
      expect(clip.text.slice(1, 3)).toEqual(["+9.0s", "+90.0s"]);

      const window = yield* callTool("camera_recording", {
        recordingId: started.body.recordingId,
        fromMs: 18_000,
        toMs: 45_000,
      });
      expect(frameTimes(window)).toEqual([18_000, 27_000, 36_000, 45_000]);

      const foreign = yield* callTool(
        "camera_recording",
        { recordingId: started.body.recordingId },
        "thread:other",
      );
      expect(foreign.isError).toBe(true);
      expect(foreign.images).toEqual([]);
      expect((yield* callTool("camera_recording", { recordingId: "../.." })).isError).toBe(true);
    }),
  );

  it.effect("finalizes an interrupted recording and keeps what was recorded", () =>
    Effect.gen(function* () {
      const { send, putFrame, callTool } = yield* setup;
      yield* putFrame(jpeg(64, 48));
      const { recordingId } = (yield* send("POST", "/recording/start")).body;
      yield* TestClock.adjust("2 seconds");
      yield* putFrame(jpeg(64, 48, 1), { recordingId });
      yield* TestClock.adjust("30 seconds");
      // 恢复后的画面不再写进已收尾的录制。
      expect((yield* putFrame(jpeg(64, 48, 2), { recordingId })).status).toBe(204);
      expect((yield* send("POST", "/recording/stop", { recordingId })).body).toEqual({
        recordingId,
        frameCount: 1,
        durationMs: 2000,
      });
      expect((yield* callTool("camera_recording")).structured.frameCount).toBe(1);
    }),
  );

  it.effect("saves only frames that claim the running recording", () =>
    Effect.gen(function* () {
      const { send, putFrame, callTool, fs, path, recordingsRoot } = yield* setup;
      yield* putFrame(jpeg(64, 48));
      const first = (yield* send("POST", "/recording/start")).body;
      yield* TestClock.adjust("1 second");
      yield* putFrame(jpeg(64, 48, 1), first);

      // 手机已停录，但停止请求没送到；实况照常更新，那一段不再增加。
      for (let tag = 2; tag <= 13; tag++) {
        yield* TestClock.adjust("1 second");
        expect((yield* putFrame(jpeg(64, 48, tag))).status).toBe(204);
      }
      expect((yield* callTool("camera_look")).images[0]?.data[19]).toBe(13);
      const [threadDirectory] = yield* fs.readDirectory(recordingsRoot);
      const saved = (recordingId: string) =>
        fs.readDirectory(path.join(recordingsRoot, threadDirectory!, recordingId));
      expect(yield* saved(first.recordingId)).toEqual(["1000.jpg"]);
      // 没有画面认领满 10 秒，这一段已自己收尾。
      expect((yield* callTool("camera_recording")).structured).toMatchObject({
        recording: false,
        frameCount: 1,
      });

      const second = (yield* send("POST", "/recording/start")).body;
      yield* TestClock.adjust("1 second");
      const third = (yield* send("POST", "/recording/start")).body;
      expect(new Set([first, second, third].map((body) => body.recordingId)).size).toBe(3);
      yield* TestClock.adjust("1 second");
      yield* putFrame(jpeg(64, 48, 14), third);
      yield* putFrame(jpeg(64, 48, 15), second);

      // 前两段迟到的停止各回自己的结果，不影响正在录的第三段。
      expect((yield* send("POST", "/recording/stop", first)).body).toEqual({
        recordingId: first.recordingId,
        frameCount: 1,
        durationMs: 1000,
      });
      expect((yield* send("POST", "/recording/stop", second)).body).toEqual({
        recordingId: second.recordingId,
        frameCount: 0,
        durationMs: 1000,
      });
      expect((yield* callTool("camera_recording")).structured.recording).toBe(true);
      yield* putFrame(jpeg(64, 48, 16), third);
      const stopped = yield* send("POST", "/recording/stop", third);
      expect(stopped.body).toMatchObject({ recordingId: third.recordingId, frameCount: 2 });
      expect(yield* send("POST", "/recording/stop", third)).toEqual(stopped);
      expect(yield* saved(second.recordingId)).toEqual([]);
      expect(yield* saved(first.recordingId)).toEqual(["1000.jpg"]);

      expect((yield* send("POST", "/recording/stop")).status).toBe(400);
      expect((yield* send("POST", "/recording/stop", { recordingId: "1-00000000" })).status).toBe(
        404,
      );
    }),
  );

  it("lets go of a dropped phone's last frame", () => {
    const frame = { jpeg: jpeg(64, 48), width: 64, height: 48, capturedAt: START };
    const cameras = new Map([
      ["quiet", State.acceptFrame(State.emptyCamera, PHONE, null, frame, START)!.camera],
    ]);
    expect(State.settleIn(cameras, "quiet", START + 9_999).live?.frame).toBe(frame);
    State.settleIn(cameras, "quiet", START + 10_000);
    expect(cameras.get("quiet")?.live?.frame).toBe(null);
    expect(cameras.get("quiet")?.live?.sessionId).toBe(PHONE);

    State.settleIn(cameras, "never-opened", START);
    expect(cameras.size).toBe(1);
  });

  it.effect("still refuses a replaced phone after hours without a camera", () =>
    Effect.gen(function* () {
      const { send, putFrame, camera } = yield* setup;
      yield* putFrame(jpeg(64, 48));
      yield* putFrame(jpeg(64, 48, 1), { sessionId: NEXT_PHONE });
      yield* send("POST", "/stop", { sessionId: NEXT_PHONE });
      yield* TestClock.adjust("2 hours");
      yield* camera.removeExpired;
      expect((yield* putFrame(jpeg(64, 48, 2))).status).toBe(409);
      expect((yield* putFrame(jpeg(64, 48, 3), { sessionId: NEXT_PHONE })).status).toBe(409);
    }),
  );

  it.effect("says the latest recording is empty instead of showing an older one", () =>
    Effect.gen(function* () {
      const { send, putFrame, callTool } = yield* setup;
      yield* putFrame(jpeg(64, 48));
      const older = yield* send("POST", "/recording/start");
      yield* TestClock.adjust("1 second");
      yield* putFrame(jpeg(64, 48, 1), older.body);
      yield* send("POST", "/recording/stop", older.body);
      yield* TestClock.adjust("1 second");
      const empty = yield* send("POST", "/recording/start");
      yield* send("POST", "/recording/stop", empty.body);

      const latest = yield* callTool("camera_recording");
      expect(latest.isError).toBe(true);
      expect(latest.images).toEqual([]);
      expect(latest.text.join()).toContain(empty.body.recordingId);
      expect(latest.text.join()).toContain("no frames");
      const named = yield* callTool("camera_recording", { recordingId: older.body.recordingId });
      expect(named.images.length).toBe(1);
    }),
  );

  it.effect("watches for a while and returns up to 8 frames in order", () =>
    Effect.gen(function* () {
      const { send, putFrame, callTool } = yield* setup;
      const watch = Effect.fnUntraced(function* (seconds: number, threadId = THREAD) {
        const call = yield* callTool("camera_look", { seconds }, threadId).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        return Fiber.join(call);
      });
      const second = Effect.fnUntraced(function* (tag: number, threadId = THREAD) {
        yield* TestClock.adjust("1 second");
        yield* putFrame(jpeg(64, 48, tag), { threadId, capturedAt: String(START + tag * 1000) });
      });
      yield* putFrame(jpeg(64, 48, 0));
      const long = yield* watch(20);
      for (let tag = 1; tag <= 19; tag++) yield* second(tag);
      yield* putFrame(jpeg(64, 48, 99), { threadId: "thread:other" });
      yield* TestClock.adjust("1 second");
      const seen = yield* long;
      expect(seen.images.map((image) => image.data[19])).toEqual([0, 3, 5, 8, 11, 14, 16, 19]);
      expect(frameTimes(seen).at(-1)).toBe(19_000);

      // 看到一半手机关掉，已经看到的马上返回，不等满。
      const cut = yield* watch(20);
      yield* second(20);
      yield* send("POST", "/stop");
      yield* TestClock.adjust("1 second");
      expect((yield* cut).images.map((image) => image.data[19])).toEqual([19, 20]);
      expect((yield* callTool("camera_look", { seconds: 21 })).isError).toBe(true);
    }),
  );

  it.effect("runs a command once, on the phone that is live, and returns what it really did", () =>
    Effect.gen(function* () {
      const { putFrame, control, report, callTool } = yield* setup;
      expect((yield* yield* control({ action: "flip" })).text.join()).toContain(
        "手机没有打开实时摄像头",
      );
      yield* putFrame(jpeg(64, 48));
      const zooming = yield* control({ action: "zoom", zoom: 99 });
      const busy = yield* yield* control({ action: "flip" });
      expect(busy.text.join()).toContain("one action at a time");

      const { status, body } = yield* putFrame(jpeg(64, 48, 1));
      expect({ status, body }).toEqual({
        status: 200,
        body: { command: { id: expect.any(String), action: "zoom", zoom: 99 } },
      });
      const { id } = body.command;
      // 只派发一次；别的手机和别的编号回报不了。
      expect((yield* putFrame(jpeg(64, 48, 2))).status).toBe(204);
      expect((yield* report(id, READY, NEXT_PHONE)).status).toBe(410);
      expect((yield* report("other", READY)).status).toBe(410);
      expect((yield* report(id, { zoom: 8 })).status).toBe(400);
      expect((yield* report(id, { ...READY, zoom: 8 })).status).toBe(204);
      const done = yield* zooming;
      expect(done.isError).toBe(false);
      expect(done.structured).toEqual({ ...READY, zoom: 8 });
      expect((yield* report(id, READY)).status).toBe(410);

      const lit = yield* control({ action: "torch", on: true });
      const torch = (yield* putFrame(jpeg(64, 48, 3))).body.command;
      yield* report(torch.id, { error: "no-torch" });
      expect((yield* lit).text.join()).toContain("has no light");

      expect((yield* callTool("camera_control", { action: "zoom" })).isError).toBe(true);
      expect((yield* callTool("camera_control", { action: "torch" })).isError).toBe(true);
      expect((yield* putFrame(jpeg(64, 48, 4))).status).toBe(204);
    }),
  );

  it.effect("never hands out a command after the agent was told it failed", () =>
    Effect.gen(function* () {
      const { send, putFrame, control, report } = yield* setup;
      yield* putFrame(jpeg(64, 48));
      // 手机断线没来取：收回，恢复后也取不到。
      const lost = yield* control({ action: "start_recording" });
      yield* TestClock.adjust("5 seconds");
      expect((yield* lost).text.join()).toContain("will not run later");
      expect((yield* putFrame(jpeg(64, 48, 1))).status).toBe(204);

      // 取走后没回报：超时，迟到的开录和回报都不认。
      const slow = yield* control({ action: "start_recording" });
      const { id } = (yield* putFrame(jpeg(64, 48, 2))).body.command;
      yield* TestClock.adjust("5 seconds");
      yield* putFrame(jpeg(64, 48, 3));
      yield* TestClock.adjust("15 seconds");
      expect((yield* slow).text.join()).toContain("may or may not have happened");
      yield* putFrame(jpeg(64, 48, 4));
      expect((yield* send("POST", "/recording/start", { query: { commandId: id } })).status).toBe(
        410,
      );
      expect((yield* report(id, READY)).status).toBe(410);

      // 关掉或换手机：当场失败，不等超时，也不会转给新手机。
      const replaced = yield* control({ action: "flip" });
      expect((yield* putFrame(jpeg(64, 48, 5), { sessionId: NEXT_PHONE })).status).toBe(204);
      expect((yield* replaced).text.join()).toContain("another phone");
      const closed = yield* control({ action: "flip" });
      yield* send("POST", "/stop", { sessionId: NEXT_PHONE });
      expect((yield* closed).text.join()).toContain("closed on the phone");
    }),
  );

  it.effect("records for the agent and hands back the finished file", () =>
    Effect.gen(function* () {
      const { send, putFrame, control, report, saveVideo, callTool, beat, fs } = yield* setup;
      yield* putFrame(jpeg(64, 48));
      const starting = yield* control({ action: "start_recording", maxSeconds: 30 });
      const start = (yield* putFrame(jpeg(64, 48, 1))).body.command;
      expect(start).toMatchObject({ action: "start_recording", maxSeconds: 30 });
      const { recordingId } = (yield* send("POST", "/recording/start", {
        query: { commandId: start.id },
      })).body;
      yield* report(start.id, { ...READY, recordingId, maxSeconds: 30 });
      expect((yield* starting).structured).toMatchObject({ recordingId, maxSeconds: 30 });

      // 开不了三路的手机只发心跳：这一段仍算录制中，指令照样取得到。
      for (let beats = 0; beats < 15; beats++) {
        yield* TestClock.adjust("1 second");
        expect((yield* beat(recordingId)).status).toBe(204);
      }
      expect((yield* callTool("camera_look")).text.join()).toContain("while it is recording");
      expect((yield* callTool("camera_recording")).structured).toMatchObject({
        recording: true,
        frameCount: 0,
        video: { status: "recording" },
      });
      const stopping = yield* control({ action: "stop_recording" });
      const stop = (yield* beat(recordingId)).body.command;
      // 全程靠心跳撑着，没有中途被当成停了。
      expect((yield* send("POST", "/recording/stop", { recordingId })).body.durationMs).toBe(
        15_000,
      );
      yield* report(stop.id, { ...READY, recordingId });

      const video = Uint8Array.from({ length: 10 }, (_, index) => index);
      const part = (from: number, to: number) =>
        saveVideo(recordingId, video.subarray(from, to), { offset: from, totalBytes: 10 });
      expect((yield* part(0, 4)).body).toEqual({ receivedBytes: 4, complete: false });
      // 重复的旧块和跳过去的块都不写，按返回的位置接着传。
      expect((yield* part(0, 4)).body).toEqual({ receivedBytes: 4, complete: false });
      expect((yield* part(8, 10)).body).toEqual({ receivedBytes: 4, complete: false });
      expect((yield* callTool("camera_recording")).structured.video.status).toBe("uploading");
      expect((yield* part(4, 10)).body).toEqual({ receivedBytes: 10, complete: true });
      expect((yield* part(4, 10)).body).toEqual({ receivedBytes: 10, complete: true });

      yield* TestClock.adjust("1 second");
      const stopped = (yield* stopping).structured;
      expect(stopped.video).toEqual({
        status: "ready",
        path: expect.stringContaining(recordingId),
        sizeBytes: 10,
      });
      expect([...(yield* fs.readFile(stopped.video.path))]).toEqual([...video]);
      expect((yield* callTool("camera_recording")).structured.video).toEqual(stopped.video);
      expect((yield* callTool("camera_recording", {}, "thread:other")).isError).toBe(true);
    }),
  );

  it.effect("says a video is still on its way, and takes it after the live camera is gone", () =>
    Effect.gen(function* () {
      const { send, putFrame, control, report, record, saveVideo, callTool } = yield* setup;
      yield* putFrame(jpeg(64, 48));
      const recordingId = yield* record;
      const stopping = yield* control({ action: "stop_recording" });
      yield* report((yield* putFrame(jpeg(64, 48, 2))).body.command.id, { ...READY, recordingId });
      yield* TestClock.adjust("30 seconds");
      const waiting = (yield* stopping).structured.video;
      expect(waiting.status).toBe("uploading");
      expect(waiting.path).toBeUndefined();

      yield* send("POST", "/stop");
      const bytes = Uint8Array.of(1, 2, 3);
      const done = yield* saveVideo(recordingId, bytes, {
        offset: 0,
        totalBytes: 3,
        problem: "recording-silent",
      });
      expect(done.body.complete).toBe(true);
      expect((yield* callTool("camera_recording")).structured.video).toMatchObject({
        status: "ready",
        note: expect.stringContaining("no sound"),
      });

      yield* TestClock.adjust("1 second");
      yield* putFrame(jpeg(64, 48), { sessionId: NEXT_PHONE });
      const failed = `${START + 60_000}-00000000`;
      yield* saveVideo(failed, new Uint8Array(), {
        offset: 0,
        totalBytes: 0,
        problem: "recording-failed",
      });
      const result = yield* callTool("camera_recording", { recordingId: failed });
      expect(result.structured.video.status).toBe("failed");

      const query = { offset: 0, totalBytes: 3 };
      expect(yield* saveVideo("../../etc", bytes, query)).toMatchObject({
        status: 400,
        body: { code: "bad_recording" },
      });
      expect((yield* saveVideo(recordingId, bytes, { offset: 1, totalBytes: 3 })).status).toBe(400);
      expect(
        (yield* saveVideo(recordingId, new Uint8Array(), { offset: 0, totalBytes: 0 })).status,
      ).toBe(400);
    }),
  );

  it.effect("finishes writing a cancelled chunk before it takes the retry", () =>
    Effect.gen(function* () {
      const { send, putFrame, record, saveVideo, callTool, fs } = yield* setup;
      const video = Uint8Array.from({ length: 12 }, (_, index) => index + 1);
      yield* putFrame(jpeg(64, 48));
      // 第一块和最后一块各取消一次。
      for (const cancelled of [0, 8]) {
        const recordingId = yield* record;
        yield* send("POST", "/recording/stop", { recordingId });
        const put = (offset: number) =>
          saveVideo(recordingId, video.subarray(offset, offset + 4), { offset, totalBytes: 12 });
        for (let offset = 0; offset < cancelled; offset += 4) yield* put(offset);

        const disk = slowDisk();
        yield* Effect.addFinalizer(() => Effect.sync(disk.release));
        const first = yield* put(cancelled).pipe(Effect.forkChild({ startImmediately: true }));
        yield* disk.entered;
        yield* Fiber.interrupt(first);
        const retry = yield* put(cancelled).pipe(Effect.forkChild({ startImmediately: true }));
        // 来回几次别的请求，给电脑留出察觉取消、让重试抢先写的时间。
        for (let round = 0; round < 20; round++) yield* send("POST", "/stop", { token: null });
        disk.release();
        let answer = (yield* Fiber.join(retry)).body;
        while (!answer.complete) answer = (yield* put(answer.receivedBytes)).body;

        const saved = (yield* callTool("camera_recording", { recordingId })).structured.video;
        expect(saved.status).toBe("ready");
        expect([...(yield* fs.readFile(saved.path))]).toEqual([...video]);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("returns what the phone reported even when the wait runs out at that moment", () =>
    Effect.gen(function* () {
      const { putFrame, approve, saveVideo, camera } = yield* setup;
      yield* putFrame(jpeg(64, 48));
      const { starting, id, recordingId } = yield* approve;
      yield* TestClock.adjust("4900 millis");
      const disk = slowDisk();
      yield* Effect.addFinalizer(() => Effect.sync(disk.release));
      const blocking = yield* saveVideo(`${START}-11221122`, Uint8Array.of(1), {
        offset: 0,
        totalBytes: 3,
      }).pipe(Effect.forkChild({ startImmediately: true }));
      yield* disk.entered;
      // 回报先排队等锁，超时检查后排队。
      const reported = yield* camera
        .reportCommand(ThreadId.make(THREAD), PHONE, id, {
          ...READY,
          facing: "back",
          recordingId,
        })
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("200 millis");
      disk.release();
      yield* Fiber.join(blocking);
      yield* Fiber.join(reported);
      expect((yield* starting).structured).toMatchObject({ recordingId });
    }).pipe(Effect.scoped),
  );

  it.effect("does not queue a recording behind one the user is making", () =>
    Effect.gen(function* () {
      const { send, putFrame, control, record } = yield* setup;
      yield* putFrame(jpeg(64, 48));
      // 还没被取走的开录，用户自己先点了就撤掉。
      const waiting = yield* control({ action: "start_recording" });
      const mine = (yield* send("POST", "/recording/start")).body;
      expect((yield* waiting).text.join()).toContain("already recording");
      expect((yield* putFrame(jpeg(64, 48, 1), mine)).status).toBe(204);

      const refused = yield* yield* control({ action: "start_recording" });
      expect(refused.text.join()).toContain("already recording");
      expect((yield* putFrame(jpeg(64, 48, 2), mine)).status).toBe(204);

      // 用户停下之后的新指令照常执行。
      yield* send("POST", "/recording/stop", mine);
      expect(yield* record).not.toBe(mine.recordingId);
    }),
  );

  it.effect(
    "calls it recording until the phone says otherwise, and admits when it cannot know",
    () =>
      Effect.gen(function* () {
        const { send, putFrame, record, saveVideo, callTool } = yield* setup;
        yield* putFrame(jpeg(64, 48));
        const look = Effect.fnUntraced(function* (recordingId: string) {
          const { recording, video, note } = (yield* callTool("camera_recording", { recordingId }))
            .structured;
          return { recording, status: video?.status, note };
        });
        const unsure = expect.stringContaining("may still be recording");
        const first = yield* record;
        yield* putFrame(jpeg(64, 48, 1), { recordingId: first });
        expect(yield* look(first)).toEqual({ recording: true, status: "recording" });
        yield* TestClock.adjust("20 minutes");
        expect(yield* look(first)).toEqual({ recording: true, status: "recording", note: unsure });
        // 连回来仍认领这一段，就还是在录；不再认领，就是停了。
        yield* putFrame(jpeg(64, 48, 2), { recordingId: first });
        expect(yield* look(first)).toEqual({ recording: true, status: "recording" });
        yield* putFrame(jpeg(64, 48, 3));
        expect(yield* look(first)).toEqual({ recording: false, status: "uploading" });

        // 停止请求没送到，但第一块到了。
        const second = yield* record;
        yield* putFrame(jpeg(64, 48, 4), { recordingId: second });
        yield* saveVideo(second, Uint8Array.of(1), { offset: 0, totalBytes: 3 });
        expect(yield* look(second)).toEqual({ recording: false, status: "uploading" });
        yield* putFrame(jpeg(64, 48, 5));

        // 用户自己录的没有上传可等，断线后最多算到最长时长。
        const mine = (yield* send("POST", "/recording/start")).body.recordingId;
        yield* putFrame(jpeg(64, 48, 6), { recordingId: mine });
        yield* TestClock.adjust("30 seconds");
        expect(yield* look(mine)).toEqual({ recording: true, note: unsure });
        yield* TestClock.adjust("10 minutes");
        expect(yield* look(mine)).toEqual({ recording: false });
      }),
  );

  it.effect("says the first phone may still be recording when another one takes over", () =>
    Effect.gen(function* () {
      const { send, putFrame, approve, callTool } = yield* setup;
      yield* putFrame(jpeg(64, 48));
      const { starting, recordingId } = yield* approve;
      yield* putFrame(jpeg(64, 48, 1), { sessionId: NEXT_PHONE });
      const text = (yield* starting).text.join();
      expect(text).toContain("may or may not have happened");
      expect(text).toContain(recordingId);
      expect((yield* callTool("camera_recording", { recordingId })).structured).toMatchObject({
        recording: true,
        note: expect.stringContaining("may still be recording"),
      });
      // 旧手机的停录请求虽然被拒，也说明它停了。
      expect((yield* send("POST", "/recording/stop", { recordingId })).status).toBe(409);
      expect((yield* callTool("camera_recording", { recordingId })).structured.recording).toBe(
        false,
      );
    }),
  );

  it.effect("marks the recording failed when the phone never heard it was approved", () =>
    Effect.gen(function* () {
      const { putFrame, approve, record, report, callTool } = yield* setup;
      yield* putFrame(jpeg(64, 48));
      const { starting, id, recordingId } = yield* approve;
      yield* report(id, { error: "offline" });
      expect((yield* starting).isError).toBe(true);
      expect((yield* callTool("camera_recording", { recordingId })).structured).toMatchObject({
        recording: false,
        video: { status: "failed" },
      });
      // 不挡着马上再录。
      expect(yield* record).not.toBe(recordingId);
    }),
  );

  it.effect("does not show a picture from before the recording as the current one", () =>
    Effect.gen(function* () {
      const { putFrame, record, beat, callTool } = yield* setup;
      yield* putFrame(jpeg(64, 48));
      const recordingId = yield* record;
      expect((yield* callTool("camera_look")).isError).toBe(false);
      yield* beat(recordingId);
      const blind = yield* callTool("camera_look");
      expect(blind.images).toEqual([]);
      expect(blind.text.join()).toContain("while it is recording");
    }),
  );

  it.effect("takes a video however late it comes, and repairs a broken note", () =>
    Effect.gen(function* () {
      const { putFrame, record, saveVideo, callTool, camera, fs, path, recordingsRoot } =
        yield* setup;
      const bytes = Uint8Array.of(1, 2, 3);
      const part = (recordingId: string, offset: number) =>
        saveVideo(recordingId, bytes.subarray(offset, offset + 1), { offset, totalBytes: 3 });
      // 八天前开录，现在才传：只传到一半也不清，电脑清掉了就从头再收。
      const old = `${START - WEEK_MS - 1000}-00000000`;
      expect((yield* part(old, 0)).body).toEqual({ receivedBytes: 1, complete: false });
      yield* camera.removeExpired;
      expect((yield* part(old, 1)).body).toEqual({ receivedBytes: 2, complete: false });
      const [threadDirectory] = yield* fs.readDirectory(recordingsRoot);
      const directory = (recordingId: string) =>
        path.join(recordingsRoot, threadDirectory!, recordingId);
      yield* fs.remove(directory(old), { recursive: true });
      expect((yield* part(old, 2)).body).toEqual({ receivedBytes: 0, complete: false });
      for (const offset of [0, 1, 2]) yield* part(old, offset);
      yield* camera.removeExpired;
      expect((yield* callTool("camera_recording")).structured.video.status).toBe("ready");

      yield* putFrame(jpeg(64, 48));
      const recordingId = yield* record;
      const note = path.join(directory(recordingId), "agent-video.json");
      yield* fs.writeFileString(note, "");
      expect((yield* callTool("camera_recording")).structured.video.status).toBe("recording");
      expect((yield* part(recordingId, 0)).status).toBe(200);
      expect(JSON.parse(yield* fs.readFileString(note))).toEqual({ problem: null });
    }),
  );

  it.effect("removes expired recordings without leaving its own directory", () =>
    Effect.gen(function* () {
      const { send, putFrame, camera, config, path, fs, recordingsRoot, callTool } = yield* setup;
      yield* putFrame(jpeg(64, 48));
      const { recordingId } = (yield* send("POST", "/recording/start")).body;
      yield* TestClock.adjust("1 second");
      yield* putFrame(jpeg(64, 48, 1), { recordingId });
      const [threadDirectory] = yield* fs.readDirectory(recordingsRoot);
      const threadRoot = path.join(recordingsRoot, threadDirectory!);

      // 越界坏样本：指向功能目录之外的链接，名字全部伪装成合法的过期条目。
      const outside = path.join(config.stateDir, "outside");
      const kept = path.join(outside, "1-00000000", "keep.jpg");
      yield* fs.makeDirectory(path.dirname(kept), { recursive: true });
      yield* fs.writeFileString(kept, "keep");
      yield* Effect.promise(() =>
        Promise.all([
          NodeFSP.symlink(outside, path.join(recordingsRoot, "0".repeat(32))),
          NodeFSP.symlink(outside, path.join(threadRoot, "2-00000000")),
        ]),
      );
      const foreign = path.join(recordingsRoot, "notes", "1-00000000");
      yield* fs.makeDirectory(foreign, { recursive: true });

      yield* camera.removeExpired;
      expect((yield* fs.readDirectory(threadRoot)).length).toBe(2);

      // 从最后一张画面算起，不从开录算。
      yield* TestClock.setTime(START + 1000 + WEEK_MS);
      yield* camera.removeExpired;
      expect((yield* callTool("camera_recording")).isError).toBe(false);
      yield* TestClock.adjust("1 millis");
      expect((yield* callTool("camera_recording")).isError).toBe(true);
      yield* camera.removeExpired;
      expect(yield* fs.readDirectory(threadRoot)).toEqual(["2-00000000"]);
      expect(yield* fs.readFileString(kept)).toBe("keep");
      expect(yield* fs.exists(foreign)).toBe(true);
    }),
  );
});
