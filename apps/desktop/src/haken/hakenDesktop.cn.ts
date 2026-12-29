// oxlint-disable-next-line effecttsgo/node-builtin-import -- 在桌面端直接解析并启动本机 CLI。
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- 在桌面端直接解析并启动本机 CLI。
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- 在桌面端直接解析并启动本机 CLI。
import * as NodePath from "node:path";
import {
  HAKEN_MEETING_DEFAULT_LIMIT,
  HAKEN_MEETING_ID_MAX_CHARS,
  HAKEN_MEETING_ID_PATTERN,
  HAKEN_MEETING_MAX_LIMIT,
  HAKEN_MEETING_MAX_OFFSET,
  HAKEN_MEETING_MAX_QUERY_CHARS,
  HAKEN_SETTINGS_PANES,
  HAKEN_TOOL_PAGES,
  HAKEN_TRANSLATE_MAX_COMPOSE_CHARS,
  HAKEN_TRANSLATE_MAX_CONTEXT_CHARS,
  HAKEN_TRANSLATE_MAX_LOOKUP_CHARS,
  type HakenComposeExpression,
  type HakenComposeOption,
  type HakenComposeTone,
  type HakenDesktopErrorCode,
  type HakenLookupPhonetic,
  type HakenLookupSense,
  type HakenMeetingDetail,
  type HakenMeetingDetailResult,
  type HakenMeetingGetInput,
  type HakenMeetingKind,
  type HakenMeetingListInput,
  type HakenMeetingListResult,
  type HakenMeetingNoteItem,
  type HakenMeetingNoteSection,
  type HakenMeetingNoteSectionKind,
  type HakenMeetingStatusResult,
  type HakenMeetingSummary,
  type HakenNativeLinkTarget,
  type HakenOpenNativeResult,
  type HakenTranslateErrorCode,
  type HakenTranslateInput,
  type HakenTranslateResult,
} from "@t3tools/contracts/hakenDesktop.cn";

const HAKEN_BIN_ENV = "T3CODE_CN_HAKEN_BIN";
const HAKEN_CALLER = "t3-desktop";
const LIST_TIMEOUT_MS = 10_000;
const DETAIL_TIMEOUT_MS = 10_000;
const STATUS_TIMEOUT_MS = 5_000;
// study lookup 给翻译源总计约 7 秒，桌面端另留进程启动和词典查询时间。
const LOOKUP_TIMEOUT_MS = 20_000;
// Two providers may each take up to 90 seconds.
const COMPOSE_TIMEOUT_MS = 185_000;
const MAX_LIST_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_DETAIL_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_STATUS_OUTPUT_BYTES = 16 * 1024;
const MAX_TRANSLATE_OUTPUT_BYTES = 512 * 1024;
const MAX_ERROR_MESSAGE_CHARS = 240;

const ALLOWED_SETTINGS_PANES: ReadonlySet<string> = new Set(HAKEN_SETTINGS_PANES);
const ALLOWED_TOOL_PAGES: ReadonlySet<string> = new Set(HAKEN_TOOL_PAGES);
const ALLOWED_COMPOSE_TONES: ReadonlySet<string> = new Set([
  "casual",
  "neutral",
  "formal",
  "concise",
]);
const BARE_LABEL_WORDS: ReadonlySet<string> = new Set([
  "casual",
  "neutral",
  "formal",
  "concise",
  "english",
  "英文",
]);

const ALLOWED_NATIVE_URLS: ReadonlySet<string> = new Set([
  ...HAKEN_SETTINGS_PANES.map((pane) => `haken://settings/${pane}`),
  ...HAKEN_TOOL_PAGES.map((page) => `haken://tools/${page}`),
]);

const NOTE_ITEM_SECTION_KINDS: ReadonlyArray<
  Exclude<HakenMeetingNoteSectionKind, "topics" | "terms">
> = ["decisions", "action_items", "open_questions", "key_statements"];

const KNOWN_NOTE_KEYS: ReadonlySet<string> = new Set([
  "summary",
  "topics",
  ...NOTE_ITEM_SECTION_KINDS,
  "terms",
]);
const KNOWN_TOPIC_KEYS: ReadonlySet<string> = new Set([
  "title",
  "summary",
  "start_seconds",
  "end_seconds",
]);
const KNOWN_NOTE_ITEM_KEYS: ReadonlySet<string> = new Set(["text", "timestamp_seconds", "owner"]);
const KNOWN_TERM_KEYS: ReadonlySet<string> = new Set([
  "term",
  "description",
  "heard",
  "timestamp_seconds",
]);

export interface HakenProcessRunInput {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly stdin?: string | undefined;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly env: NodeJS.ProcessEnv;
}

export interface HakenProcessRunResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number | null;
  readonly timedOut: boolean;
  readonly overflow: boolean;
  readonly spawnErrorCode?: string | undefined;
}

export type HakenProcessRunner = (input: HakenProcessRunInput) => Promise<HakenProcessRunResult>;

export interface HakenDesktopDeps {
  readonly platform: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly resolveBinary?: ((env: NodeJS.ProcessEnv) => string | null) | undefined;
  readonly runProcess?: HakenProcessRunner | undefined;
  readonly openUrl: (url: string) => Promise<boolean>;
}

export function buildHakenNativeUrl(target: HakenNativeLinkTarget): string | null {
  if (target.kind === "settings") {
    return ALLOWED_SETTINGS_PANES.has(target.pane) ? `haken://settings/${target.pane}` : null;
  }
  if (target.kind === "tool") {
    return ALLOWED_TOOL_PAGES.has(target.page) ? `haken://tools/${target.page}` : null;
  }
  return null;
}

/** Accepts only exact allowlisted `haken://settings/<pane>` and `haken://tools/<page>` links. */
export function isAllowedHakenNativeUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== "string") return false;
  if (!ALLOWED_NATIVE_URLS.has(rawUrl)) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "haken:" &&
    parsed.username === "" &&
    parsed.password === "" &&
    parsed.port === "" &&
    parsed.search === "" &&
    parsed.hash === "" &&
    ALLOWED_NATIVE_URLS.has(parsed.href)
  );
}

export function resolveHakenBinary(env: NodeJS.ProcessEnv = process.env): string | null {
  const override = env[HAKEN_BIN_ENV]?.trim();
  const homeDir = env.HOME;
  const usual = homeDir ? [NodePath.join(homeDir, ".local", "bin", "haken")] : [];
  const candidates =
    override !== undefined && override.length > 0
      ? [override]
      : [
          ...usual,
          ...(env.PATH ?? "")
            .split(NodePath.delimiter)
            .flatMap((dir) => (dir.length > 0 ? [NodePath.join(dir, "haken")] : [])),
        ];
  for (const candidate of candidates) {
    try {
      NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
      if (NodeFS.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return null;
}

export const defaultRunHakenProcess: HakenProcessRunner = (input) =>
  new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let overflow = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks: Array<Buffer> = [];
    const stderrChunks: Array<Buffer> = [];

    const child = NodeChildProcess.spawn(input.command, input.args, {
      env: input.env,
      shell: false,
      stdio: [input.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    // oxlint-disable-next-line effecttsgo/global-timers -- 子进程超时和退出共用同一计时器。
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, input.timeoutMs);

    const finish = (code: number | null, spawnErrorCode?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        code,
        timedOut,
        overflow,
        ...(spawnErrorCode !== undefined ? { spawnErrorCode } : {}),
      });
    };

    const pushChunk = (target: Array<Buffer>, chunk: Buffer, isStdout: boolean) => {
      if (overflow) return;
      const next = (isStdout ? stdoutBytes : stderrBytes) + chunk.byteLength;
      if (next > input.maxOutputBytes) {
        overflow = true;
        child.kill("SIGKILL");
        return;
      }
      if (isStdout) stdoutBytes = next;
      else stderrBytes = next;
      target.push(chunk);
    };

    child.stdout?.on("data", (chunk: Buffer) => pushChunk(stdoutChunks, chunk, true));
    child.stderr?.on("data", (chunk: Buffer) => pushChunk(stderrChunks, chunk, false));
    child.once("error", (error: NodeJS.ErrnoException) =>
      finish(null, error.code ?? "spawn_error"),
    );
    child.once("close", (code) => finish(code));

    if (input.stdin !== undefined && child.stdin !== null) {
      child.stdin.on("error", () => undefined);
      child.stdin.end(input.stdin, "utf8");
    }
  });

const err = (code: HakenDesktopErrorCode, message: string) => ({
  ok: false as const,
  code,
  message: message.slice(0, MAX_ERROR_MESSAGE_CHARS),
});

const translateErr = (code: HakenTranslateErrorCode, message: string) => ({
  ok: false as const,
  code,
  message: message.slice(0, MAX_ERROR_MESSAGE_CHARS),
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asNullableString = (value: unknown): string | null | undefined => {
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : undefined;
};

const asNonEmptyString = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

const asKind = (value: unknown): HakenMeetingKind | null =>
  value === "transcript" || value === "note" ? value : null;

function isOutdatedRun(run: HakenProcessRunResult, errorCode: string, errorText: string): boolean {
  return (
    run.code === 3 ||
    errorCode === "config_requires_newer_haken" ||
    errorCode === "store_requires_newer_haken" ||
    (run.code === 2 &&
      (run.stdout.trim() === "" ||
        /unrecognized subcommand|unexpected argument/iu.test(run.stderr) ||
        /unrecognized subcommand|unexpected argument/iu.test(errorText)))
  );
}

function isMigrationRequiredRun(run: HakenProcessRunResult, errorCode: string): boolean {
  return run.code === 4 || errorCode === "store_migration_required";
}

function readJsonRecord(stdout: string): Record<string, unknown> | null {
  try {
    const candidate: unknown = JSON.parse(stdout.trim());
    return isRecord(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

function parseErrorFromOutput(run: HakenProcessRunResult): {
  readonly code: HakenDesktopErrorCode;
  readonly message: string;
} {
  if (run.spawnErrorCode !== undefined) {
    return { code: "haken_missing", message: "haken is not installed on this Mac." };
  }
  if (run.timedOut) {
    return { code: "haken_timeout", message: "haken timed out before returning." };
  }
  if (run.overflow) {
    return { code: "haken_bad_output", message: "haken output exceeded the size limit." };
  }
  const parsed = readJsonRecord(run.stdout);
  const errorCode = typeof parsed?.error_code === "string" ? parsed.error_code : "";
  const errorText = typeof parsed?.error === "string" ? parsed.error : "";

  if (run.code === 9 || errorCode === "read_denied") {
    return {
      code: "read_denied",
      message: "Voice reading is disabled by haken privacy switches.",
    };
  }
  if (isMigrationRequiredRun(run, errorCode)) {
    return {
      code: "store_migration_required",
      message: "haken data store requires migration before reading.",
    };
  }
  if (isOutdatedRun(run, errorCode, errorText)) {
    return { code: "haken_outdated", message: "haken needs to be updated." };
  }
  if (/meeting not found/iu.test(errorText)) {
    return { code: "not_found", message: "Meeting was not found." };
  }
  if (parsed === null && run.code === 0) {
    return { code: "haken_bad_output", message: "haken returned invalid JSON." };
  }
  return { code: "command_failed", message: "Could not read from haken." };
}

const KNOWN_STUDY_ERROR_CODES: ReadonlySet<HakenTranslateErrorCode> = new Set([
  "lookup_denied",
  "study_no_result",
  "study_unavailable",
  "study_invalid_input",
  "compose_task_off",
  "compose_denied",
  "compose_quota",
  "compose_timeout",
  "compose_failed",
]);

function parseTranslateError(run: HakenProcessRunResult): {
  readonly code: HakenTranslateErrorCode;
  readonly message: string;
} {
  if (run.spawnErrorCode !== undefined) {
    return { code: "haken_missing", message: "haken is not installed on this Mac." };
  }
  if (run.timedOut) {
    return { code: "haken_timeout", message: "haken timed out before returning." };
  }
  if (run.overflow) {
    return { code: "haken_bad_output", message: "haken output exceeded the size limit." };
  }
  const parsed = readJsonRecord(run.stdout);
  const errorCode = typeof parsed?.error_code === "string" ? parsed.error_code : "";
  const errorText = typeof parsed?.error === "string" ? parsed.error : "";
  if (isMigrationRequiredRun(run, errorCode)) {
    return {
      code: "store_migration_required",
      message: "haken data store requires migration before reading.",
    };
  }
  if (isOutdatedRun(run, errorCode, errorText)) {
    return { code: "haken_outdated", message: "haken needs to be updated." };
  }
  if (KNOWN_STUDY_ERROR_CODES.has(errorCode as HakenTranslateErrorCode)) {
    return {
      code: errorCode as HakenTranslateErrorCode,
      message: "haken could not complete this translation.",
    };
  }
  if (run.code === 9 || errorCode === "read_denied") {
    return { code: "lookup_denied", message: "Translation is disabled by haken privacy switches." };
  }
  return { code: "command_failed", message: "Could not run haken translation." };
}

function parseFiniteNonNegativeSeconds(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value < Number.MAX_SAFE_INTEGER / 2
    ? value
    : undefined;
}

function isNonEmptyUnknown(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (isRecord(value)) return Object.keys(value).length > 0;
  return true;
}

function hasUnknownNonEmptyKeys(
  record: Record<string, unknown>,
  knownKeys: ReadonlySet<string>,
): boolean {
  return Object.entries(record).some(([key, val]) => !knownKeys.has(key) && isNonEmptyUnknown(val));
}

/** Extracts exact summary.schema.json sections without inventing fields or exposing raw JSON. */
function extractNoteSections(value: Record<string, unknown>): {
  readonly summary: string | null;
  readonly sections: ReadonlyArray<HakenMeetingNoteSection>;
  readonly hasUnparsed: boolean;
} {
  let hasUnparsed = hasUnknownNonEmptyKeys(value, KNOWN_NOTE_KEYS);
  const summary = asNonEmptyString(value.summary);
  if (summary === null && value.summary !== undefined && value.summary !== null) {
    if (typeof value.summary !== "string") hasUnparsed = true;
  }

  const sections: Array<HakenMeetingNoteSection> = [];

  if (value.topics !== undefined && value.topics !== null) {
    if (!Array.isArray(value.topics)) {
      hasUnparsed = true;
    } else {
      const items: Array<HakenMeetingNoteItem> = [];
      for (const raw of value.topics) {
        if (!isRecord(raw)) {
          hasUnparsed = true;
          continue;
        }
        if (hasUnknownNonEmptyKeys(raw, KNOWN_TOPIC_KEYS)) hasUnparsed = true;
        const title = asNonEmptyString(raw.title);
        const detail = asNonEmptyString(raw.summary);
        if (title === null && detail === null) {
          if (isNonEmptyUnknown(raw)) hasUnparsed = true;
          continue;
        }
        const timestampSeconds = parseFiniteNonNegativeSeconds(raw.start_seconds);
        const endSeconds = parseFiniteNonNegativeSeconds(raw.end_seconds);
        items.push({
          ...(title !== null ? { title } : {}),
          text: detail ?? "",
          ...(timestampSeconds !== undefined ? { timestampSeconds } : {}),
          ...(endSeconds !== undefined ? { endSeconds } : {}),
        });
      }
      if (items.length > 0) sections.push({ kind: "topics", items });
    }
  }

  for (const kind of NOTE_ITEM_SECTION_KINDS) {
    const rawArray = value[kind];
    if (rawArray === undefined || rawArray === null) continue;
    if (!Array.isArray(rawArray)) {
      hasUnparsed = true;
      continue;
    }
    const items: Array<HakenMeetingNoteItem> = [];
    for (const raw of rawArray) {
      if (!isRecord(raw)) {
        hasUnparsed = true;
        continue;
      }
      if (hasUnknownNonEmptyKeys(raw, KNOWN_NOTE_ITEM_KEYS)) hasUnparsed = true;
      const text = asNonEmptyString(raw.text);
      if (text === null) {
        if (isNonEmptyUnknown(raw)) hasUnparsed = true;
        continue;
      }
      const owner = asNonEmptyString(raw.owner);
      const timestampSeconds = parseFiniteNonNegativeSeconds(raw.timestamp_seconds);
      items.push({
        text,
        ...(owner !== null ? { owner } : {}),
        ...(timestampSeconds !== undefined ? { timestampSeconds } : {}),
      });
    }
    if (items.length > 0) sections.push({ kind, items });
  }

  if (value.terms !== undefined && value.terms !== null) {
    if (!Array.isArray(value.terms)) {
      hasUnparsed = true;
    } else {
      const items: Array<HakenMeetingNoteItem> = [];
      for (const raw of value.terms) {
        if (!isRecord(raw)) {
          hasUnparsed = true;
          continue;
        }
        if (hasUnknownNonEmptyKeys(raw, KNOWN_TERM_KEYS)) hasUnparsed = true;
        const term = asNonEmptyString(raw.term);
        const description = asNonEmptyString(raw.description);
        if (term === null && description === null) {
          if (isNonEmptyUnknown(raw)) hasUnparsed = true;
          continue;
        }
        const heard: Array<string> = [];
        if (Array.isArray(raw.heard)) {
          for (const entry of raw.heard) {
            const parsedEntry = asNonEmptyString(entry);
            if (parsedEntry !== null) heard.push(parsedEntry);
            else if (entry !== null && entry !== undefined && typeof entry !== "string") {
              hasUnparsed = true;
            }
          }
        } else if (raw.heard !== undefined && raw.heard !== null) {
          hasUnparsed = true;
        }
        const timestampSeconds = parseFiniteNonNegativeSeconds(raw.timestamp_seconds);
        items.push({
          ...(term !== null ? { title: term } : {}),
          text: description ?? "",
          ...(heard.length > 0 ? { heard } : {}),
          ...(timestampSeconds !== undefined ? { timestampSeconds } : {}),
        });
      }
      if (items.length > 0) sections.push({ kind: "terms", items });
    }
  }

  return { summary, sections, hasUnparsed };
}

function parseMeetingSummary(value: unknown): HakenMeetingSummary | null {
  if (!isRecord(value)) return null;
  const kind = asKind(value.kind);
  const title = asNullableString(value.title);
  const link = asNullableString(value.link);
  const excerpt = asNullableString(value.excerpt);
  if (
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    kind === null ||
    typeof value.instance !== "string" ||
    title === undefined ||
    typeof value.started_at !== "string" ||
    typeof value.ended_at !== "string" ||
    link === undefined ||
    excerpt === undefined
  ) {
    return null;
  }
  return {
    id: value.id,
    kind,
    instance: value.instance,
    title,
    startedAt: value.started_at,
    endedAt: value.ended_at,
    link,
    excerpt,
  };
}

function parseMeetingDetail(value: unknown): HakenMeetingDetail | null {
  if (!isRecord(value) || value.schema_version !== 1) return null;
  const kind = asKind(value.kind);
  const title = asNullableString(value.title);
  const link = asNullableString(value.link);
  const rawBody = asNullableString(value.body);
  if (
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    kind === null ||
    typeof value.instance !== "string" ||
    title === undefined ||
    typeof value.started_at !== "string" ||
    typeof value.ended_at !== "string" ||
    link === undefined ||
    rawBody === undefined
  ) {
    return null;
  }

  let body: string | null = rawBody;
  let noteSections: Array<HakenMeetingNoteSection> = [];
  let hasUnparsedStructured = false;

  // structured 是采集信息（分段、画面等），只有纪要的 body 包含模型生成的章节。
  if (kind === "note" && rawBody !== null) {
    const text = rawBody.trim();
    if (text.startsWith("{")) {
      const note = readJsonRecord(text);
      const extracted = note === null ? null : extractNoteSections(note);
      body = extracted?.summary ?? null;
      noteSections = extracted ? [...extracted.sections] : [];
      hasUnparsedStructured =
        !extracted || extracted.hasUnparsed || (body === null && noteSections.length === 0);
    } else if (text.startsWith("[")) {
      // 隐藏不支持的 JSON 数组，保留以「[重要]」等标签开头的普通文本。
      try {
        if (Array.isArray(JSON.parse(text))) {
          body = null;
          hasUnparsedStructured = true;
        }
      } catch {
        // 普通文本。
      }
    }
  }

  return {
    id: value.id,
    kind,
    instance: value.instance,
    title,
    startedAt: value.started_at,
    endedAt: value.ended_at,
    link,
    body,
    noteSections,
    hasUnparsedStructured,
  };
}

function isBareLabelOnly(text: string): boolean {
  const normalized = text
    .trim()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
    .toLowerCase();
  return BARE_LABEL_WORDS.has(normalized);
}

function parseComposePayload(
  value: Record<string, unknown>,
  sourceText: string,
): HakenTranslateResult {
  if (value.schema_version !== 1 || !Array.isArray(value.options)) {
    return translateErr("haken_bad_output", "haken compose output is invalid.");
  }
  const sourceLong =
    (sourceText.match(/\p{Script=Han}/gu)?.length ?? 0) > 4 ||
    (sourceText.match(/[a-z]+/gi)?.length ?? 0) > 2;
  const options: Array<HakenComposeOption> = [];
  for (const raw of value.options) {
    if (!isRecord(raw)) continue;
    const toneRaw = typeof raw.tone === "string" ? raw.tone.trim().toLowerCase() : "";
    const text = asNonEmptyString(raw.text);
    const noteZh = typeof raw.note_zh === "string" ? raw.note_zh.trim() : "";
    if (!ALLOWED_COMPOSE_TONES.has(toneRaw) || text === null) continue;
    if (isBareLabelOnly(text) && (sourceLong || text.includes("英文"))) continue;
    options.push({ tone: toneRaw as HakenComposeTone, text, noteZh });
    if (options.length >= 3) break;
  }
  if (options.length === 0 || options.filter((option) => isBareLabelOnly(option.text)).length > 1) {
    return translateErr("compose_failed", "Model returned no usable English translation.");
  }
  const expressions: Array<HakenComposeExpression> = [];
  if (Array.isArray(value.expressions)) {
    for (const raw of value.expressions) {
      if (!isRecord(raw)) continue;
      const en = asNonEmptyString(raw.en);
      const zh = asNonEmptyString(raw.zh);
      if (en !== null && zh !== null) {
        expressions.push({ en, zh });
        if (expressions.length >= 5) break;
      }
    }
  }
  return {
    ok: true,
    result: {
      direction: "zh_to_en",
      options,
      expressions,
      provider: asNonEmptyString(value.provider),
    },
  };
}

function parseLookupPayload(value: Record<string, unknown>): HakenTranslateResult {
  if (
    value.schema_version !== 1 ||
    typeof value.kind !== "string" ||
    typeof value.text !== "string"
  ) {
    return translateErr("haken_bad_output", "haken lookup output is invalid.");
  }
  const phonetics: Array<HakenLookupPhonetic> = [];
  if (Array.isArray(value.phonetics)) {
    for (const raw of value.phonetics) {
      if (!isRecord(raw)) continue;
      const ipa = asNonEmptyString(raw.ipa);
      if (ipa === null) continue;
      phonetics.push({
        accent: asNonEmptyString(raw.accent) ?? "unknown",
        ipa,
        composed: raw.composed === true,
      });
    }
  }
  const senses: Array<HakenLookupSense> = [];
  if (Array.isArray(value.senses)) {
    for (const raw of value.senses) {
      if (!isRecord(raw)) continue;
      const glossZh = asNonEmptyString(raw.gloss_zh);
      const glossEn = asNonEmptyString(raw.gloss_en);
      if (glossZh === null && glossEn === null) continue;
      senses.push({
        pos: asNonEmptyString(raw.pos) ?? "",
        glossZh,
        glossEn,
      });
    }
  }
  const unavailableCodes: Array<string> = [];
  if (Array.isArray(value.unavailable)) {
    for (const raw of value.unavailable) {
      if (isRecord(raw) && typeof raw.code === "string" && raw.code.length > 0) {
        unavailableCodes.push(raw.code);
      }
    }
  }
  return {
    ok: true,
    result: {
      direction: "en_to_zh",
      kind: value.kind,
      text: value.text,
      translation: asNonEmptyString(value.translation),
      translationProvider: asNonEmptyString(value.translation_provider),
      headword: asNonEmptyString(value.headword),
      dictionaryExcerpt: asNonEmptyString(value.dictionary_excerpt),
      phonetics,
      senses,
      unavailableCodes,
    },
  };
}

const controlChars = /\p{Cc}/u;

export function makeHakenDesktopService(deps: HakenDesktopDeps) {
  const env = deps.env ?? process.env;
  const resolveBinary = deps.resolveBinary ?? resolveHakenBinary;
  const runProcess = deps.runProcess ?? defaultRunHakenProcess;

  const ensureMac = () =>
    deps.platform === "darwin"
      ? null
      : err("unsupported_platform", "haken integration is available only on macOS.");

  const invoke = async (
    args: ReadonlyArray<string>,
    timeoutMs: number,
    maxOutputBytes: number,
    stdin?: string,
  ): Promise<
    | { readonly ok: true; readonly stdout: string }
    | { readonly ok: false; readonly run: HakenProcessRunResult | null }
  > => {
    const binary = resolveBinary(env);
    if (binary === null) return { ok: false, run: null };
    const result = await runProcess({
      command: binary,
      args,
      timeoutMs,
      maxOutputBytes,
      env,
      ...(stdin !== undefined ? { stdin } : {}),
    });
    if (
      result.spawnErrorCode !== undefined ||
      result.timedOut ||
      result.overflow ||
      result.code !== 0
    ) {
      return { ok: false, run: result };
    }
    return { ok: true, stdout: result.stdout };
  };

  return {
    async listMeetings(input?: HakenMeetingListInput): Promise<HakenMeetingListResult> {
      const platformError = ensureMac();
      if (platformError !== null) return platformError;

      const limit = input?.limit ?? HAKEN_MEETING_DEFAULT_LIMIT;
      const offset = input?.offset ?? 0;
      const kind = input?.kind;
      const query = input?.query?.trim();
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > HAKEN_MEETING_MAX_LIMIT ||
        !Number.isInteger(offset) ||
        offset < 0 ||
        offset > HAKEN_MEETING_MAX_OFFSET ||
        (kind !== undefined && kind !== "transcript" && kind !== "note") ||
        (query !== undefined &&
          (query.length > HAKEN_MEETING_MAX_QUERY_CHARS || controlChars.test(query)))
      ) {
        return err("invalid_input", "Invalid meeting list parameters.");
      }

      // Fetch one extra item (within haken's 200 cap) to compute hasMore accurately.
      const fetchLimit = limit + 1;
      const args: Array<string> = [
        "--caller",
        HAKEN_CALLER,
        "meeting",
        "list",
        "--limit",
        String(fetchLimit),
        "--offset",
        String(offset),
        "--json",
      ];
      if (kind !== undefined) args.push("--kind", kind);
      if (query !== undefined && query.length > 0) args.push(`--query=${query}`);

      const response = await invoke(args, LIST_TIMEOUT_MS, MAX_LIST_OUTPUT_BYTES);
      if (!response.ok) {
        if (response.run === null)
          return err("haken_missing", "haken is not installed on this Mac.");
        const mapped = parseErrorFromOutput(response.run);
        return err(mapped.code, mapped.message);
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(response.stdout.trim());
      } catch {
        return err("haken_bad_output", "haken returned invalid JSON.");
      }
      if (!Array.isArray(parsed)) {
        return err("haken_bad_output", "haken meeting list must return an array.");
      }
      const summaries: Array<HakenMeetingSummary> = [];
      for (const item of parsed) {
        const summary = parseMeetingSummary(item);
        if (summary === null) {
          return err("haken_bad_output", "haken meeting list item is invalid.");
        }
        summaries.push(summary);
      }
      const hasMore = summaries.length > limit;
      return {
        ok: true,
        items: hasMore ? summaries.slice(0, limit) : summaries,
        limit,
        offset,
        hasMore,
      };
    },

    async getMeeting(input: HakenMeetingGetInput): Promise<HakenMeetingDetailResult> {
      const platformError = ensureMac();
      if (platformError !== null) return platformError;

      if (
        typeof input?.id !== "string" ||
        input.id.length === 0 ||
        input.id.length > HAKEN_MEETING_ID_MAX_CHARS ||
        !HAKEN_MEETING_ID_PATTERN.test(input.id)
      ) {
        return err("invalid_input", "Invalid meeting ID.");
      }

      const response = await invoke(
        ["--caller", HAKEN_CALLER, "meeting", "get", input.id, "--json"],
        DETAIL_TIMEOUT_MS,
        MAX_DETAIL_OUTPUT_BYTES,
      );
      if (!response.ok) {
        if (response.run === null)
          return err("haken_missing", "haken is not installed on this Mac.");
        const mapped = parseErrorFromOutput(response.run);
        return err(mapped.code, mapped.message);
      }

      const parsed = readJsonRecord(response.stdout);
      const detail = parsed === null ? null : parseMeetingDetail(parsed);
      if (detail === null) {
        return err("haken_bad_output", "haken meeting detail is invalid.");
      }
      return { ok: true, meeting: detail };
    },

    async getMeetingStatus(): Promise<HakenMeetingStatusResult> {
      const platformError = ensureMac();
      if (platformError !== null) return platformError;

      // `meeting status` is non-controlled; passing --caller fails with exit 2 (misplaced_read_flag).
      const response = await invoke(
        ["meeting", "status", "--json"],
        STATUS_TIMEOUT_MS,
        MAX_STATUS_OUTPUT_BYTES,
      );
      if (!response.ok) {
        if (response.run === null)
          return err("haken_missing", "haken is not installed on this Mac.");
        const mapped = parseErrorFromOutput(response.run);
        return err(mapped.code, mapped.message);
      }

      const parsed = readJsonRecord(response.stdout);
      if (parsed === null || parsed.schema_version !== 1 || typeof parsed.active !== "boolean") {
        return err("haken_bad_output", "haken meeting status is invalid.");
      }
      return { ok: true, active: parsed.active };
    },

    async translate(input: HakenTranslateInput): Promise<HakenTranslateResult> {
      if (deps.platform !== "darwin") {
        return translateErr(
          "unsupported_platform",
          "haken translation is available only on macOS.",
        );
      }
      if (
        !input ||
        (input.direction !== "zh_to_en" && input.direction !== "en_to_zh") ||
        typeof input.text !== "string"
      ) {
        return translateErr("invalid_input", "Invalid translation request.");
      }
      const text = input.text.trim();
      const maxChars =
        input.direction === "zh_to_en"
          ? HAKEN_TRANSLATE_MAX_COMPOSE_CHARS
          : HAKEN_TRANSLATE_MAX_LOOKUP_CHARS;
      const context =
        typeof input.context === "string" && input.context.trim().length > 0
          ? input.context.trim()
          : undefined;
      if (
        text.length === 0 ||
        text.length > maxChars ||
        (context !== undefined && context.length > HAKEN_TRANSLATE_MAX_CONTEXT_CHARS)
      ) {
        return translateErr("invalid_input", "Translation text is empty or too long.");
      }

      // Direct local stdin JSON carries no source_url and never records lookup history.
      const isCompose = input.direction === "zh_to_en";
      const args = isCompose ? ["study", "compose", "--json"] : ["study", "lookup", "--json"];
      const stdinPayload = isCompose
        ? JSON.stringify({
            text,
            mode: "to_en",
            ...(context !== undefined ? { context } : {}),
          })
        : JSON.stringify({
            text,
            record: false,
          });
      const response = await invoke(
        args,
        isCompose ? COMPOSE_TIMEOUT_MS : LOOKUP_TIMEOUT_MS,
        MAX_TRANSLATE_OUTPUT_BYTES,
        stdinPayload,
      );
      if (!response.ok) {
        if (response.run === null) {
          return translateErr("haken_missing", "haken is not installed on this Mac.");
        }
        const mapped = parseTranslateError(response.run);
        return translateErr(mapped.code, mapped.message);
      }

      const parsed = readJsonRecord(response.stdout);
      if (parsed === null) {
        return translateErr("haken_bad_output", "haken returned invalid JSON.");
      }
      return isCompose ? parseComposePayload(parsed, text) : parseLookupPayload(parsed);
    },

    async openNative(target: HakenNativeLinkTarget): Promise<HakenOpenNativeResult> {
      if (deps.platform !== "darwin") {
        return {
          ok: false,
          code: "unsupported_platform",
          message: "Native haken pages are available only on macOS.",
        };
      }
      const url = buildHakenNativeUrl(target);
      if (url === null || !isAllowedHakenNativeUrl(url)) {
        return {
          ok: false,
          code: "invalid_input",
          message: "This haken link is not allowed.",
        };
      }
      const opened = await deps.openUrl(url).catch(() => false);
      if (!opened) {
        return {
          ok: false,
          code: "open_failed",
          message: "Could not open haken. Open it from the menu bar tray instead.",
        };
      }
      return { ok: true, url };
    },
  };
}
