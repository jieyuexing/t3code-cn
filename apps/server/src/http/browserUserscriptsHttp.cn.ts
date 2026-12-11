// @effect-diagnostics nodeBuiltinImport:off -- Script files are hashed and read whole; sizes stay a few MiB.
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { authenticateMediaRequest } from "../auth/http.ts";
import * as ServerConfig from "../config.ts";
import {
  AUTO_TAGS_FILE,
  makeAutoTagsLoader,
  type AutoTagsDocument,
} from "../orchestration-v2/autoTagReactor.cn.ts";
import * as ProcessRunner from "../processRunner.ts";
import { companyPatternsOf, runHakenStudy, studySiteBlock } from "./browserStudyHttp.cn.ts";

// Contract: .local/tmp/t3code-cn/1210-mobile-browser-unify/CONTRACT.md §1.2. Mirrors the desktop
// bridge (apps/desktop/src/preview/extensions/BrowserTranslateBridge.cn.ts) for the phone.
export const BROWSER_USERSCRIPTS_PATH = "/api/cn/browser/userscripts";
export const BROWSER_TRANSLATE_PATH = "/api/cn/browser/translate";
export const BROWSER_SCRIPTS_DIR_ENV = "T3CODE_CN_BROWSER_SCRIPTS_DIR";
const SCRIPT_FILE_RE = /^[a-z0-9._-]+\.user\.js$/i;
const CONFIG_TIMEOUT_MS = 5_000;
const PRIMARY_TRANSLATE_TIMEOUT_MS = 25_000;
const FALLBACK_TRANSLATE_TIMEOUT_MS = 15_000;
const MAX_TRANSLATE_BODY_BYTES = 128 * 1024;
const MAX_SEGMENTS = 200;
const MAX_KEY_CHARS = 256;
const MAX_SEGMENT_CHARS = 4_000;
const MAX_TOTAL_CHARS = 60_000;
const NO_STORE = { "cache-control": "no-store" };

export interface UserscriptSummary {
  readonly id: string;
  readonly fileName: string;
  readonly name: string;
  readonly version: string | null;
  readonly description: string | null;
  readonly matches: ReadonlyArray<string>;
  /** Legacy glob form that many published scripts still use instead of `@match`; the phone matches it. */
  readonly includes: ReadonlyArray<string>;
  readonly excludes: ReadonlyArray<string>;
  readonly grants: ReadonlyArray<string>;
  readonly runAt: string | null;
  readonly sha256: string;
  readonly bytes: number;
}

const isSafeScriptFileName = (fileName: string) =>
  SCRIPT_FILE_RE.test(fileName) && !fileName.includes("..");

/** Earlier directories win, so a custom directory overrides the synced library. */
function userscriptDirs(env: NodeJS.ProcessEnv, stateDir: string): ReadonlyArray<string> {
  const custom = env[BROWSER_SCRIPTS_DIR_ENV]?.trim();
  const home = env.HOME?.trim() || NodeOS.homedir();
  return [
    ...(custom ? [custom] : []),
    NodePath.join(home, ".local", "share", "t3code-cn", "browser-scripts"),
    NodePath.join(stateDir, "cn-browser-extensions", "scripts"),
  ];
}

function findScriptFiles(dirs: ReadonlyArray<string>): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  for (const dir of dirs) {
    let names: Array<string>;
    try {
      names = NodeFS.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names.sort()) {
      if (found.has(name) || !isSafeScriptFileName(name)) continue;
      const file = NodePath.join(dir, name);
      try {
        if (NodeFS.statSync(file).isFile()) found.set(name, file);
      } catch {}
    }
  }
  return found;
}

export function parseUserscriptHeader(
  source: string,
): Pick<
  UserscriptSummary,
  "name" | "version" | "description" | "matches" | "includes" | "excludes" | "grants" | "runAt"
> {
  const block = /\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/.exec(source)?.[1] ?? "";
  const all = (tag: string) =>
    [...block.matchAll(new RegExp(`^\\s*//\\s*@${tag}[ \\t]+(.+?)\\s*$`, "gm"))].map(
      (match) => match[1]!,
    );
  const one = (tag: string) => all(tag)[0] ?? null;
  return {
    name: one("name") ?? "",
    version: one("version"),
    description: one("description"),
    matches: all("match"),
    includes: all("include"),
    excludes: all("exclude"),
    grants: all("grant").filter((grant) => grant !== "none"),
    runAt: one("run-at"),
  };
}

function summarize(fileName: string, file: string): UserscriptSummary {
  const bytes = NodeFS.readFileSync(file);
  const id = fileName.replace(/\.user\.js$/i, "");
  const header = parseUserscriptHeader(bytes.toString("utf8"));
  return {
    id,
    fileName,
    ...header,
    name: header.name || id,
    sha256: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.byteLength,
  };
}

function listUserscripts(dirs: ReadonlyArray<string>): ReadonlyArray<UserscriptSummary> {
  const scripts: Array<UserscriptSummary> = [];
  for (const [fileName, file] of findScriptFiles(dirs)) {
    try {
      scripts.push(summarize(fileName, file));
    } catch {}
  }
  return scripts.sort((a, b) => a.fileName.localeCompare(b.fileName));
}

function normalizeTranslateLanguageTag(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim() ?? "";
  if (trimmed.length === 0) return fallback;
  const lower = trimmed.toLowerCase();
  if (["zh", "zh-cn", "zh-sg", "zh-hans"].includes(lower)) return "zh-Hans";
  if (["zh-tw", "zh-hk", "zh-mo", "zh-hant"].includes(lower)) return "zh-Hant";
  return lower === "auto" ? "auto" : trimmed;
}

interface TranslateBody {
  readonly from: string;
  readonly to: string | undefined;
  readonly pageUrl: string;
  readonly pageTitle: string | undefined;
  readonly segments: ReadonlyArray<{ readonly key: string; readonly text: string }>;
}

function validateTranslateBody(raw: unknown): TranslateBody | string {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return "请求体必须是 JSON 对象";
  const body = raw as Record<string, unknown>;
  if (typeof body.pageUrl !== "string" || body.pageUrl.trim().length === 0) {
    return "缺少必填字段 pageUrl";
  }
  for (const field of ["pageTitle", "from", "to"] as const) {
    if (body[field] !== undefined && typeof body[field] !== "string") {
      return `${field} 必须是字符串`;
    }
  }
  if (
    !Array.isArray(body.segments) ||
    body.segments.length === 0 ||
    body.segments.length > MAX_SEGMENTS
  ) {
    return `segments 必须包含 1..${MAX_SEGMENTS} 条`;
  }
  const keys = new Set<string>();
  const segments: Array<{ key: string; text: string }> = [];
  let total = 0;
  for (const segment of body.segments as Array<unknown>) {
    const { key, text } = (segment ?? {}) as Record<string, unknown>;
    if (typeof key !== "string" || key.length === 0 || key.length > MAX_KEY_CHARS || keys.has(key))
      return "segment.key 必须唯一且长度在 1..256 之间";
    if (typeof text !== "string" || text.length === 0 || text.length > MAX_SEGMENT_CHARS)
      return "segment.text 长度必须在 1..4000 之间";
    total += text.length;
    if (total > MAX_TOTAL_CHARS) return "segments 总字符数超出 60000 上限";
    keys.add(key);
    segments.push({ key, text });
  }
  return {
    from: normalizeTranslateLanguageTag(body.from as string | undefined, "auto"),
    to: typeof body.to === "string" && body.to.trim() ? body.to.trim() : undefined,
    pageUrl: body.pageUrl.trim(),
    pageTitle: body.pageTitle as string | undefined,
    segments,
  };
}

interface SegmentResult {
  readonly key: string;
  readonly text: string;
  readonly detected?: string;
  readonly error?: string;
}

/** haken reports per-segment status; a segment it skipped comes back as an error entry. */
function parseTranslateResults(
  data: Record<string, unknown>,
  segments: TranslateBody["segments"],
): ReadonlyArray<SegmentResult> | null {
  if (!Array.isArray(data.results)) return null;
  const byKey = new Map<string, Record<string, unknown>>();
  for (const item of data.results as Array<unknown>) {
    if (typeof item === "object" && item !== null && "key" in item) {
      const entry = item as Record<string, unknown>;
      if (typeof entry.key === "string") byKey.set(entry.key, entry);
    }
  }
  return segments.map(({ key }) => {
    const entry = byKey.get(key);
    if (entry === undefined) return { key, text: "", error: "missing_segment_result" };
    const detected = typeof entry.detected === "string" ? { detected: entry.detected } : {};
    if (entry.status === "ok" && typeof entry.translation === "string") {
      return { key, text: entry.translation, ...detected };
    }
    const error =
      typeof entry.error === "string" && entry.error.length > 0
        ? entry.error
        : typeof entry.status === "string"
          ? entry.status
          : "failed";
    return { key, text: "", error };
  });
}

const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });
const translateError = (code: string, message: string, status = 200) =>
  json({ schema_version: 1, status: "error", code, message }, status);

export interface BrowserUserscriptsRouteOptions {
  readonly stateDir: string;
  readonly loadRules: () => AutoTagsDocument;
  readonly env?: NodeJS.ProcessEnv | undefined;
}

const decodeFileName = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return "";
  }
};

const routes = (
  runner: ProcessRunner.ProcessRunner["Service"],
  options: BrowserUserscriptsRouteOptions,
) => {
  const env = options.env ?? process.env;
  const dirs = () => userscriptDirs(env, options.stateDir);

  const list = Effect.fn("BrowserUserscriptsHttp.list")(function* () {
    yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
    return json({ schema_version: 1, status: "ok", scripts: listUserscripts(dirs()) });
  });

  const file = Effect.fn("BrowserUserscriptsHttp.file")(function* () {
    yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const pathname = URL.parse(request.url, "http://localhost")?.pathname ?? "";
    const fileName = decodeFileName(pathname.slice(BROWSER_USERSCRIPTS_PATH.length + 1));
    if (!isSafeScriptFileName(fileName)) {
      return translateError("invalid_file_name", "脚本文件名不合法", 400);
    }
    const path = findScriptFiles(dirs()).get(fileName);
    const source = path === undefined ? null : readText(path);
    if (source === null) return translateError("not_found", "未找到托管脚本文件", 404);
    return HttpServerResponse.text(source, {
      contentType: "text/javascript; charset=utf-8",
      headers: NO_STORE,
    });
  });

  const haken = (args: ReadonlyArray<string>, timeoutMs: number, stdin?: string) =>
    runHakenStudy(runner, { args, stdin, timeoutMs, env: options.env });

  const callProvider = (
    body: TranslateBody,
    to: string,
    provider: string,
    segments: TranslateBody["segments"],
    timeoutMs: number,
  ) =>
    haken(
      ["translate", "--json"],
      timeoutMs,
      JSON.stringify({ from: body.from, to, provider, segments }),
    ).pipe(
      Effect.map((outcome) => {
        if (outcome.status !== "ok") return outcome;
        const results = parseTranslateResults(outcome.data, segments);
        return results === null
          ? {
              status: "error" as const,
              code: "haken_bad_output",
              message: "haken translate 输出缺少 results 数组",
            }
          : { status: "ok" as const, results };
      }),
    );

  const translate = Effect.fn("BrowserUserscriptsHttp.translate")(function* () {
    yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const raw = yield* request.json.pipe(
      Effect.provideService(
        HttpIncomingMessage.MaxBodySize,
        ByteSize.bytes(MAX_TRANSLATE_BODY_BYTES),
      ),
      Effect.option,
    );
    if (Option.isNone(raw)) {
      return translateError("translate_invalid_input", "请求体不是合法 JSON 或超过 128 KiB", 400);
    }
    const body = validateTranslateBody(raw.value);
    if (typeof body === "string") return translateError("translate_invalid_input", body, 400);
    const blocked = studySiteBlock(
      body.pageUrl,
      body.pageTitle,
      companyPatternsOf(options.loadRules()),
    );
    if (blocked !== null) return json({ schema_version: 1, status: "skipped", reason: blocked });

    const config = yield* haken(["browser", "config", "--json"], CONFIG_TIMEOUT_MS);
    if (config.status !== "ok") {
      return config.status === "error"
        ? translateError(config.code, config.message)
        : json({ schema_version: 1, status: "skipped", reason: config.reason });
    }
    if (config.data.enabled !== true) {
      return json({ schema_version: 1, status: "skipped", reason: "disabled" });
    }
    const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
    const primary = text(config.data.provider);
    if (!primary || primary === "off") {
      return translateError("translate_failed", "haken 未配置网页翻译服务");
    }
    const fallbackName = text(config.data.fallback_provider);
    const fallback =
      fallbackName && fallbackName !== "off" && fallbackName !== primary ? fallbackName : null;
    const to = normalizeTranslateLanguageTag(
      body.to,
      text(config.data.target_language) || "zh-Hans",
    );

    const first = yield* callProvider(
      body,
      to,
      primary,
      body.segments,
      PRIMARY_TRANSLATE_TIMEOUT_MS,
    );
    if (first.status === "skipped") {
      return json({ schema_version: 1, status: "skipped", reason: first.reason });
    }
    if (first.status === "error") {
      const retryable =
        fallback !== null &&
        !["haken_missing", "haken_outdated", "translate_invalid_input"].includes(first.code);
      if (retryable) {
        const second = yield* callProvider(
          body,
          to,
          fallback,
          body.segments,
          FALLBACK_TRANSLATE_TIMEOUT_MS,
        );
        if (second.status === "ok") {
          return json({
            schema_version: 1,
            status: "ok",
            provider: fallback,
            results: second.results,
          });
        }
      }
      return translateError(first.code, first.message);
    }
    const results = [...first.results];
    const failed = results.flatMap((result, index) => (result.error === undefined ? [] : [index]));
    if (failed.length > 0 && fallback !== null) {
      const retry = yield* callProvider(
        body,
        to,
        fallback,
        failed.map((index) => body.segments[index]!),
        FALLBACK_TRANSLATE_TIMEOUT_MS,
      );
      if (retry.status === "ok") {
        failed.forEach((index, at) => {
          const replacement = retry.results[at];
          if (replacement !== undefined && replacement.error === undefined) {
            results[index] = replacement;
          }
        });
      }
    }
    return json({ schema_version: 1, status: "ok", provider: primary, results });
  });

  return Layer.mergeAll(
    HttpRouter.add("GET", BROWSER_USERSCRIPTS_PATH, list()),
    HttpRouter.add("GET", `${BROWSER_USERSCRIPTS_PATH}/*`, file()),
    HttpRouter.add("POST", BROWSER_TRANSLATE_PATH, Effect.interruptible(translate())),
  );
};

function readText(file: string): string | null {
  try {
    return NodeFS.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

export const makeBrowserUserscriptsRouteLayer = (options: BrowserUserscriptsRouteOptions) =>
  Layer.unwrap(
    Effect.gen(function* () {
      return routes(yield* ProcessRunner.ProcessRunner, options);
    }),
  ).pipe(Layer.provide(ProcessRunner.layer));

export const browserUserscriptsRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return makeBrowserUserscriptsRouteLayer({
      stateDir,
      loadRules: makeAutoTagsLoader(path.join(stateDir, AUTO_TAGS_FILE)),
    });
  }),
);
