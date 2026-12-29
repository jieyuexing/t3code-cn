// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date -- Local loopback HTTP bridge and haken subprocess invocation run directly in the Electron main process outside an Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { msg } from "gt-i18n";
import { isDubText, makeDubTtsClient, MAX_DUB_TEXT_CHARS } from "@t3tools/shared/browserDubTts.cn";
import {
  BrowserTranslateCache,
  WarmProviderBalancer,
  fetchPublicImageAsDataUrl,
  isAllowedPublicImageUrl,
  runDesktopOcr,
  splitOcrParagraphs,
} from "@t3tools/shared/browserTranslateSupport.cn";

import { m } from "../../i18n/messages.ts";
import {
  dubErrorMessage,
  imageFetchMessages,
  ocrMessages,
} from "../../i18n/browserBridgeMessages.cn.ts";

const HAKEN_BIN_ENV = "T3CODE_CN_HAKEN_BIN";
const BRIDGE_SERVER_STATE_FILE = "cn-browser-bridge.json";
const HAKEN_TRANSCRIBE_BINARY_ENV = "HAKEN_TRANSCRIBE_BINARY";
const HAKEN_APP_TRANSCRIBE_HELPER = "Applications/haken.app/Contents/Helpers/haken-transcribe";
export const KISS_SCRIPT_PATH_ENV = "T3CODE_CN_KISS_SCRIPT_PATH";
export const X_TRANSLATOR_SCRIPT_PATH_ENV = "T3CODE_CN_X_TRANSLATOR_SCRIPT_PATH";
export const BRIDGE_TOKEN_HEADER = "x-t3-bridge-token";
export const SCRIPTS_LIST_ROUTE = "/v1/scripts";
export const SCRIPTS_ROUTE_PREFIX = "/scripts/";
export const KISS_SCRIPT_ROUTE = "/scripts/kiss-translator-haken.user.js";
export const X_TRANSLATOR_SCRIPT_ROUTE = "/scripts/x-native-translator.user.js";
export const BRIDGE_URL_PLACEHOLDER = "__T3_CN_DEFAULT_BRIDGE_URL__";
const BROWSER_SCRIPTS_DIR_ENV = "T3CODE_CN_BROWSER_SCRIPTS_DIR";
const MANAGED_SCRIPT_FILENAME_RE = /^[a-z0-9._-]+\.user\.js$/i;

const AUTO_TAGS_FILE = "cn-auto-tags.json";
const COMPANY_RULE_TAG = "ETECH";
const CONFIG_CACHE_TTL_MS = 15_000;
const VOCAB_CACHE_TTL_MS = 30_000;
const CONFIG_TIMEOUT_MS = 5_000;
const VOCAB_TIMEOUT_MS = 5_000;
const PRIMARY_TRANSLATE_TIMEOUT_MS = 25_000;
const FALLBACK_TRANSLATE_TIMEOUT_MS = 15_000;
const MAX_TRANSLATE_BODY_BYTES = 128 * 1024;
const MAX_TRANSCRIBE_BODY_BYTES = 2 * 1024 * 1024;
const MAX_DUB_BODY_BYTES = 8 * 1024;
// 覆盖本机配音冷启动加最长一句，与手机端的上限一致。
const DUB_TIMEOUT_MS = 30_000;
// 本机冷加载 SenseVoice 模型实测约 100 秒，热态一秒内完成。
const TRANSCRIBE_TIMEOUT_MS = 120_000;
const TRANSCRIBE_KILL_GRACE_MS = 5_000;
const TRANSCRIBE_LANGUAGES: ReadonlySet<string> = new Set(["auto", "zh", "en", "ja", "ko", "yue"]);
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_SEGMENTS = 200;
const MAX_KEY_CHARS = 256;
const MAX_SEGMENT_CHARS = 4_000;
const MAX_TOTAL_CHARS = 60_000;

const JSON_HEADERS: Readonly<Record<string, string>> = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

const JS_HEADERS: Readonly<Record<string, string>> = {
  "content-type": "text/javascript; charset=utf-8",
  "cache-control": "no-store",
};

export type StudySiteBlock = "unsupported" | "intranet" | "company";
export type HakenHealthState = "ok" | "haken_missing" | "haken_outdated";

export interface HakenBrowserConfig {
  readonly enabled: boolean;
  readonly provider: string;
  readonly fallback_provider: string | null;
  readonly target_language: string;
  readonly display: string;
}

export interface TranslateSegmentInput {
  readonly key: string;
  readonly text: string;
}

export interface TranslateResultSegment {
  readonly key: string;
  readonly text: string;
  readonly detected?: string;
  readonly error?: string;
}

export interface VocabEntry {
  readonly word: string;
  readonly language: string;
  readonly translation: string | null;
  readonly note: string | null;
}

export interface HakenRunInput {
  readonly args: ReadonlyArray<string>;
  readonly stdin?: string;
  readonly timeoutMs: number;
  readonly env: NodeJS.ProcessEnv;
  /** 超时先发的信号；非 SIGKILL 时宽限期后再补 SIGKILL。 */
  readonly killSignal?: NodeJS.Signals;
}

export interface HakenRunResult {
  readonly spawnError?: boolean;
  readonly timedOut: boolean;
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export type HakenCommandRunner = (input: HakenRunInput) => Promise<HakenRunResult>;

export interface BrowserTranslateBridgeOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly stateDir?: string;
  readonly bundledScriptCandidates?: ReadonlyArray<string>;
  readonly bundledXTranslatorScriptCandidates?: ReadonlyArray<string>;
  readonly runHaken?: HakenCommandRunner;
  readonly dubFetch?: typeof fetch;
  readonly now?: () => number;
  readonly isOnBatteryPower?: () => boolean;
  readonly token?: string;
}

export interface ManagedScriptSummary {
  readonly id: string;
  readonly fileName: string;
  readonly name: string;
  readonly version: string | null;
  readonly description: string | null;
  readonly matches: ReadonlyArray<string>;
  readonly url: string;
}

export interface BrowserTranslateBridgeHandle {
  readonly port: number;
  readonly baseUrl: string;
  readonly token: string;
  readonly resolveKissScriptPath: () => string | null;
  readonly resolveXTranslatorScriptPath: () => string | null;
  readonly listManagedScripts: () => ReadonlyArray<ManagedScriptSummary>;
  readonly close: () => Promise<void>;
}

interface AutoTagRule {
  readonly tag?: unknown;
  readonly titlePatterns?: unknown;
}

const isPrivateIpv4 = (host: string): boolean => {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false;
  const [a, b] = parts as [number, number, number, number];
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  );
};

const isIntranetHost = (host: string): boolean => {
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (host.includes(":")) {
    return host === "::1" || /^f[cd]/u.test(host) || host.startsWith("fe80:");
  }
  return isPrivateIpv4(host);
};

/** Company rules hold title keywords, not domains, so both the host and page title are checked. */
export function studySiteBlock(
  pageUrl: string,
  pageTitle: string | undefined,
  companyPatterns: ReadonlyArray<RegExp>,
): StudySiteBlock | null {
  const url = URL.parse(pageUrl);
  if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) {
    return "unsupported";
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/gu, "");
  if (isIntranetHost(host)) return "intranet";
  const matches = (value: string) => companyPatterns.some((pattern) => pattern.test(value));
  if (matches(host) || (pageTitle !== undefined && matches(pageTitle))) return "company";
  return null;
}

function extractCompanyPatterns(raw: unknown): ReadonlyArray<RegExp> {
  if (typeof raw !== "object" || raw === null) return [];
  const rules = (raw as { rules?: unknown }).rules;
  if (!Array.isArray(rules)) return [];
  const patterns: Array<RegExp> = [];
  for (const rule of rules as ReadonlyArray<AutoTagRule>) {
    if (rule?.tag !== COMPANY_RULE_TAG || !Array.isArray(rule.titlePatterns)) continue;
    for (const source of rule.titlePatterns) {
      if (typeof source !== "string" || source.length === 0) continue;
      try {
        patterns.push(new RegExp(source, "iu"));
      } catch {}
    }
  }
  return patterns;
}

function createCompanyPatternsLoader(autoTagsFilePath: string): () => ReadonlyArray<RegExp> {
  let cachedMtimeMs = -1;
  let cachedPatterns: ReadonlyArray<RegExp> = [];
  return () => {
    try {
      const stat = NodeFS.statSync(autoTagsFilePath);
      if (stat.mtimeMs === cachedMtimeMs) return cachedPatterns;
      const content = NodeFS.readFileSync(autoTagsFilePath, "utf8");
      cachedPatterns = extractCompanyPatterns(JSON.parse(content));
      cachedMtimeMs = stat.mtimeMs;
      return cachedPatterns;
    } catch {
      cachedMtimeMs = -1;
      cachedPatterns = [];
      return [];
    }
  };
}

export function createBrowserCompanyPatternsLoader(stateDir: string) {
  return createCompanyPatternsLoader(NodePath.join(stateDir, AUTO_TAGS_FILE));
}

export function normalizeTranslateLanguageTag(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim() ?? "";
  if (trimmed.length === 0) return fallback;
  const lower = trimmed.toLowerCase();
  if (lower === "zh" || lower === "zh-cn" || lower === "zh-sg" || lower === "zh-hans") {
    return "zh-Hans";
  }
  if (lower === "zh-tw" || lower === "zh-hk" || lower === "zh-mo" || lower === "zh-hant") {
    return "zh-Hant";
  }
  if (lower === "auto") return "auto";
  return trimmed;
}

function resolveHakenBinary(env: NodeJS.ProcessEnv): string | null {
  const override = env[HAKEN_BIN_ENV]?.trim();
  const home = env.HOME?.trim() || NodeOS.homedir();
  const usual = home ? [NodePath.join(home, ".local", "bin", "haken")] : [];
  const candidates =
    override !== undefined && override.length > 0
      ? [override]
      : [
          ...usual,
          ...(env.PATH ?? "")
            .split(NodePath.delimiter)
            .flatMap((dir) =>
              dir.length > 0 ? [NodePath.join(dir, "haken"), NodePath.join(dir, "haken.exe")] : [],
            ),
        ];
  for (const candidate of candidates) {
    try {
      NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
      if (NodeFS.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return null;
}

/** 与 `haken transcribe` 查找转写助手的顺序一致（haken docs/CLI.md「Standalone transcription」）。 */
function isTranscribeAvailable(env: NodeJS.ProcessEnv): boolean {
  const haken = resolveHakenBinary(env);
  if (haken === null) return false;
  const isFile = (candidate: string) => {
    try {
      return NodeFS.statSync(candidate).isFile();
    } catch {
      return false;
    }
  };
  try {
    if (isFile(NodePath.join(NodePath.dirname(NodeFS.realpathSync(haken)), "haken-transcribe"))) {
      return true;
    }
  } catch {}
  const explicit = env[HAKEN_TRANSCRIBE_BINARY_ENV];
  if (explicit !== undefined) return NodePath.isAbsolute(explicit) && isFile(explicit);
  const home = env.HOME?.trim();
  return home !== undefined && home.length > 0
    ? isFile(NodePath.join(home, HAKEN_APP_TRANSCRIBE_HELPER))
    : false;
}

function defaultRunHakenCommand(input: HakenRunInput): Promise<HakenRunResult> {
  const binary = resolveHakenBinary(input.env);
  if (binary === null) {
    return Promise.resolve({
      spawnError: true,
      timedOut: false,
      code: null,
      stdout: "",
      stderr: "",
    });
  }
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks: Array<Buffer> = [];
    const stderrChunks: Array<Buffer> = [];

    let escalation: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: HakenRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(escalation);
      resolve(result);
    };

    let child: NodeChildProcess.ChildProcessWithoutNullStreams;
    try {
      child = NodeChildProcess.spawn(binary, [...input.args], {
        env: input.env,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch {
      finish({ spawnError: true, timedOut: false, code: null, stdout: "", stderr: "" });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      const signal = input.killSignal ?? "SIGKILL";
      child.kill(signal);
      if (signal !== "SIGKILL") {
        escalation = setTimeout(() => child.kill("SIGKILL"), TRANSCRIBE_KILL_GRACE_MS);
      }
    }, input.timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdoutBytes >= MAX_OUTPUT_BYTES) return;
      const remaining = MAX_OUTPUT_BYTES - stdoutBytes;
      const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
      stdoutChunks.push(slice);
      stdoutBytes += slice.byteLength;
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrBytes >= MAX_OUTPUT_BYTES) return;
      const remaining = MAX_OUTPUT_BYTES - stderrBytes;
      const slice = chunk.subarray(0, Math.min(chunk.byteLength, remaining));
      stderrChunks.push(slice);
      stderrBytes += slice.byteLength;
    });
    child.on("error", () => {
      finish({ spawnError: true, timedOut: false, code: null, stdout: "", stderr: "" });
    });
    child.on("close", (code) => {
      finish({
        timedOut,
        code,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });

    child.stdin.on("error", () => undefined);
    if (input.stdin !== undefined) {
      child.stdin.end(input.stdin);
    } else {
      child.stdin.end();
    }
  });
}

type HakenParseResult =
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | { readonly ok: false; readonly code: string; readonly message: string };

function storageFailureMessage(code: string): string | undefined {
  switch (code) {
    case "store_migration_required":
      return m(msg("Stored data must be migrated before it can be used"));
    case "config_requires_newer_haken":
    case "store_requires_newer_haken":
      return m(msg("The local components need an update to read these settings or data"));
    default:
      return undefined;
  }
}

function interpretHakenRun(
  result: HakenRunResult,
  timeoutMessage: string,
  failedMessage: string,
): HakenParseResult {
  if (result.spawnError) {
    return {
      ok: false,
      code: "haken_missing",
      message: m(msg("Browser translation is unavailable on this Mac")),
    };
  }
  if (result.timedOut) {
    return { ok: false, code: "haken_timeout", message: timeoutMessage };
  }
  if (
    result.stdout.trim() === "" &&
    (result.code === 2 || /unrecognized subcommand/iu.test(result.stderr))
  ) {
    return {
      ok: false,
      code: "haken_outdated",
      message: m(msg("The local version does not support browser translation")),
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout.trim());
  } catch {
    return {
      ok: false,
      code: "haken_bad_output",
      message: m(msg("The response was not valid JSON")),
    };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      code: "haken_bad_output",
      message: m(msg("The response was not a JSON object")),
    };
  }
  const record = parsed as Record<string, unknown>;
  if (record.schema_version !== undefined && record.schema_version !== 1) {
    return {
      ok: false,
      code: "haken_bad_output",
      message: m(msg("The response format version is unsupported")),
    };
  }
  if (result.code === 0) {
    return { ok: true, data: record };
  }
  const errorCode = typeof record.error_code === "string" ? record.error_code : "translate_failed";
  return {
    ok: false,
    code: errorCode,
    message: storageFailureMessage(errorCode) ?? failedMessage,
  };
}

function parseBrowserConfig(record: Record<string, unknown>): HakenBrowserConfig | null {
  if (typeof record.enabled !== "boolean") return null;
  const provider = typeof record.provider === "string" ? record.provider.trim() : "";
  const rawFallback =
    typeof record.fallback_provider === "string" ? record.fallback_provider.trim() : null;
  const fallbackProvider =
    rawFallback !== null && rawFallback.length > 0 && rawFallback !== "off" ? rawFallback : null;
  const targetLanguage =
    typeof record.target_language === "string" && record.target_language.trim().length > 0
      ? record.target_language.trim()
      : "zh-Hans";
  const display =
    typeof record.display === "string" && record.display.trim().length > 0
      ? record.display.trim()
      : "bilingual";
  return {
    enabled: record.enabled,
    provider,
    fallback_provider: fallbackProvider,
    target_language: targetLanguage,
    display,
  };
}

interface TranslateSegmentOutcome {
  readonly key: string;
  readonly ok: boolean;
  readonly text: string;
  readonly detected?: string;
  readonly error?: string;
}

// KISS 用这五个逐句错误原值决定是否继续翻译。仅透传这些固定值。
const RECOVERABLE_SEGMENT_ERRORS: ReadonlySet<string> = new Set([
  "model response is not a JSON array of translations",
  "model returned empty content",
  "model output truncated",
  "model response missed this segment",
  "model output too long",
]);

function parseHakenTranslateResults(
  record: Record<string, unknown>,
  expectedSegments: ReadonlyArray<TranslateSegmentInput>,
): Array<TranslateSegmentOutcome> | null {
  if (!Array.isArray(record.results)) return null;
  const byKey = new Map<string, Record<string, unknown>>();
  for (const item of record.results) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    if (typeof entry.key === "string") {
      byKey.set(entry.key, entry);
    }
  }
  return expectedSegments.map((segment) => {
    const entry = byKey.get(segment.key);
    if (!entry) {
      return { key: segment.key, ok: false, text: "", error: "missing_segment_result" };
    }
    const status = typeof entry.status === "string" ? entry.status : "failed";
    const translation = typeof entry.translation === "string" ? entry.translation : null;
    const detected = typeof entry.detected === "string" ? entry.detected : undefined;
    if (status === "ok" && translation !== null) {
      return {
        key: segment.key,
        ok: true,
        text: translation,
        ...(detected !== undefined ? { detected } : {}),
      };
    }
    if (typeof entry.error === "string" && RECOVERABLE_SEGMENT_ERRORS.has(entry.error)) {
      return { key: segment.key, ok: false, text: "", error: entry.error };
    }
    const error =
      status === "denied"
        ? m(msg("Check global sharing and sharing for lookups."))
        : status === "quota"
          ? m(msg("Translation quota reached"))
          : status === "timeout"
            ? m(msg("Translation timed out"))
            : m(msg("Could not translate this segment"));
    return { key: segment.key, ok: false, text: "", error };
  });
}

function parseVocabEntries(record: Record<string, unknown>): ReadonlyArray<VocabEntry> | null {
  if (!Array.isArray(record.entries)) return null;
  const entries: Array<VocabEntry> = [];
  for (const raw of record.entries) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.word !== "string" || item.word.length === 0) continue;
    entries.push({
      word: item.word,
      language: typeof item.language === "string" ? item.language : "en",
      translation: typeof item.translation === "string" ? item.translation : null,
      note: typeof item.note === "string" ? item.note : null,
    });
  }
  return entries;
}

interface ValidatedTextTranslateBody {
  readonly mode: "text";
  readonly from: string;
  readonly to: string | undefined;
  readonly pageUrl: string;
  readonly pageTitle: string | undefined;
  readonly contentType?: "subtitle";
  readonly segments: ReadonlyArray<TranslateSegmentInput>;
}

interface ValidatedImageTranslateBody {
  readonly mode: "image";
  readonly from: string;
  readonly to: string | undefined;
  readonly pageUrl: string;
  readonly pageTitle: string | undefined;
  readonly imageUrl?: string;
  readonly imageDataUrl?: string;
}

type ValidatedTranslateBody = ValidatedTextTranslateBody | ValidatedImageTranslateBody;

function validateTranslateBody(
  raw: unknown,
):
  | { readonly ok: true; readonly body: ValidatedTranslateBody }
  | { readonly ok: false; readonly message: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {
      ok: false,
      message: m(msg("The request body must be a JSON object")),
    };
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.pageUrl !== "string" || obj.pageUrl.trim().length === 0) {
    return {
      ok: false,
      message: m(msg("Missing required field: pageUrl")),
    };
  }
  if (obj.pageTitle !== undefined && typeof obj.pageTitle !== "string") {
    return {
      ok: false,
      message: m(msg("pageTitle must be a string")),
    };
  }
  if (obj.from !== undefined && typeof obj.from !== "string") {
    return {
      ok: false,
      message: m(msg("from must be a string")),
    };
  }
  if (obj.to !== undefined && typeof obj.to !== "string") {
    return {
      ok: false,
      message: m(msg("to must be a string")),
    };
  }
  if (obj.mode === "image") {
    const imageUrl = typeof obj.imageUrl === "string" ? obj.imageUrl.trim() : "";
    const imageDataUrl = typeof obj.imageDataUrl === "string" ? obj.imageDataUrl.trim() : "";
    if (!imageUrl && !imageDataUrl) {
      return {
        ok: false,
        message: m(msg("Image translation requires imageUrl or imageDataUrl")),
      };
    }
    if (imageUrl && !isAllowedPublicImageUrl(imageUrl)) {
      return {
        ok: false,
        message: m(msg("imageUrl must be a public HTTPS image URL")),
      };
    }
    if (imageDataUrl && !/^data:image\/[a-z0-9.+-]+;base64,/i.test(imageDataUrl)) {
      return {
        ok: false,
        message: m(msg("imageDataUrl has an invalid format")),
      };
    }
    return {
      ok: true,
      body: {
        mode: "image",
        from: normalizeTranslateLanguageTag(obj.from, "auto"),
        to: obj.to !== undefined && obj.to.trim().length > 0 ? obj.to.trim() : undefined,
        pageUrl: obj.pageUrl.trim(),
        pageTitle: obj.pageTitle,
        ...(imageUrl ? { imageUrl } : {}),
        ...(imageDataUrl ? { imageDataUrl } : {}),
      },
    };
  }
  if (
    !Array.isArray(obj.segments) ||
    obj.segments.length === 0 ||
    obj.segments.length > MAX_SEGMENTS
  ) {
    return {
      ok: false,
      message: m(msg`segments must contain 1–${{ max: String(MAX_SEGMENTS) }} entries`),
    };
  }
  const seenKeys = new Set<string>();
  const segments: Array<TranslateSegmentInput> = [];
  let totalChars = 0;
  for (const rawSegment of obj.segments) {
    if (typeof rawSegment !== "object" || rawSegment === null || Array.isArray(rawSegment)) {
      return {
        ok: false,
        message: m(msg("Each segment must be an object")),
      };
    }
    const seg = rawSegment as Record<string, unknown>;
    if (typeof seg.key !== "string" || seg.key.length === 0 || seg.key.length > MAX_KEY_CHARS) {
      return {
        ok: false,
        message: m(msg("segment.key must be 1–256 characters long")),
      };
    }
    if (seenKeys.has(seg.key)) {
      return {
        ok: false,
        message: m(msg("segment.key must be unique")),
      };
    }
    seenKeys.add(seg.key);
    if (
      typeof seg.text !== "string" ||
      seg.text.length === 0 ||
      seg.text.length > MAX_SEGMENT_CHARS
    ) {
      return {
        ok: false,
        message: m(msg("segment.text must be 1–4000 characters long")),
      };
    }
    totalChars += seg.text.length;
    if (totalChars > MAX_TOTAL_CHARS) {
      return {
        ok: false,
        message: m(msg("segments exceed the 60,000-character limit")),
      };
    }
    segments.push({ key: seg.key, text: seg.text });
  }
  return {
    ok: true,
    body: {
      mode: "text",
      from: normalizeTranslateLanguageTag(obj.from, "auto"),
      to: obj.to !== undefined && obj.to.trim().length > 0 ? obj.to.trim() : undefined,
      pageUrl: obj.pageUrl.trim(),
      pageTitle: obj.pageTitle,
      ...(obj.contentType === "subtitle" ? { contentType: "subtitle" as const } : {}),
      segments,
    },
  };
}

export interface TranscriptSegment {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

interface ValidatedTranscribeBody {
  readonly language: string;
  readonly pageUrl: string;
  readonly pageTitle: string | undefined;
  readonly audio: Buffer;
}

function validateTranscribeBody(
  raw: unknown,
):
  | { readonly ok: true; readonly body: ValidatedTranscribeBody }
  | { readonly ok: false; readonly message: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {
      ok: false,
      message: m(msg("The request body must be a JSON object")),
    };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.format !== "wav") {
    return {
      ok: false,
      message: m(msg("Only WAV is supported")),
    };
  }
  if (typeof obj.pageUrl !== "string" || obj.pageUrl.trim().length === 0) {
    return {
      ok: false,
      message: m(msg("Missing required field: pageUrl")),
    };
  }
  if (obj.pageTitle !== undefined && typeof obj.pageTitle !== "string") {
    return {
      ok: false,
      message: m(msg("pageTitle must be a string")),
    };
  }
  if (obj.language !== undefined && typeof obj.language !== "string") {
    return {
      ok: false,
      message: m(msg("language must be a string")),
    };
  }
  const language = (obj.language?.trim().split(/[-_]/u)[0] ?? "").toLowerCase() || "en";
  if (!TRANSCRIBE_LANGUAGES.has(language)) {
    return {
      ok: false,
      message: m(
        msg`Supported language values: ${{ languages: [...TRANSCRIBE_LANGUAGES].join("/") }}`,
      ),
    };
  }
  if (typeof obj.audio !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/u.test(obj.audio)) {
    return {
      ok: false,
      message: m(msg("audio must be a base64-encoded WAV")),
    };
  }
  const audio = Buffer.from(obj.audio, "base64");
  if (
    audio.byteLength < 12 ||
    audio.toString("latin1", 0, 4) !== "RIFF" ||
    audio.toString("latin1", 8, 12) !== "WAVE"
  ) {
    return {
      ok: false,
      message: m(msg("audio is not a WAV file")),
    };
  }
  return {
    ok: true,
    body: { language, pageUrl: obj.pageUrl.trim(), pageTitle: obj.pageTitle, audio },
  };
}

function transcribeFailureMessage(result: HakenRunResult, code: string, reported: unknown): string {
  if (code === "read_denied") {
    return m(msg("Check global sharing and sharing for voice."));
  }
  const storageMessage = storageFailureMessage(code);
  if (storageMessage !== undefined) return storageMessage;
  if (code === "operation_failed" || code === "transcribe_failed") {
    const missingHelper = "haken-transcribe helper missing: looked beside haken";
    if (
      (typeof reported === "string" && reported.startsWith(missingHelper)) ||
      result.stderr.split(/\r?\n/u).some((line) => line.startsWith(missingHelper))
    ) {
      return m(msg("The local transcription component is missing"));
    }
    if (
      result.code === 2 &&
      result.stdout.trim() === "" &&
      /^error: unrecognized subcommand ['"]transcribe['"]\r?$/mu.test(result.stderr)
    ) {
      return m(msg("The local version does not support transcription"));
    }
  }
  return m(msg("Could not transcribe the audio"));
}

function interpretTranscribeRun(result: HakenRunResult):
  | { readonly ok: true; readonly segments: ReadonlyArray<TranscriptSegment> }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly message: string;
    } {
  if (result.spawnError) {
    return {
      ok: false,
      status: 503,
      code: "haken_missing",
      message: m(msg("Transcription is unavailable on this Mac")),
    };
  }
  if (result.timedOut) {
    return {
      ok: false,
      status: 504,
      code: "transcribe_timeout",
      message: m(msg("Transcription timed out")),
    };
  }
  let record: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(result.stdout.trim());
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      record = parsed as Record<string, unknown>;
    }
  } catch {}
  if (result.code !== 0) {
    const code = typeof record?.error_code === "string" ? record.error_code : "transcribe_failed";
    return {
      ok: false,
      status: 503,
      code,
      message: transcribeFailureMessage(result, code, record?.error),
    };
  }
  if (record === null || !Array.isArray(record.segments)) {
    return {
      ok: false,
      status: 502,
      code: "haken_bad_output",
      message: m(msg("The transcription response did not include any segments")),
    };
  }
  const segments: Array<TranscriptSegment> = [];
  for (const item of record.segments) {
    if (typeof item !== "object" || item === null) continue;
    const { start, end, text } = item as Record<string, unknown>;
    if (
      typeof start === "number" &&
      typeof end === "number" &&
      Number.isFinite(start) &&
      Number.isFinite(end) &&
      typeof text === "string"
    ) {
      segments.push({ start, end, text });
    }
  }
  return { ok: true, segments };
}

function timingSafeTokenMatches(candidate: string | undefined, expected: string): boolean {
  if (typeof candidate !== "string") return false;
  const candidateBuf = Buffer.from(candidate, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (candidateBuf.byteLength !== expectedBuf.byteLength) return false;
  return NodeCrypto.timingSafeEqual(candidateBuf, expectedBuf);
}

function readJsonBody(
  req: NodeHttp.IncomingMessage,
  maxBytes: number,
): Promise<
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly tooLarge: boolean; readonly message: string }
> {
  return new Promise((resolve) => {
    const chunks: Array<Buffer> = [];
    let total = 0;
    let failed = false;

    req.on("data", (chunk: Buffer) => {
      if (failed) return;
      total += chunk.byteLength;
      if (total > maxBytes) {
        failed = true;
        resolve({
          ok: false,
          tooLarge: true,
          message: m(
            msg`The request body exceeds the ${{ limit: String(Math.round(maxBytes / 1024)) }} KiB limit`,
          ),
        });
        // 这里销毁请求会在客户端读到 413 前重置连接；剩余请求体由 Node 丢弃。
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (failed) return;
      try {
        resolve({ ok: true, data: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
      } catch {
        resolve({
          ok: false,
          tooLarge: false,
          message: m(msg("The request body is not valid JSON")),
        });
      }
    });
    req.on("error", () => {
      if (failed) return;
      failed = true;
      resolve({
        ok: false,
        tooLarge: false,
        message: m(msg("Couldn’t read the request body")),
      });
    });
  });
}

function sendJson(res: NodeHttp.ServerResponse, statusCode: number, body: unknown): void {
  res.writeHead(statusCode, JSON_HEADERS);
  res.end(JSON.stringify(body));
}

function isSafeManagedScriptFileName(fileName: string): boolean {
  return MANAGED_SCRIPT_FILENAME_RE.test(fileName) && !fileName.includes("..");
}

function readUserscriptHead(filePath: string): string {
  const fd = NodeFS.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(8192);
    const bytesRead = NodeFS.readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } finally {
    NodeFS.closeSync(fd);
  }
}

function parseManagedScriptMetadata(
  filePath: string,
  fileName: string,
  baseUrl: string,
): ManagedScriptSummary {
  const head = readUserscriptHead(filePath);
  const blockMatch = head.match(/\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/);
  const block = blockMatch?.[1] ?? head;
  const pickOne = (tag: string): string | null => {
    const match = block.match(new RegExp(`^//\\s*@${tag}[ \\t]+(.+)$`, "m"));
    return match?.[1]?.trim() || null;
  };
  const matches: Array<string> = [];
  for (const match of block.matchAll(/^\/\/\s*@match[ \t]+(.+)$/gm)) {
    const value = match[1]?.trim();
    if (value) matches.push(value);
  }
  const id = fileName.replace(/\.user\.js$/i, "");
  return {
    id,
    fileName,
    name: pickOne("name") ?? id,
    version: pickOne("version"),
    description: pickOne("description"),
    matches,
    url: `${baseUrl}${SCRIPTS_ROUTE_PREFIX}${fileName}`,
  };
}

function collectManagedScriptFiles(input: {
  readonly env: NodeJS.ProcessEnv;
  readonly home: string;
  readonly stateDir: string;
  readonly bundledScriptCandidates?: ReadonlyArray<string>;
  readonly bundledXTranslatorScriptCandidates?: ReadonlyArray<string>;
}): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  const register = (fileName: string, filePath: string | undefined) => {
    if (!filePath || found.has(fileName) || !isSafeManagedScriptFileName(fileName)) return;
    try {
      if (NodeFS.statSync(filePath).isFile()) {
        found.set(fileName, filePath);
      }
    } catch {}
  };

  const kissOverride = input.env[KISS_SCRIPT_PATH_ENV]?.trim();
  if (kissOverride) register("kiss-translator-haken.user.js", kissOverride);
  const xOverride = input.env[X_TRANSLATOR_SCRIPT_PATH_ENV]?.trim();
  if (xOverride) register("x-native-translator.user.js", xOverride);

  const customDir = input.env[BROWSER_SCRIPTS_DIR_ENV]?.trim();
  const dirs = [
    ...(customDir ? [customDir] : []),
    NodePath.join(input.home, ".local", "share", "t3code-cn", "browser-scripts"),
    NodePath.join(input.stateDir, "cn-browser-extensions", "scripts"),
  ];
  for (const dir of dirs) {
    try {
      const entries = NodeFS.readdirSync(dir).sort();
      for (const name of entries) {
        if (isSafeManagedScriptFileName(name)) {
          register(name, NodePath.join(dir, name));
        }
      }
    } catch {}
  }

  for (const candidate of input.bundledScriptCandidates ?? []) {
    register("kiss-translator-haken.user.js", candidate);
  }
  for (const candidate of input.bundledXTranslatorScriptCandidates ?? []) {
    register("x-native-translator.user.js", candidate);
  }

  return found;
}

function resolveManagedScriptFilePath(input: {
  readonly env: NodeJS.ProcessEnv;
  readonly envVarName: string;
  readonly home: string;
  readonly stateDir: string;
  readonly fileName: string;
  readonly bundledScriptCandidates?: ReadonlyArray<string>;
}): string | null {
  const override = input.env[input.envVarName]?.trim();
  const customDir = input.env[BROWSER_SCRIPTS_DIR_ENV]?.trim();
  const candidates =
    override !== undefined && override.length > 0
      ? [override]
      : [
          ...(input.bundledScriptCandidates ?? []),
          ...(customDir ? [NodePath.join(customDir, input.fileName)] : []),
          NodePath.join(
            input.home,
            ".local",
            "share",
            "t3code-cn",
            "browser-scripts",
            input.fileName,
          ),
          NodePath.join(input.stateDir, "cn-browser-extensions", "scripts", input.fileName),
        ];
  for (const candidate of candidates) {
    try {
      if (NodeFS.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return null;
}

interface BridgeServerState {
  readonly port: number;
}

function readRememberedPort(filePath: string): number | null {
  try {
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(filePath, "utf8"));
    const port = (parsed as { port?: unknown } | null)?.port;
    return typeof port === "number" && Number.isInteger(port) && port >= 1024 && port <= 65535
      ? port
      : null;
  } catch {
    return null;
  }
}

function listenOnLoopback(server: NodeHttp.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("Bridge failed to bind to 127.0.0.1"));
        return;
      }
      resolve(address.port);
    });
  });
}

export async function startBrowserTranslateBridge(
  options: BrowserTranslateBridgeOptions = {},
): Promise<BrowserTranslateBridgeHandle> {
  const env = options.env ?? process.env;
  const home = env.HOME?.trim() || NodeOS.homedir();
  const stateDir = options.stateDir ?? NodePath.join(home, ".t3", "userdata");
  const runHaken = options.runHaken ?? defaultRunHakenCommand;
  const now = options.now ?? (() => Date.now());
  const isOnBatteryPower = options.isOnBatteryPower ?? (() => false);
  const token = options.token ?? NodeCrypto.randomBytes(32).toString("hex");
  const loadCompanyPatterns = createBrowserCompanyPatternsLoader(stateDir);
  const translateCache = new BrowserTranslateCache({
    filePath: NodePath.join(stateDir, "cn-browser-translate-cache.json"),
  });
  const providerBalancer = new WarmProviderBalancer({ now });
  const dubTts = makeDubTtsClient({
    env,
    fetch: options.dubFetch,
    now,
    errorMessage: dubErrorMessage,
  });

  let cachedConfig: { readonly value: HakenBrowserConfig; readonly expiresAt: number } | null =
    null;
  let transcribeBusy = false;
  let cachedVocab: {
    readonly value: ReadonlyArray<VocabEntry>;
    readonly expiresAt: number;
  } | null = null;

  const fetchBrowserConfig = async (): Promise<
    | { readonly ok: true; readonly config: HakenBrowserConfig }
    | {
        readonly ok: false;
        readonly haken: Exclude<HakenHealthState, "ok"> | "error";
        readonly code: string;
        readonly message: string;
      }
  > => {
    const current = now();
    if (cachedConfig !== null && current < cachedConfig.expiresAt) {
      return { ok: true, config: cachedConfig.value };
    }
    const raw = await runHaken({
      args: ["browser", "config", "--json"],
      timeoutMs: CONFIG_TIMEOUT_MS,
      env,
    });
    const parsed = interpretHakenRun(
      raw,
      m(msg("Reading browser translation settings timed out")),
      m(msg("Could not read browser translation settings")),
    );
    if (!parsed.ok) {
      const hakenState =
        parsed.code === "haken_missing" || parsed.code === "haken_outdated" ? parsed.code : "error";
      return { ok: false, haken: hakenState, code: parsed.code, message: parsed.message };
    }
    const config = parseBrowserConfig(parsed.data);
    if (config === null) {
      return {
        ok: false,
        haken: "error",
        code: "haken_bad_output",
        message: m(msg("Browser translation settings are incomplete")),
      };
    }
    cachedConfig = { value: config, expiresAt: current + CONFIG_CACHE_TTL_MS };
    return { ok: true, config };
  };

  const fetchVocabList = async (): Promise<
    | { readonly ok: true; readonly entries: ReadonlyArray<VocabEntry> }
    | { readonly ok: false; readonly code: string; readonly message: string }
  > => {
    const current = now();
    if (cachedVocab !== null && current < cachedVocab.expiresAt) {
      return { ok: true, entries: cachedVocab.value };
    }
    const raw = await runHaken({
      args: ["vocab", "list", "--json"],
      timeoutMs: VOCAB_TIMEOUT_MS,
      env,
    });
    const parsed = interpretHakenRun(
      raw,
      m(msg("Reading saved words timed out")),
      m(msg("Could not read saved words")),
    );
    if (!parsed.ok) {
      return parsed.code === "read_denied"
        ? {
            ...parsed,
            message: m(msg("Reading saved words requires global sharing and sharing for lookups")),
          }
        : parsed;
    }
    const entries = parseVocabEntries(parsed.data);
    if (entries === null) {
      return {
        ok: false,
        code: "haken_bad_output",
        message: m(msg("The vocabulary response did not include a word list")),
      };
    }
    cachedVocab = { value: entries, expiresAt: current + VOCAB_CACHE_TTL_MS };
    return { ok: true, entries };
  };

  const callTranslateProvider = async (input: {
    readonly from: string;
    readonly to: string;
    readonly provider: string;
    readonly segments: ReadonlyArray<TranslateSegmentInput>;
    readonly timeoutMs: number;
  }) => {
    const raw = await runHaken({
      args: ["translate", "--json"],
      stdin: JSON.stringify({
        from: input.from,
        to: input.to,
        provider: input.provider,
        segments: input.segments,
      }),
      timeoutMs: input.timeoutMs,
      env,
    });
    const parsed = interpretHakenRun(
      raw,
      m(msg("Translation timed out")),
      m(msg("Could not translate the text")),
    );
    if (!parsed.ok) {
      return parsed.code === "translate_invalid_input"
        ? { ...parsed, message: m(msg("Invalid translation input")) }
        : parsed;
    }
    const results = parseHakenTranslateResults(parsed.data, input.segments);
    if (results === null) {
      return {
        ok: false as const,
        code: "haken_bad_output",
        message: m(msg("The translation response did not include a list of results")),
      };
    }
    return { ok: true as const, results };
  };

  const resolveScriptPath = () =>
    resolveManagedScriptFilePath({
      env,
      envVarName: KISS_SCRIPT_PATH_ENV,
      home,
      stateDir,
      fileName: "kiss-translator-haken.user.js",
      ...(options.bundledScriptCandidates
        ? { bundledScriptCandidates: options.bundledScriptCandidates }
        : {}),
    });

  const resolveXTranslatorScriptPath = () =>
    resolveManagedScriptFilePath({
      env,
      envVarName: X_TRANSLATOR_SCRIPT_PATH_ENV,
      home,
      stateDir,
      fileName: "x-native-translator.user.js",
      ...(options.bundledXTranslatorScriptCandidates
        ? { bundledScriptCandidates: options.bundledXTranslatorScriptCandidates }
        : {}),
    });

  const listManagedScripts = (): ReadonlyArray<ManagedScriptSummary> => {
    const files = collectManagedScriptFiles({
      env,
      home,
      stateDir,
      ...(options.bundledScriptCandidates
        ? { bundledScriptCandidates: options.bundledScriptCandidates }
        : {}),
      ...(options.bundledXTranslatorScriptCandidates
        ? { bundledXTranslatorScriptCandidates: options.bundledXTranslatorScriptCandidates }
        : {}),
    });
    const list: Array<ManagedScriptSummary> = [];
    for (const [fileName, filePath] of [...files.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      try {
        list.push(parseManagedScriptMetadata(filePath, fileName, baseUrl));
      } catch {}
    }
    return list;
  };

  const resolveManagedScriptByFileName = (fileName: string): string | null => {
    if (!isSafeManagedScriptFileName(fileName)) return null;
    if (fileName === "kiss-translator-haken.user.js") return resolveScriptPath();
    if (fileName === "x-native-translator.user.js") return resolveXTranslatorScriptPath();
    return (
      collectManagedScriptFiles({
        env,
        home,
        stateDir,
        ...(options.bundledScriptCandidates
          ? { bundledScriptCandidates: options.bundledScriptCandidates }
          : {}),
        ...(options.bundledXTranslatorScriptCandidates
          ? { bundledXTranslatorScriptCandidates: options.bundledXTranslatorScriptCandidates }
          : {}),
      }).get(fileName) ?? null
    );
  };

  let baseUrl = "";

  const handleRequest = async (
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
  ): Promise<void> => {
    const headerValue = req.headers[BRIDGE_TOKEN_HEADER];
    const presentedToken = Array.isArray(headerValue) ? headerValue[0] : headerValue;
    if (!timingSafeTokenMatches(presentedToken, token)) {
      sendJson(res, 403, {
        schema_version: 1,
        status: "error",
        code: "forbidden",
        message: m(msg("Only the built-in Violentmonkey extension can make this request")),
      });
      return;
    }

    const requestUrl = URL.parse(req.url ?? "/", "http://127.0.0.1");
    if (requestUrl === null) {
      sendJson(res, 400, {
        schema_version: 1,
        status: "error",
        code: "translate_invalid_input",
        message: m(msg("Invalid request path")),
      });
      return;
    }
    const { pathname } = requestUrl;

    if (req.method === "GET" && pathname === "/v1/health") {
      const configOutcome = await fetchBrowserConfig();
      if (!configOutcome.ok) {
        const haken: HakenHealthState =
          configOutcome.haken === "haken_missing"
            ? "haken_missing"
            : configOutcome.haken === "haken_outdated"
              ? "haken_outdated"
              : "haken_outdated";
        sendJson(res, 200, {
          schema_version: 1,
          status: "ok",
          haken,
          config: null,
          capabilities: { transcribe: isTranscribeAvailable(env) },
        });
        return;
      }
      sendJson(res, 200, {
        schema_version: 1,
        status: "ok",
        haken: "ok",
        config: configOutcome.config,
        capabilities: { transcribe: isTranscribeAvailable(env) },
      });
      return;
    }

    // 形状与手机端的 /v1/dub 一致；voice 不看，本机只有一个音色。
    if (req.method === "POST" && pathname === "/v1/dub") {
      const cancel = new AbortController();
      res.once("close", () => cancel.abort());
      const bodyResult = await readJsonBody(req, MAX_DUB_BODY_BYTES);
      const text = bodyResult.ok
        ? (bodyResult.data as { readonly text?: unknown } | null)?.text
        : undefined;
      if (!isDubText(text)) {
        sendJson(res, !bodyResult.ok && bodyResult.tooLarge ? 413 : 400, {
          schema_version: 1,
          status: "error",
          code: "dub_invalid_input",
          message: bodyResult.ok
            ? m(msg`text must be 1–${{ max: String(MAX_DUB_TEXT_CHARS) }} characters long`)
            : bodyResult.message,
        });
        return;
      }
      const outcome = await dubTts.synthesize(text, {
        signal: cancel.signal,
        timeoutMs: DUB_TIMEOUT_MS,
      });
      sendJson(
        res,
        outcome.ok ? 200 : outcome.status,
        outcome.ok
          ? { schema_version: 1, status: "ok", audio: outcome.audio }
          : { schema_version: 1, status: "error", code: outcome.code, message: outcome.message },
      );
      return;
    }

    if (req.method === "POST" && pathname === "/v1/transcribe") {
      const bodyResult = await readJsonBody(req, MAX_TRANSCRIBE_BODY_BYTES);
      if (!bodyResult.ok) {
        sendJson(res, bodyResult.tooLarge ? 413 : 400, {
          schema_version: 1,
          status: "error",
          code: bodyResult.tooLarge ? "transcribe_too_large" : "transcribe_invalid_input",
          message: bodyResult.message,
        });
        return;
      }
      const validated = validateTranscribeBody(bodyResult.data);
      if (!validated.ok) {
        sendJson(res, 400, {
          schema_version: 1,
          status: "error",
          code: "transcribe_invalid_input",
          message: validated.message,
        });
        return;
      }
      const { body } = validated;
      const blocked = studySiteBlock(body.pageUrl, body.pageTitle, loadCompanyPatterns());
      if (blocked !== null) {
        sendJson(res, 200, { schema_version: 1, status: "skipped", reason: blocked, segments: [] });
        return;
      }
      // haken 自身也用文件租约串行 ASR；这里直接拒绝，避免排队音频落盘。
      if (transcribeBusy) {
        sendJson(res, 429, {
          schema_version: 1,
          status: "error",
          code: "transcribe_busy",
          message: m(msg("Local transcription is busy. Try again shortly.")),
        });
        return;
      }
      transcribeBusy = true;
      let tempDir: string | null = null;
      let outcome: ReturnType<typeof interpretTranscribeRun>;
      try {
        tempDir = await NodeFS.promises.mkdtemp(
          NodePath.join(NodeOS.tmpdir(), "t3code-cn-transcribe-"),
        );
        const audioPath = NodePath.join(tempDir, "audio.wav");
        await NodeFS.promises.writeFile(audioPath, body.audio, { mode: 0o600 });
        outcome = interpretTranscribeRun(
          await runHaken({
            args: [
              "--caller",
              "kiss-translator",
              "transcribe",
              "--file",
              audioPath,
              "--language",
              body.language,
              "--json",
            ],
            timeoutMs: TRANSCRIBE_TIMEOUT_MS,
            killSignal: "SIGTERM",
            env,
          }),
        );
      } finally {
        transcribeBusy = false;
        if (tempDir !== null) {
          await NodeFS.promises.rm(tempDir, { recursive: true, force: true });
        }
      }
      if (!outcome.ok) {
        sendJson(res, outcome.status, {
          schema_version: 1,
          status: "error",
          code: outcome.code,
          message: outcome.message,
        });
        return;
      }
      sendJson(res, 200, { schema_version: 1, status: "ok", segments: outcome.segments });
      return;
    }

    if (req.method === "GET" && pathname === "/v1/vocab") {
      const pageUrl = requestUrl.searchParams.get("pageUrl")?.trim() ?? "";
      const pageTitle = requestUrl.searchParams.get("pageTitle") ?? undefined;
      if (pageUrl.length > 0) {
        const blocked = studySiteBlock(pageUrl, pageTitle, loadCompanyPatterns());
        if (blocked !== null) {
          sendJson(res, 200, {
            schema_version: 1,
            status: "skipped",
            reason: blocked,
          });
          return;
        }
      }
      const vocabOutcome = await fetchVocabList();
      if (!vocabOutcome.ok) {
        sendJson(res, 200, {
          schema_version: 1,
          status: "error",
          code: vocabOutcome.code,
          message: vocabOutcome.message,
        });
        return;
      }
      sendJson(res, 200, {
        schema_version: 1,
        status: "ok",
        entries: vocabOutcome.entries,
      });
      return;
    }

    if (req.method === "POST" && pathname === "/v1/translate") {
      const bodyResult = await readJsonBody(req, MAX_TRANSLATE_BODY_BYTES);
      if (!bodyResult.ok) {
        sendJson(res, 400, {
          schema_version: 1,
          status: "error",
          code: "translate_invalid_input",
          message: bodyResult.message,
        });
        return;
      }
      const validated = validateTranslateBody(bodyResult.data);
      if (!validated.ok) {
        sendJson(res, 400, {
          schema_version: 1,
          status: "error",
          code: "translate_invalid_input",
          message: validated.message,
        });
        return;
      }
      const { body } = validated;
      const blocked = studySiteBlock(body.pageUrl, body.pageTitle, loadCompanyPatterns());
      if (blocked !== null) {
        sendJson(res, 200, {
          schema_version: 1,
          status: "skipped",
          reason: blocked,
        });
        return;
      }
      const configOutcome = await fetchBrowserConfig();
      if (!configOutcome.ok) {
        sendJson(res, 200, {
          schema_version: 1,
          status: "error",
          code: configOutcome.code,
          message: configOutcome.message,
        });
        return;
      }
      const { config } = configOutcome;
      if (!config.enabled) {
        sendJson(res, 200, {
          schema_version: 1,
          status: "skipped",
          reason: "disabled",
        });
        return;
      }
      const primaryProvider = config.provider;
      if (!primaryProvider || primaryProvider === "off") {
        sendJson(res, 200, {
          schema_version: 1,
          status: "error",
          code: "translate_failed",
          message: m(msg("Browser translation is not configured")),
        });
        return;
      }
      const to = normalizeTranslateLanguageTag(body.to, config.target_language || "zh-Hans");
      const fallbackProvider =
        config.fallback_provider &&
        config.fallback_provider !== "off" &&
        config.fallback_provider !== primaryProvider
          ? config.fallback_provider
          : null;

      const translateSegmentsBalanced = async (
        fromLang: string,
        segments: ReadonlyArray<TranslateSegmentInput>,
        contentType?: ValidatedTextTranslateBody["contentType"],
      ): Promise<
        | {
            readonly ok: true;
            readonly provider: string;
            readonly cached: boolean;
            readonly results: ReadonlyArray<TranslateSegmentOutcome>;
          }
        | { readonly ok: false; readonly code: string; readonly message: string }
      > => {
        const finalResults: Array<TranslateSegmentOutcome | null> = segments.map((seg) => {
          const hit = translateCache.getText(to, seg.text);
          if (!hit) return null;
          return {
            key: seg.key,
            ok: true as const,
            text: hit.text,
            ...(hit.detected ? { detected: hit.detected } : {}),
          };
        });
        const missingIndexes: Array<number> = [];
        for (let i = 0; i < finalResults.length; i += 1) {
          if (finalResults[i] === null) missingIndexes.push(i);
        }
        if (missingIndexes.length === 0) {
          return {
            ok: true,
            provider: "cache",
            cached: true,
            results: finalResults as Array<TranslateSegmentOutcome>,
          };
        }

        const missingSegments = missingIndexes.map((idx) => segments[idx]!);
        const order =
          contentType === "subtitle"
            ? await providerBalancer.chooseSubtitleOrder(
                primaryProvider,
                fallbackProvider,
                isOnBatteryPower(),
              )
            : await providerBalancer.chooseOrder(primaryProvider, fallbackProvider);
        const firstProvider = order[0]!;
        const secondProvider = order[1] ?? null;

        const first = await callTranslateProvider({
          from: fromLang,
          to,
          provider: firstProvider,
          segments: missingSegments,
          timeoutMs: PRIMARY_TRANSLATE_TIMEOUT_MS,
        });

        let usedProvider = firstProvider;
        let missingOutcomes: Array<TranslateSegmentOutcome>;

        if (!first.ok) {
          providerBalancer.noteFailure(firstProvider);
          const canFallback =
            secondProvider !== null &&
            first.code !== "haken_missing" &&
            first.code !== "haken_outdated" &&
            first.code !== "translate_invalid_input";
          if (!canFallback) {
            return { ok: false, code: first.code, message: first.message };
          }
          const second = await callTranslateProvider({
            from: fromLang,
            to,
            provider: secondProvider,
            segments: missingSegments,
            timeoutMs: FALLBACK_TRANSLATE_TIMEOUT_MS,
          });
          if (!second.ok) {
            providerBalancer.noteFailure(secondProvider);
            return { ok: false, code: first.code, message: first.message };
          }
          providerBalancer.noteSuccess(secondProvider);
          usedProvider = secondProvider;
          missingOutcomes = [...second.results];
        } else {
          providerBalancer.noteSuccess(firstProvider);
          missingOutcomes = [...first.results];
          const failedIndexes: Array<number> = [];
          for (let index = 0; index < missingOutcomes.length; index += 1) {
            if (!missingOutcomes[index]!.ok) failedIndexes.push(index);
          }
          if (failedIndexes.length > 0 && secondProvider !== null) {
            const retry = await callTranslateProvider({
              from: fromLang,
              to,
              provider: secondProvider,
              segments: failedIndexes.map((idx) => missingSegments[idx]!),
              timeoutMs: FALLBACK_TRANSLATE_TIMEOUT_MS,
            });
            if (retry.ok) {
              providerBalancer.noteSuccess(secondProvider);
              for (let i = 0; i < failedIndexes.length; i += 1) {
                const targetIndex = failedIndexes[i]!;
                const replacement = retry.results[i];
                if (replacement?.ok) {
                  missingOutcomes[targetIndex] = replacement;
                }
              }
            }
          }
        }

        for (let i = 0; i < missingIndexes.length; i += 1) {
          const targetIdx = missingIndexes[i]!;
          const seg = segments[targetIdx]!;
          const outcome = missingOutcomes[i]!;
          finalResults[targetIdx] = outcome;
          if (outcome.ok && outcome.text.length > 0) {
            translateCache.setText(to, seg.text, {
              text: outcome.text,
              ...(outcome.detected ? { detected: outcome.detected } : {}),
              provider: usedProvider,
            });
          }
        }

        return {
          ok: true,
          provider: usedProvider,
          cached: false,
          results: finalResults as Array<TranslateSegmentOutcome>,
        };
      };

      if (body.mode === "image") {
        const imageIdentity = body.imageUrl || body.imageDataUrl || "";
        const cachedImage = translateCache.getImage(to, imageIdentity);
        if (cachedImage) {
          sendJson(res, 200, {
            schema_version: 1,
            status: "ok",
            cached: true,
            ocrModel: cachedImage.ocrModel,
            provider: cachedImage.provider,
            paragraphs: cachedImage.paragraphs,
          });
          return;
        }
        let dataUrl = body.imageDataUrl ?? "";
        if (!dataUrl && body.imageUrl) {
          const fetched = await fetchPublicImageAsDataUrl(body.imageUrl, imageFetchMessages);
          if (!fetched.ok) {
            sendJson(res, 200, {
              schema_version: 1,
              status: "error",
              code: "image_fetch_failed",
              message: fetched.message,
            });
            return;
          }
          dataUrl = fetched.dataUrl;
        }
        const ocr = await runDesktopOcr(dataUrl, env, ocrMessages);
        if (!ocr.ok) {
          sendJson(res, 200, {
            schema_version: 1,
            status: "error",
            code: ocr.code,
            message: ocr.message,
          });
          return;
        }
        const rawParagraphs = splitOcrParagraphs(ocr.text);
        if (rawParagraphs.length === 0) {
          sendJson(res, 200, {
            schema_version: 1,
            status: "error",
            code: "ocr_empty",
            message: m(msg("No text suitable for translation was found in the image")),
          });
          return;
        }
        const translated = await translateSegmentsBalanced(
          body.from,
          rawParagraphs.map((paragraph, idx) => ({ key: String(idx), text: paragraph })),
        );
        if (!translated.ok) {
          sendJson(res, 200, {
            schema_version: 1,
            status: "error",
            code: translated.code,
            message: translated.message,
          });
          return;
        }
        const paragraphs = rawParagraphs.map((original, idx) => ({
          original,
          translation: translated.results[idx]?.ok ? translated.results[idx]!.text : "",
        }));
        if (paragraphs.some((paragraph) => paragraph.translation.length === 0)) {
          sendJson(res, 200, {
            schema_version: 1,
            status: "error",
            code: "translate_failed",
            message: m(msg("Some image text couldn’t be translated. Try again shortly.")),
          });
          return;
        }
        translateCache.setImage(to, imageIdentity, {
          paragraphs,
          ocrModel: ocr.model,
          provider: translated.provider,
        });
        sendJson(res, 200, {
          schema_version: 1,
          status: "ok",
          cached: false,
          ocrModel: ocr.model,
          provider: translated.provider,
          paragraphs,
        });
        return;
      }

      const translated = await translateSegmentsBalanced(
        body.from,
        body.segments,
        body.contentType,
      );
      if (!translated.ok) {
        sendJson(res, 200, {
          schema_version: 1,
          status: "error",
          code: translated.code,
          message: translated.message,
        });
        return;
      }

      sendJson(res, 200, {
        schema_version: 1,
        status: "ok",
        provider: translated.provider,
        ...(translated.cached ? { cached: true } : {}),
        results: translated.results.map(toContractResult),
      });
      return;
    }

    if (req.method === "GET" && pathname === SCRIPTS_LIST_ROUTE) {
      sendJson(res, 200, {
        schema_version: 1,
        status: "ok",
        scripts: listManagedScripts(),
      });
      return;
    }

    if (req.method === "GET" && pathname.startsWith(SCRIPTS_ROUTE_PREFIX)) {
      const fileName = pathname.slice(SCRIPTS_ROUTE_PREFIX.length);
      const scriptPath = resolveManagedScriptByFileName(fileName);
      if (scriptPath === null) {
        sendJson(res, 404, {
          schema_version: 1,
          status: "error",
          code: "not_found",
          message: m(msg("Managed script file not found")),
        });
        return;
      }
      try {
        const source = NodeFS.readFileSync(scriptPath, "utf8").replaceAll(
          BRIDGE_URL_PLACEHOLDER,
          baseUrl,
        );
        res.writeHead(200, JS_HEADERS);
        res.end(source);
      } catch {
        sendJson(res, 500, {
          schema_version: 1,
          status: "error",
          code: "translate_failed",
          message: m(msg("Couldn’t read the managed script")),
        });
      }
      return;
    }

    sendJson(res, 404, {
      schema_version: 1,
      status: "error",
      code: "not_found",
      message: m(msg("Unknown endpoint")),
    });
  };

  const server = NodeHttp.createServer((req, res) => {
    void handleRequest(req, res).catch(() => {
      if (!res.headersSent) {
        sendJson(res, 500, {
          schema_version: 1,
          status: "error",
          code: "translate_failed",
          message: m(msg("The local translation bridge encountered an error")),
        });
      }
    });
  });

  // 已装油猴脚本写死了安装时的桥地址，所以优先复用上次端口。
  const serverStatePath = NodePath.join(stateDir, BRIDGE_SERVER_STATE_FILE);
  const rememberedPort = readRememberedPort(serverStatePath);
  const port =
    rememberedPort === null
      ? await listenOnLoopback(server, 0)
      : await listenOnLoopback(server, rememberedPort).catch(() => listenOnLoopback(server, 0));
  if (port !== rememberedPort) {
    const state: BridgeServerState = { port };
    await NodeFS.promises
      .writeFile(serverStatePath, `${JSON.stringify(state)}\n`, { mode: 0o600 })
      .catch(() => {});
  }

  baseUrl = `http://127.0.0.1:${port}`;

  return {
    port,
    baseUrl,
    token,
    resolveKissScriptPath: resolveScriptPath,
    resolveXTranslatorScriptPath,
    listManagedScripts,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

function toContractResult(item: {
  readonly key: string;
  readonly ok: boolean;
  readonly text: string;
  readonly detected?: string;
  readonly error?: string;
}): TranslateResultSegment {
  if (item.ok) {
    return {
      key: item.key,
      text: item.text,
      ...(item.detected !== undefined ? { detected: item.detected } : {}),
    };
  }
  return {
    key: item.key,
    text: "",
    error: item.error ?? "translate_failed",
  };
}
