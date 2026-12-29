// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- Calls the local synthesis service and its start command from plain Node code shared by the server and the desktop bridge.
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

// 中文配音只走本机 Qwen3-TTS，不回落云端；正文与上游错误内容都不记日志、不带回调用方。
const DUB_TTS_ENDPOINT = "http://127.0.0.1:8017/v1/audio/speech";
const DUB_TTS_VOICE = "Uncle_Fu";
export const MAX_DUB_TEXT_CHARS = 800;
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
// 引擎串行：一句在合成、一句排队，再多只会让后面的句子过期。
const MAX_IN_FLIGHT = 2;
// 页面取消旧句与发来当前句走两条连接，旧名额可能晚一点归还：先等一下再报忙。
const SLOT_WAIT_MS = 2_000;
const START_TIMEOUT_MS = 60_000;
const START_COOLDOWN_MS = 60_000;

export type DubSynthesisOutcome =
  | { readonly ok: true; readonly audio: string }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly message: string;
    };

const DEFAULT_DUB_ERROR_MESSAGES = {
  startFailed: "本机配音服务启动失败",
  notConfigured: "这台电脑没有安装本机配音",
  invalidWav: "本机配音服务没有返回可用的 wav 音频",
  busy: "本机配音正忙",
  invalidInput: "本机配音服务不接受这段文字",
  invalidAudio: "本机配音服务生成的音频不可用",
  synthesisFailed: "本机配音合成失败",
  timeout: "本机配音超时",
  unreachable: "本机配音服务连不上",
};

export type DubErrorMessage = keyof typeof DEFAULT_DUB_ERROR_MESSAGES;
type DubFailure = Omit<Extract<DubSynthesisOutcome, { readonly ok: false }>, "message"> & {
  readonly messageKey: DubErrorMessage;
};
type DubResult = Extract<DubSynthesisOutcome, { readonly ok: true }> | DubFailure;

export interface DubTtsClientOptions {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly fetch?: typeof fetch | undefined;
  readonly now?: (() => number) | undefined;
  readonly slotWaitMs?: number | undefined;
  readonly errorMessage?: (key: DubErrorMessage) => string;
}

export const isDubText = (text: unknown): text is string =>
  typeof text === "string" && text.trim().length > 0 && text.length <= MAX_DUB_TEXT_CHARS;

const fail = (status: number, code: string, messageKey: DubErrorMessage): DubFailure => ({
  ok: false,
  status,
  code,
  messageKey,
});

const isConnectionRefused = (cause: unknown) =>
  (cause as { cause?: { code?: unknown } } | undefined)?.cause?.code === "ECONNREFUSED";

function runStartCommand(env: NodeJS.ProcessEnv): Promise<DubFailure | null> {
  const command = NodePath.join(env.HOME?.trim() || NodeOS.homedir(), ".local/bin/dub-tts");
  return new Promise((resolve) => {
    // 不接管输出：start 拉起的常驻进程若继承管道，会让这里一直等不到结束。
    const child = NodeChildProcess.spawn(command, ["start"], {
      env,
      stdio: "ignore",
      timeout: START_TIMEOUT_MS,
    });
    const failed = fail(503, "dub_start_failed", "startFailed");
    child.once("error", (error: NodeJS.ErrnoException) =>
      resolve(error.code === "ENOENT" ? fail(503, "dub_not_configured", "notConfigured") : failed),
    );
    child.once("exit", (code) => resolve(code === 0 ? null : failed));
  });
}

async function readWav(response: Response): Promise<DubResult> {
  const badOutput = fail(502, "dub_bad_output", "invalidWav");
  if (Number(response.headers.get("content-length") ?? 0) > MAX_AUDIO_BYTES) return badOutput;
  const bytes = Buffer.from(await response.arrayBuffer());
  const isWav =
    bytes.length > 44 &&
    bytes.length <= MAX_AUDIO_BYTES &&
    bytes.toString("latin1", 0, 4) === "RIFF" &&
    bytes.toString("latin1", 8, 12) === "WAVE";
  return isWav ? { ok: true, audio: bytes.toString("base64") } : badOutput;
}

async function serviceFailure(response: Response): Promise<DubFailure> {
  const code = await response
    .json()
    .then((body) => (body as { error?: { code?: unknown } } | null)?.error?.code)
    .catch(() => undefined);
  if (response.status === 429) return fail(429, "dub_rate_limited", "busy");
  if (code === "invalid_input") return fail(400, "dub_invalid_input", "invalidInput");
  return code === "bad_output"
    ? fail(502, "dub_bad_output", "invalidAudio")
    : fail(502, "dub_synthesis_failed", "synthesisFailed");
}

/** 只在真实配音请求里调用：连不上本机服务时才执行一次 `dub-tts start`。 */
export function makeDubTtsClient(options: DubTtsClientOptions = {}) {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetch ?? fetch;
  const now = options.now ?? (() => Date.now());
  const slotWaitMs = options.slotWaitMs ?? SLOT_WAIT_MS;
  let inFlight = 0;
  const waiting: Array<() => void> = [];
  let starting: Promise<DubFailure | null> | null = null;
  let lastStartFailure: { readonly failure: DubFailure; readonly until: number } | null = null;

  const ensureStarted = (): Promise<DubFailure | null> => {
    if (lastStartFailure !== null && now() < lastStartFailure.until) {
      return Promise.resolve(lastStartFailure.failure);
    }
    starting ??= runStartCommand(env).then((failure) => {
      starting = null;
      lastStartFailure = failure === null ? null : { failure, until: now() + START_COOLDOWN_MS };
      return failure;
    });
    return starting;
  };

  const takeSlot = (signal: AbortSignal): Promise<boolean> => {
    if (signal.aborted) return Promise.resolve(false);
    if (inFlight < MAX_IN_FLIGHT) {
      inFlight += 1;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const settle = (granted: boolean) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", giveUp);
        resolve(granted);
      };
      const grant = () => settle(true);
      const giveUp = () => {
        waiting.splice(waiting.indexOf(grant), 1);
        settle(false);
      };
      const timer = setTimeout(giveUp, slotWaitMs);
      signal.addEventListener("abort", giveUp, { once: true });
      waiting.push(grant);
    });
  };

  // 有人在等就把名额直接交给它，在途数不变。
  const releaseSlot = () => {
    const next = waiting.shift();
    if (next) next();
    else inFlight -= 1;
  };

  const request = async (text: string, signal: AbortSignal): Promise<DubResult> => {
    const post = () =>
      fetchImpl(DUB_TTS_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: text, voice: DUB_TTS_VOICE, response_format: "wav" }),
        redirect: "error",
        signal,
      });
    let response: Response;
    try {
      response = await post();
    } catch (cause) {
      if (!isConnectionRefused(cause)) throw cause;
      // 取消只让本请求不再等；启动是多句共用的，继续跑完。
      const startFailure = await new Promise<DubFailure | null>((resolve, reject) => {
        signal.throwIfAborted();
        const onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        void ensureStarted().then((failure) => {
          signal.removeEventListener("abort", onAbort);
          resolve(failure);
        });
      });
      if (startFailure !== null) return startFailure;
      response = await post();
    }
    return response.ok ? readWav(response) : serviceFailure(response);
  };

  const synthesize = async (
    text: string,
    { signal, timeoutMs }: { readonly signal?: AbortSignal; readonly timeoutMs: number },
  ): Promise<DubResult> => {
    const deadline = AbortSignal.timeout(timeoutMs);
    const cancel = signal ? AbortSignal.any([deadline, signal]) : deadline;
    const timedOut = () => fail(504, "dub_timeout", "timeout");
    if (!(await takeSlot(cancel))) {
      return deadline.aborted ? timedOut() : fail(429, "dub_rate_limited", "busy");
    }
    try {
      return await request(text, cancel);
    } catch {
      return deadline.aborted ? timedOut() : fail(502, "dub_synthesis_failed", "unreachable");
    } finally {
      releaseSlot();
    }
  };

  return {
    async synthesize(
      text: string,
      input: Parameters<typeof synthesize>[1],
    ): Promise<DubSynthesisOutcome> {
      const outcome = await synthesize(text, input);
      if (outcome.ok) return outcome;
      const { messageKey, ...failure } = outcome;
      return {
        ...failure,
        message: options.errorMessage?.(messageKey) ?? DEFAULT_DUB_ERROR_MESSAGES[messageKey],
      };
    },
  };
}
