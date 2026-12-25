import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  type DubTtsClientOptions,
  isDubText,
  makeDubTtsClient,
  MAX_DUB_TEXT_CHARS,
} from "@t3tools/shared/browserDubTts.cn";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { authenticateMediaRequest } from "../auth/http.ts";

// 手机 X 页的 KISS 脚本经 RN 桥把中文配音请求转来这里，由电脑用本机语音合成。
export const BROWSER_DUB_PATH = "/api/cn/browser/dub";

const MAX_DUB_BODY_BYTES = 8 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const MIN_REQUEST_TIMEOUT_MS = 1_000;
const NO_STORE = { "cache-control": "no-store" };

export interface DubRequest {
  readonly text: string;
  /** 手机传来的期望超时，夹在 1..30 秒；不传按上限。手机放弃后电脑不用再等。 */
  readonly timeoutMs: number;
}

export function validateDubBody(raw: unknown): DubRequest | string {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return "请求体必须是 JSON 对象";
  }
  // 旧版手机与脚本仍会带云端音色名或 { design }：本机只有一个音色，收下但不看。
  const { text, voice: _voice, timeout_ms: timeout, ...rest } = raw as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return "只接受 text、voice 与 timeout_ms 三个字段";
  if (timeout !== undefined && (typeof timeout !== "number" || !Number.isFinite(timeout))) {
    return "timeout_ms 必须是数字";
  }
  if (!isDubText(text)) return `text 长度必须在 1..${MAX_DUB_TEXT_CHARS} 之间`;
  const timeoutMs = Math.min(
    REQUEST_TIMEOUT_MS,
    Math.max(MIN_REQUEST_TIMEOUT_MS, Math.round(timeout ?? REQUEST_TIMEOUT_MS)),
  );
  return { text, timeoutMs };
}

const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });
const dubError = (code: string, message: string, status: number) =>
  json({ schema_version: 1, status: "error", code, message }, status);

export const makeBrowserDubRouteLayer = (options: DubTtsClientOptions = {}) => {
  const tts = makeDubTtsClient(options);
  const dub = Effect.fn("BrowserDubHttp.dub")(function* () {
    yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const raw = yield* request.json.pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_DUB_BODY_BYTES)),
      Effect.option,
    );
    if (Option.isNone(raw)) return dubError("dub_invalid_input", "请求体不是合法 JSON 或过大", 400);
    const body = validateDubBody(raw.value);
    if (typeof body === "string") return dubError("dub_invalid_input", body, 400);
    // Effect.promise 的信号在请求被取消（手机放弃、断开）时触发，本机合成请求随之中止。
    const outcome = yield* Effect.promise((signal) =>
      tts.synthesize(body.text, { signal, timeoutMs: body.timeoutMs }),
    );
    return outcome.ok
      ? json({ schema_version: 1, status: "ok", audio: outcome.audio })
      : dubError(outcome.code, outcome.message, outcome.status);
  });
  return HttpRouter.add("POST", BROWSER_DUB_PATH, Effect.interruptible(dub()));
};

export const browserDubRouteLayer = makeBrowserDubRouteLayer();
