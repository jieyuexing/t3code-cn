import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { authenticateMediaRequest } from "../auth/http.ts";

// 手机 X 页的 KISS 脚本经 RN 桥把中文配音请求转来这里，由电脑代调小米 MiMo 语音合成。
// 服务端只认固定的上游地址与固定的两个模型，密钥只从环境变量读、不下发、不记日志；没配密钥一律拒绝（不产生费用）。
export const BROWSER_DUB_PATH = "/api/cn/browser/dub";
export const MIMO_API_KEY_ENV = "MIMO_API_KEY";
export const MIMO_ENDPOINT = "https://api.xiaomimimo.com/v1/chat/completions";
const MIMO_TTS_MODEL = "mimo-v2.5-tts";
const MIMO_TTS_DESIGN_MODEL = "mimo-v2.5-tts-voicedesign";
const DUB_PRESET_VOICES: ReadonlyArray<string> = ["冰糖", "茉莉", "苏打", "白桦"];

const MAX_DUB_BODY_BYTES = 8 * 1024;
const MAX_DUB_TEXT_CHARS = 800;
const MAX_DUB_DESIGN_CHARS = 200;
const MAX_UPSTREAM_BYTES = 12 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 30_000;
const MIN_UPSTREAM_TIMEOUT_MS = 1_000;
const MAX_PER_MINUTE = 60;
const MAX_CONCURRENT = 2;
const NO_STORE = { "cache-control": "no-store" };

export type DubVoice = string | { readonly design: string };
export interface DubRequest {
  readonly text: string;
  readonly voice: DubVoice;
  /** 手机传来的期望超时，夹在 1..30 秒；不传按上限。手机放弃后上游不用再等。 */
  readonly timeoutMs: number;
}

export function validateDubBody(raw: unknown): DubRequest | string {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return "请求体必须是 JSON 对象";
  }
  const { text, voice, timeout_ms: timeout, ...rest } = raw as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return "只接受 text、voice 与 timeout_ms 三个字段";
  if (timeout !== undefined && (typeof timeout !== "number" || !Number.isFinite(timeout))) {
    return "timeout_ms 必须是数字";
  }
  const timeoutMs = Math.min(
    UPSTREAM_TIMEOUT_MS,
    Math.max(MIN_UPSTREAM_TIMEOUT_MS, Math.round(timeout ?? UPSTREAM_TIMEOUT_MS)),
  );
  if (typeof text !== "string" || text.trim().length === 0 || text.length > MAX_DUB_TEXT_CHARS) {
    return `text 长度必须在 1..${MAX_DUB_TEXT_CHARS} 之间`;
  }
  if (typeof voice === "string") {
    return DUB_PRESET_VOICES.includes(voice) ? { text, voice, timeoutMs } : "voice 不是预置音色";
  }
  if (typeof voice === "object" && voice !== null && !Array.isArray(voice)) {
    const { design, ...extra } = voice as Record<string, unknown>;
    if (
      Object.keys(extra).length === 0 &&
      typeof design === "string" &&
      design.trim().length > 0 &&
      design.length <= MAX_DUB_DESIGN_CHARS
    ) {
      return { text, voice: { design }, timeoutMs };
    }
  }
  return `voice 必须是预置音色名或长度 1..${MAX_DUB_DESIGN_CHARS} 的 { design }`;
}

/** 与 KISS `mimoAudio.js` 的 ttsBody 同形：设计音色把描述放 user 消息，预置音色走 audio.voice。 */
export function buildMimoBody({ text, voice }: Pick<DubRequest, "text" | "voice">) {
  return typeof voice === "string"
    ? {
        model: MIMO_TTS_MODEL,
        messages: [{ role: "assistant", content: text }],
        audio: { format: "wav", voice },
      }
    : {
        model: MIMO_TTS_DESIGN_MODEL,
        messages: [
          { role: "user", content: voice.design },
          { role: "assistant", content: text },
        ],
        audio: { format: "wav" },
      };
}

/** 滑动一分钟窗口 + 并发上限；放行时返回释放函数，拒绝时返回 null。 */
export function makeDubLimiter(now: () => number = Date.now) {
  const starts: Array<number> = [];
  let active = 0;
  return {
    acquire(): { readonly release: () => void } | { readonly retryAfterSeconds: number } {
      const at = now();
      while (starts.length > 0 && at - starts[0]! >= 60_000) starts.shift();
      if (active >= MAX_CONCURRENT) return { retryAfterSeconds: 1 };
      if (starts.length >= MAX_PER_MINUTE) {
        return { retryAfterSeconds: Math.max(1, Math.ceil((60_000 - (at - starts[0]!)) / 1000)) };
      }
      starts.push(at);
      active += 1;
      let released = false;
      return {
        release: () => {
          if (released) return;
          released = true;
          active -= 1;
        },
      };
    },
  };
}

type SynthesizeOutcome =
  | { readonly ok: true; readonly audio: string }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly message: string;
    };

const fail = (status: number, code: string, message: string): SynthesizeOutcome => ({
  ok: false,
  status,
  code,
  message,
});

/** 上游的错误正文、请求文本和密钥都不进返回值与日志，只给固定错误码。 */
export async function synthesizeWithMimo(
  request: DubRequest,
  apiKey: string,
  fetchImpl: typeof fetch,
  cancel?: AbortSignal,
): Promise<SynthesizeOutcome> {
  let response: Response;
  try {
    response = await fetchImpl(MIMO_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json", "api-key": apiKey },
      body: JSON.stringify(buildMimoBody(request)),
      signal: AbortSignal.any([
        AbortSignal.timeout(request.timeoutMs),
        ...(cancel === undefined ? [] : [cancel]),
      ]),
    });
  } catch (cause) {
    return cause instanceof Error && cause.name === "TimeoutError"
      ? fail(504, "dub_upstream_timeout", "语音服务超时")
      : fail(502, "dub_upstream_failed", "语音服务连不上");
  }
  if (response.status === 429) return fail(429, "dub_upstream_rate_limited", "语音服务限流");
  if (response.status === 401 || response.status === 403) {
    return fail(502, "dub_upstream_auth", "语音服务拒绝了服务器上配置的密钥");
  }
  if (!response.ok) return fail(502, "dub_upstream_failed", "语音服务请求失败");
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > MAX_UPSTREAM_BYTES) return fail(502, "dub_bad_output", "语音服务返回过大");
  let data: unknown;
  try {
    const text = await response.text();
    if (text.length > MAX_UPSTREAM_BYTES) return fail(502, "dub_bad_output", "语音服务返回过大");
    data = (JSON.parse(text) as { choices?: Array<{ message?: { audio?: { data?: unknown } } }> })
      .choices?.[0]?.message?.audio?.data;
  } catch {
    return fail(502, "dub_bad_output", "语音服务返回的内容看不懂");
  }
  // wav 以 RIFF 开头，base64 后固定是 UklGR；不是就当上游异常，不转给手机。
  return typeof data === "string" && /^UklGR[A-Za-z0-9+/]+={0,2}$/.test(data)
    ? { ok: true, audio: data }
    : fail(502, "dub_bad_output", "语音服务没有返回 wav 音频");
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: { ...NO_STORE, ...headers } });
const dubError = (
  code: string,
  message: string,
  status: number,
  headers?: Record<string, string>,
) => json({ schema_version: 1, status: "error", code, message }, status, headers);

export interface BrowserDubRouteOptions {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly fetch?: typeof fetch | undefined;
  readonly now?: (() => number) | undefined;
}

export const makeBrowserDubRouteLayer = (options: BrowserDubRouteOptions = {}) => {
  const limiter = makeDubLimiter(options.now);
  const dub = Effect.fn("BrowserDubHttp.dub")(function* () {
    yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
    const apiKey = (options.env ?? process.env)[MIMO_API_KEY_ENV]?.trim();
    if (!apiKey) return dubError("dub_not_configured", "电脑端没有配置 MiMo 语音密钥", 503);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const raw = yield* request.json.pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_DUB_BODY_BYTES)),
      Effect.option,
    );
    if (Option.isNone(raw)) return dubError("dub_invalid_input", "请求体不是合法 JSON 或过大", 400);
    const body = validateDubBody(raw.value);
    if (typeof body === "string") return dubError("dub_invalid_input", body, 400);
    const slot = limiter.acquire();
    if ("retryAfterSeconds" in slot) {
      return dubError("dub_rate_limited", "配音请求太频繁，稍后再试", 429, {
        "retry-after": String(slot.retryAfterSeconds),
      });
    }
    // Effect.promise 的信号在请求被取消（手机放弃、断开）时触发，上游请求随之中止。
    const outcome = yield* Effect.promise((signal) =>
      synthesizeWithMimo(body, apiKey, options.fetch ?? fetch, signal),
    ).pipe(Effect.ensuring(Effect.sync(slot.release)));
    return outcome.ok
      ? json({ schema_version: 1, status: "ok", audio: outcome.audio })
      : dubError(outcome.code, outcome.message, outcome.status);
  });
  return HttpRouter.add("POST", BROWSER_DUB_PATH, Effect.interruptible(dub()));
};

export const browserDubRouteLayer = makeBrowserDubRouteLayer();
