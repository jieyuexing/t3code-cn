import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { authenticateMediaRequest } from "../auth/http.ts";
import * as LiveCamera from "../liveCamera/LiveCamera.cn.ts";
import { jpegSize } from "../liveCamera/liveCameraState.cn.ts";
import { VIDEO_PROBLEMS } from "../liveCamera/liveCameraVideo.cn.ts";
import { requestUrl } from "../requestUrl.ts";

const BASE_PATH = "/api/cn/live-camera";
const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_FRAME_EDGE = 1280;
/** 手机每块传 1 MB。 */
const MAX_CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_REPORT_BYTES = 4 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NO_STORE = { "cache-control": "no-store" };

const jsonResponse = (status: number, body: object) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

const noContent = HttpServerResponse.empty({ status: 204, headers: NO_STORE });

const refusal = (status: number, code: string, error: string) =>
  jsonResponse(status, { error, code });

const badRequest = (error: string) => refusal(400, "bad_request", error);

const tooLarge = refusal(413, "frame_too_large", "画面超过 1 MB。");

const staleSession = refusal(409, "stale_session", "这个实况已经结束或被新的实况接管。");

const commandExpired = refusal(410, "command_expired", "这条指令已经失效。");

const storageFailed = (error: LiveCamera.LiveCameraStorageError) =>
  Effect.logError("实时摄像头保存失败", { cause: error }).pipe(
    Effect.as(refusal(500, "storage_failed", error.message)),
  );

const CommandReport = Schema.fromJsonString(
  Schema.Union([Schema.Struct({ error: Schema.String }), LiveCamera.CameraReport]),
);
const decodeCommandReport = Schema.decodeUnknownOption(CommandReport);

interface Target {
  readonly threadId: ThreadId;
  readonly query: URLSearchParams;
}

/** 鉴权后取出 query 里的会话，再交给各路由。 */
const withThread = <E, R>(
  handle: (target: Target) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  Effect.interruptible(
    Effect.gen(function* () {
      yield* authenticateMediaRequest(AuthFilesystemWriteScope);
      const url = requestUrl(yield* HttpServerRequest.HttpServerRequest);
      if (Option.isNone(url)) return badRequest("请求地址无效。");
      const query = url.value.searchParams;
      const threadId = query.get("threadId")?.trim() ?? "";
      if (threadId === "") return badRequest("需要 threadId。");
      return yield* handle({ threadId: ThreadId.make(threadId), query });
    }),
  );

/** 再加上手机这一次实况的标识。 */
const withSession = <E, R>(
  handle: (
    target: Target & { readonly sessionId: string },
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  withThread((target) => {
    const sessionId = target.query.get("sessionId") ?? "";
    return UUID.test(sessionId)
      ? handle({ ...target, sessionId })
      : Effect.succeed(badRequest("需要 UUID 格式的 sessionId。"));
  });

/** 超过上限就停止接收并返回 null。 */
const readBody = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
  maxBytes: number,
) {
  if (Number(request.headers["content-length"] ?? 0) > maxBytes) return null;
  let received = 0;
  const chunks: Array<Uint8Array> = [];
  yield* request.stream.pipe(
    Stream.takeWhile((chunk) => {
      received += chunk.byteLength;
      return received <= maxBytes;
    }),
    Stream.runForEach((chunk) => Effect.sync(() => chunks.push(chunk))),
  );
  return received > maxBytes ? null : new Uint8Array(Buffer.concat(chunks));
});

/** 读出一张画面；不合格时返回该回的答复。 */
const readFrame = Effect.fnUntraced(function* (request: HttpServerRequest.HttpServerRequest) {
  const contentType = request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== "image/jpeg") return refusal(415, "not_jpeg", "只接收 image/jpeg。");
  const capturedAt = Number(request.headers["x-captured-at"]);
  if (!Number.isSafeInteger(capturedAt) || capturedAt <= 0 || capturedAt > 8.64e15) {
    return badRequest("x-captured-at 须为毫秒时间戳。");
  }
  const jpeg = yield* readBody(request, MAX_FRAME_BYTES);
  if (jpeg === null) return tooLarge;
  const size = jpegSize(jpeg);
  if (size === null) return refusal(415, "not_jpeg", "内容不是可识别的 JPEG。");
  if (Math.max(size.width, size.height) > MAX_FRAME_EDGE) {
    return refusal(413, "frame_too_large", "画面最长边超过 1280。");
  }
  return { jpeg, capturedAt, ...size };
});

const byteCount = (raw: string | null) => {
  const value = raw === null || raw === "" ? Number.NaN : Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
};

export const liveCameraRouteLayer = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const camera = yield* LiveCamera.LiveCamera;

    yield* router.add(
      "PUT",
      `${BASE_PATH}/frame`,
      withSession(({ threadId, sessionId }) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          // 开不了三路的手机录制时没有画面，靠不带画面的心跳取指令。
          const frame =
            request.headers["x-no-frame"] === undefined ? yield* readFrame(request) : null;
          if (HttpServerResponse.isHttpServerResponse(frame)) return frame;
          const recordingId = request.headers["x-recording-id"] ?? null;
          const command = yield* camera.putFrame(threadId, sessionId, recordingId, frame);
          return command === null ? noContent : jsonResponse(200, { command });
        }).pipe(
          Effect.catchTags({
            LiveCameraStaleSession: () => Effect.succeed(staleSession),
            LiveCameraStorageError: storageFailed,
          }),
        ),
      ),
    );

    yield* router.add(
      "POST",
      `${BASE_PATH}/command`,
      withSession(({ threadId, sessionId, query }) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const body = yield* readBody(request, MAX_REPORT_BYTES);
          const report = decodeCommandReport(body === null ? null : new TextDecoder().decode(body));
          const commandId = query.get("commandId");
          if (commandId === null || Option.isNone(report)) {
            return badRequest("需要 commandId 和执行结果。");
          }
          yield* camera.reportCommand(threadId, sessionId, commandId, report.value);
          return noContent;
        }).pipe(
          Effect.catchTags({ LiveCameraCommandExpired: () => Effect.succeed(commandExpired) }),
        ),
      ),
    );

    yield* router.add(
      "PUT",
      `${BASE_PATH}/recording/video`,
      withThread(({ threadId, query }) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const recordingId = query.get("recordingId") ?? "";
          const offset = byteCount(query.get("offset"));
          const totalBytes = byteCount(query.get("totalBytes"));
          const rawProblem = query.get("problem");
          const problem = VIDEO_PROBLEMS.find((known) => known === rawProblem) ?? null;
          const bytes = yield* readBody(request, MAX_CHUNK_BYTES);
          if (bytes === null) return refusal(413, "chunk_too_large", "一块不能超过 4 MB。");
          if (
            offset === null ||
            totalBytes === null ||
            totalBytes > PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES ||
            offset + bytes.byteLength > totalBytes ||
            (totalBytes === 0 && problem !== "recording-failed") ||
            (rawProblem !== null && problem === null)
          ) {
            return badRequest("offset、totalBytes 或 problem 无效。");
          }
          const chunk = { offset, totalBytes, problem, bytes };
          return jsonResponse(200, yield* camera.saveVideo(threadId, recordingId, chunk));
        }).pipe(
          Effect.catchTags({
            LiveCameraRecordingExpired: () =>
              Effect.succeed(refusal(410, "recording_expired", "这一段已经超过保留时间。")),
            LiveCameraStorageError: storageFailed,
          }),
        ),
      ),
    );

    yield* router.add(
      "POST",
      `${BASE_PATH}/recording/start`,
      withSession(({ threadId, sessionId, query }) =>
        camera.startRecording(threadId, sessionId, query.get("commandId")).pipe(
          Effect.map((started) => jsonResponse(200, started)),
          Effect.catchTags({
            LiveCameraCommandExpired: () => Effect.succeed(commandExpired),
            LiveCameraStaleSession: () => Effect.succeed(staleSession),
            LiveCameraStorageError: storageFailed,
          }),
        ),
      ),
    );

    yield* router.add(
      "POST",
      `${BASE_PATH}/recording/stop`,
      withSession(({ threadId, sessionId, query }) => {
        const recordingId = query.get("recordingId");
        if (recordingId === null) return Effect.succeed(badRequest("需要 recordingId。"));
        return camera.stopRecording(threadId, sessionId, recordingId).pipe(
          Effect.map((summary) => jsonResponse(200, summary)),
          Effect.catchTags({
            LiveCameraStaleSession: () => Effect.succeed(staleSession),
            LiveCameraNoRecording: () =>
              Effect.succeed(refusal(404, "no_recording", "这个实况没有录过这一段。")),
          }),
        );
      }),
    );

    yield* router.add(
      "POST",
      `${BASE_PATH}/stop`,
      withSession(({ threadId, sessionId }) =>
        camera
          .stop(threadId, sessionId)
          .pipe(
            Effect.as(noContent),
            Effect.catchTags({ LiveCameraStaleSession: () => Effect.succeed(staleSession) }),
          ),
      ),
    );
  }),
);
