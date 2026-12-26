import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { ownerPresets } from "../../lib/ownerPresets.cn";
import type { HubResponse } from "./browserHub.cn";
import type { DubSpeech, SpeakOutcome } from "./dubSpeech.cn";

/** KISS 配音只对指定脚本、在 X 公开视频所在页上开放；页面地址取 WebView 真实地址，不信请求体里的任何 URL。 */
export const isDubScript = (scriptId: string | undefined) =>
  scriptId !== undefined && ownerPresets.dubScriptPattern.test(scriptId);
const DUB_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
]);
// 公开视频所在的固定页：首页、探索、搜索、沉浸式视频流；其余（私信、聊天、设置、通知、发帖、登录、点赞、分析等）一律不在表里。
const DUB_FIXED_PATHS = new Set(["/", "/home", "/explore", "/search", "/i/immersive_timeline"]);
const DUB_PATH_PATTERNS = [
  /^\/hashtag\/[^/]+$/,
  /^\/explore\/tabs\/[a-z0-9_-]+$/,
  /^\/i\/(?:web\/)?status\/\d+(?:\/mediaViewer)?$/,
  /^\/i\/videos\/\d+$/,
  /^\/i\/immersive_timeline\/\d+$/,
];
const X_HANDLE = /^[A-Za-z0-9_]{1,15}$/;
// 账号下只放行公开的帖子（含 mediaViewer 大图/视频页）与时间线分栏；/likes、/followers、/status/<id>/analytics 之类不放。
const X_PROFILE_SECTION =
  /^(?:with_replies|highlights|media|status\/\d+(?:\/(?:video|photo)\/\d+|\/mediaViewer)?)$/;
const X_RESERVED_HANDLES = new Set([
  "i",
  "home",
  "explore",
  "search",
  "hashtag",
  "messages",
  "notifications",
  "settings",
  "compose",
  "login",
  "logout",
  "account",
  "bookmarks",
  "lists",
  "jobs",
  "tos",
  "privacy",
  "intent",
  "share",
  "premium",
  "communities",
  "verified",
  "download",
  "support",
  "about",
]);
const DUB_MAX_TEXT = 800;
const DUB_MAX_DESIGN = 200;
const DUB_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const DUB_FETCH_DEFAULT_MS = 30_000;
const DUB_FETCH_MIN_MS = 1_000;
// 手机等电脑的时间比电脑等上游多留 5 秒，让电脑先回 504 而不是手机先断开。
const HUB_GRACE_MS = 5_000;
const SPEAK_MAX_MS = 120_000;

const clampMs = (value: unknown, fallback: number, max: number) =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.min(max, Math.max(DUB_FETCH_MIN_MS, Math.round(value)))
    : fallback;

export function isDubPage(pageUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || !DUB_HOSTS.has(url.hostname)) return false;
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (DUB_FIXED_PATHS.has(path) || DUB_PATH_PATTERNS.some((pattern) => pattern.test(path))) {
    return true;
  }
  const [, handle, ...section] = path.split("/");
  if (
    handle === undefined ||
    !X_HANDLE.test(handle) ||
    X_RESERVED_HANDLES.has(handle.toLowerCase())
  ) {
    return false;
  }
  return section.length === 0 || X_PROFILE_SECTION.test(section.join("/"));
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;

const dubVoice = (voice: unknown): string | { readonly design: string } | null => {
  if (typeof voice === "string") return voice.length > 0 && voice.length <= 20 ? voice : null;
  const design = record(voice)?.design;
  return typeof design === "string" && design.trim().length > 0 && design.length <= DUB_MAX_DESIGN
    ? { design }
    : null;
};

const dubText = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 && value.length <= DUB_MAX_TEXT
    ? value
    : null;

const speakStatus: Record<Exclude<SpeakOutcome, "done">, number> = {
  stopped: 409,
  duplicate: 409,
  busy: 429,
  timeout: 504,
  error: 502,
};

export interface DubReply {
  readonly status: number;
  readonly body: unknown;
}

const reply = (status: number, body: unknown): DubReply => ({ status, body });
const invalid = () => reply(400, { status: "error", error_code: "dub_invalid_input" });
const cancelled = () => reply(409, { status: "error", error_code: "dub_cancelled" });

export type HubCall = (
  environmentId: EnvironmentId | null,
  path: string,
  init: {
    readonly method: string;
    readonly body: unknown;
    readonly timeoutMs: number;
    readonly signal: AbortSignal;
  },
) => Promise<HubResponse | null>;

const DUB_PATHS = new Set(["/v1/dub", "/v1/dub/speak", "/v1/dub/stop"]);
const inflightKey = (scope: string, requestId: string) => `${scope}\u0000${requestId}`;

/**
 * KISS 配音桥：`/v1/dub` 转发电脑的本机配音，`/speak`、`/stop` 用本机中文朗读（播完才回 200）。
 * 脚本 id 与真实页面地址不符一律 403；WebView 不可见（`setScopeVisible`）时拒绝新请求，
 * 避免切走后才合成完或开口。在途请求按 scope + GM 请求号登记，可单个取消或整个 scope 取消。
 */
export function createDubBridge(deps: { readonly hub: HubCall; readonly speech: DubSpeech }) {
  const { hub, speech } = deps;
  const inflight = new Map<string, AbortController>();
  const visibleScopes = new Set<string>();

  const cancelScope = (scope: string) => {
    for (const [key, controller] of inflight) {
      if (key.startsWith(`${scope}\u0000`)) controller.abort();
    }
    speech.stopScope(scope);
  };

  return {
    /** 页面被切走、进后台或销毁时传 false：立刻取消该 scope 的在途请求与朗读，并拒绝新请求。默认不可见。 */
    setScopeVisible(scope: string, visible: boolean) {
      if (visible) {
        visibleScopes.add(scope);
        return;
      }
      visibleScopes.delete(scope);
      cancelScope(scope);
    },
    /** 切页等只清在途，不改可见状态。 */
    cancelScope,
    /** 页面脚本 abort() 某个 GM 请求；不是配音请求或已结束则什么都不做。 */
    abort(scope: string, requestId: string) {
      inflight.get(inflightKey(scope, requestId))?.abort();
    },
    async handle(input: {
      readonly environmentId: EnvironmentId | null;
      readonly scope: string;
      readonly requestId: string;
      readonly scriptId: string | undefined;
      readonly pageUrl: string;
      readonly path: string;
      readonly data: string | undefined;
      /** GM 请求自带的 timeout（毫秒），夹紧后同时用于电脑上游与朗读。 */
      readonly timeoutMs?: number;
    }): Promise<DubReply> {
      if (!DUB_PATHS.has(input.path) || !isDubScript(input.scriptId) || !isDubPage(input.pageUrl)) {
        return reply(403, { status: "error", error_code: "dub_not_allowed" });
      }
      let body: Record<string, unknown> | null = null;
      try {
        body = record(JSON.parse(input.data ?? ""));
      } catch {
        body = null;
      }
      if (body === null) return invalid();
      const isStop = input.path === "/v1/dub/stop";
      if (!isStop && !visibleScopes.has(input.scope)) {
        return reply(409, { status: "error", error_code: "dub_hidden" });
      }
      const controller = new AbortController();
      const key = inflightKey(input.scope, input.requestId);
      const run = async (): Promise<DubReply> => {
        if (input.path === "/v1/dub") {
          const text = dubText(body.text);
          const voice = dubVoice(body.voice);
          if (text === null || voice === null) return invalid();
          const fetchMs = clampMs(input.timeoutMs, DUB_FETCH_DEFAULT_MS, DUB_FETCH_DEFAULT_MS);
          const response = await hub(input.environmentId, "/browser/dub", {
            method: "POST",
            body: { text, voice, timeout_ms: fetchMs },
            timeoutMs: fetchMs + HUB_GRACE_MS,
            signal: controller.signal,
          });
          if (controller.signal.aborted) return cancelled();
          if (response === null) {
            return reply(503, { status: "error", error_code: "hub_unreachable" });
          }
          let parsed: Record<string, unknown> | null = null;
          try {
            parsed = record(JSON.parse(response.text));
          } catch {
            parsed = null;
          }
          if (response.status === 200 && typeof parsed?.audio === "string") {
            return reply(200, { audio: parsed.audio });
          }
          return reply(response.status >= 400 ? response.status : 502, {
            status: "error",
            error_code: typeof parsed?.code === "string" ? parsed.code : "dub_failed",
          });
        }
        const id = typeof body.id === "string" && DUB_ID.test(body.id) ? body.id : null;
        if (id === null) return invalid();
        if (isStop) {
          speech.stop(input.scope, id);
          return reply(200, { status: "ok" });
        }
        const text = dubText(body.text);
        const rate = body.rate;
        if (text === null || typeof rate !== "number" || !(rate >= 0.5 && rate <= 2)) {
          return invalid();
        }
        controller.signal.addEventListener("abort", () => speech.stop(input.scope, id), {
          once: true,
        });
        const outcome = await speech.speak(
          input.scope,
          id,
          text,
          rate,
          clampMs(input.timeoutMs, SPEAK_MAX_MS, SPEAK_MAX_MS),
        );
        return outcome === "done"
          ? reply(200, { status: "ok" })
          : reply(speakStatus[outcome], { status: "error", error_code: `speak_${outcome}` });
      };
      if (isStop) return run();
      inflight.set(key, controller);
      try {
        return await run();
      } finally {
        if (inflight.get(key) === controller) inflight.delete(key);
      }
    },
  };
}
