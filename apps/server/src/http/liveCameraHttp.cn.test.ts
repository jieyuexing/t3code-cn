// oxlint-disable effecttsgo/node-builtin-import -- 在隔离临时目录里建符号链接，验证清理不越界。
// oxlint-disable effecttsgo/global-fetch-in-effect -- 要走真实 HTTP 服务端收发二进制请求体。
import * as NodeFSP from "node:fs/promises";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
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
import * as ToolFailures from "../mcp/ToolFailures.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { liveCameraRouteLayer } from "./liveCameraHttp.cn.ts";

const START = 1_800_000_000_000;
const PHONE = "11111111-1111-4111-8111-111111111111";
const NEXT_PHONE = "22222222-2222-4222-8222-222222222222";
const THREAD = "thread:camera";

/** 只含帧头的最小 JPEG；tag 放在注释段里区分各帧。 */
const jpeg = (width: number, height: number, tag = 0) =>
  // prettier-ignore
  Uint8Array.of(
    0xff, 0xd8,
    0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0,
    0xff, 0xfe, 0, 3, tag,
    0xff, 0xd9,
  );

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
      readonly token?: string | null;
      readonly body?: Uint8Array;
      readonly headers?: Record<string, string>;
    } = {},
  ) =>
    Effect.promise(async () => {
      const query = new URLSearchParams({
        threadId: options.threadId ?? THREAD,
        sessionId: options.sessionId ?? PHONE,
        ...(options.recordingId === undefined ? {} : { recordingId: options.recordingId }),
      });
      const bearer = options.token === undefined ? token : options.token;
      const response = await fetch(`${origin}/api/cn/live-camera${subpath}?${query.toString()}`, {
        method,
        headers: {
          ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }),
          ...options.headers,
        },
        ...(options.body === undefined ? {} : { body: Buffer.from(options.body) }),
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

  const path = Context.get(services, Path.Path);
  const fs = Context.get(services, FileSystem.FileSystem);
  const recordingsRoot = path.join(config.stateDir, "live-camera");

  return {
    send,
    putFrame,
    callTool,
    camera,
    config,
    path,
    fs,
    recordingsRoot,
    readOnlyToken: readOnly.token,
  };
});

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
        capturedAt: "2027-01-15T07:59:59.750Z",
        ageMs: 0,
        width: 640,
        height: 480,
      });

      const other = yield* callTool("camera_look", {}, "thread:other");
      expect(other.isError).toBe(true);
      expect(other.images).toEqual([]);
      expect(other.text.join()).toContain("手机没有打开实况");

      // 没在录制时画面只在内存里。
      expect(yield* fs.exists(recordingsRoot)).toBe(false);

      yield* TestClock.adjust("9999 millis");
      expect((yield* callTool("camera_look")).isError).toBe(false);
      yield* TestClock.adjust("1 millis");
      const stale = yield* callTool("camera_look");
      expect(stale.isError).toBe(true);
      expect(stale.images).toEqual([]);
      expect(stale.text.join()).toContain("手机没有打开实况");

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

      yield* TestClock.setTime(START + 7 * 24 * 60 * 60 * 1000 + 1);
      expect((yield* callTool("camera_recording")).isError).toBe(true);
      yield* camera.removeExpired;
      expect(yield* fs.readDirectory(threadRoot)).toEqual(["2-00000000"]);
      expect(yield* fs.readFileString(kept)).toBe("keep");
      expect(yield* fs.exists(foreign)).toBe(true);
    }),
  );
});
