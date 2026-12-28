import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { authenticateMediaRequest } from "../auth/http.ts";
import * as LiveCamera from "../liveCamera/LiveCamera.cn.ts";
import { jpegSize } from "../liveCamera/liveCameraState.cn.ts";
import { requestUrl } from "../requestUrl.ts";

const BASE_PATH = "/api/cn/live-camera";
const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_FRAME_EDGE = 1280;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NO_STORE = { "cache-control": "no-store" };

const jsonResponse = (status: number, body: object) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

const noContent = HttpServerResponse.empty({ status: 204, headers: NO_STORE });

const refusal = (status: number, code: string, error: string) =>
  jsonResponse(status, { error, code });

const tooLarge = refusal(413, "frame_too_large", "画面超过 1 MB。");

const staleSession = refusal(409, "stale_session", "这个实况已经结束或被新的实况接管。");

const storageFailed = (error: LiveCamera.LiveCameraStorageError) =>
  Effect.logError("实况镜头保存画面失败", { cause: error }).pipe(
    Effect.as(refusal(500, "storage_failed", error.message)),
  );

interface Target {
  readonly threadId: ThreadId;
  readonly sessionId: string;
  readonly recordingId: string | null;
}

/** 鉴权后取出 query 里的会话与手机实况标识，再交给各路由。 */
const withTarget = <E, R>(
  handle: (target: Target) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  Effect.interruptible(
    Effect.gen(function* () {
      yield* authenticateMediaRequest(AuthFilesystemWriteScope);
      const url = requestUrl(yield* HttpServerRequest.HttpServerRequest);
      if (Option.isNone(url)) return refusal(400, "bad_request", "请求地址无效。");
      const threadId = url.value.searchParams.get("threadId")?.trim() ?? "";
      const sessionId = url.value.searchParams.get("sessionId") ?? "";
      if (threadId === "" || !UUID.test(sessionId)) {
        return refusal(400, "bad_request", "需要 threadId 和 UUID 格式的 sessionId。");
      }
      return yield* handle({
        threadId: ThreadId.make(threadId),
        sessionId,
        recordingId: url.value.searchParams.get("recordingId"),
      });
    }),
  );

/** 超过上限就停止接收并返回 null。 */
const readFrameBody = Effect.fnUntraced(function* (request: HttpServerRequest.HttpServerRequest) {
  let received = 0;
  const chunks: Array<Uint8Array> = [];
  yield* request.stream.pipe(
    Stream.takeWhile((chunk) => {
      received += chunk.byteLength;
      return received <= MAX_FRAME_BYTES;
    }),
    Stream.runForEach((chunk) => Effect.sync(() => chunks.push(chunk))),
  );
  return received > MAX_FRAME_BYTES ? null : new Uint8Array(Buffer.concat(chunks));
});

export const liveCameraRouteLayer = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const camera = yield* LiveCamera.LiveCamera;

    yield* router.add(
      "PUT",
      `${BASE_PATH}/frame`,
      withTarget(({ threadId, sessionId }) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const contentType = request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
          if (contentType !== "image/jpeg") {
            return refusal(415, "not_jpeg", "只接收 image/jpeg。");
          }
          const capturedAt = Number(request.headers["x-captured-at"]);
          if (!Number.isSafeInteger(capturedAt) || capturedAt <= 0 || capturedAt > 8.64e15) {
            return refusal(400, "bad_request", "x-captured-at 须为毫秒时间戳。");
          }
          if (Number(request.headers["content-length"] ?? 0) > MAX_FRAME_BYTES) return tooLarge;
          const jpeg = yield* readFrameBody(request);
          if (jpeg === null) return tooLarge;
          const size = jpegSize(jpeg);
          if (size === null) return refusal(415, "not_jpeg", "内容不是可识别的 JPEG。");
          if (Math.max(size.width, size.height) > MAX_FRAME_EDGE) {
            return refusal(413, "frame_too_large", "画面最长边超过 1280。");
          }
          const recordingId = request.headers["x-recording-id"] ?? null;
          yield* camera.putFrame(threadId, sessionId, recordingId, { jpeg, capturedAt, ...size });
          return noContent;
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
      `${BASE_PATH}/recording/start`,
      withTarget(({ threadId, sessionId }) =>
        camera.startRecording(threadId, sessionId).pipe(
          Effect.map((started) => jsonResponse(200, started)),
          Effect.catchTags({
            LiveCameraStaleSession: () => Effect.succeed(staleSession),
            LiveCameraStorageError: storageFailed,
          }),
        ),
      ),
    );

    yield* router.add(
      "POST",
      `${BASE_PATH}/recording/stop`,
      withTarget(({ threadId, sessionId, recordingId }) =>
        recordingId === null
          ? Effect.succeed(refusal(400, "bad_request", "需要 recordingId。"))
          : camera.stopRecording(threadId, sessionId, recordingId).pipe(
              Effect.map((summary) => jsonResponse(200, summary)),
              Effect.catchTags({
                LiveCameraStaleSession: () => Effect.succeed(staleSession),
                LiveCameraNoRecording: () =>
                  Effect.succeed(refusal(404, "no_recording", "这个实况没有录过这一段。")),
              }),
            ),
      ),
    );

    yield* router.add(
      "POST",
      `${BASE_PATH}/stop`,
      withTarget(({ threadId, sessionId }) =>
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
