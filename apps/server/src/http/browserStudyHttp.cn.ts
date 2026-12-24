// oxlint-disable effecttsgo/node-builtin-import -- 从 PATH 定位 haken 时需要同步检查可执行权限。
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { authenticateMediaRequest } from "../auth/http.ts";
import * as ServerConfig from "../config.ts";
import {
  AUTO_TAGS_FILE,
  makeAutoTagsLoader,
  type AutoTagsDocument,
} from "../orchestration-v2/autoTagReactor.cn.ts";
import * as ProcessRunner from "../processRunner.ts";

// Contract: .local/tmp/haken/1209-study-lookup/CONTRACT.md (haken `study`, schema v1).
export const BROWSER_STUDY_PATH = "/api/cn/browser/study";
export const HAKEN_BIN_ENV = "T3CODE_CN_HAKEN_BIN";
export const HAKEN_STUDY_COMMANDS = {
  lookup: { args: ["study", "lookup", "--json"], timeoutMs: 8_000 },
  explain: { args: ["study", "explain", "--json"], timeoutMs: 95_000 },
  vocab: { args: ["vocab", "add", "--json"], timeoutMs: 5_000 },
  compose: { args: ["study", "compose", "--json"], timeoutMs: 95_000 },
  // Apple on-device translation, answers in about half a second; never carries context.
  composeQuick: { args: ["study", "compose", "--quick", "--json"], timeoutMs: 5_000 },
} as const;
const COMPANY_RULE_TAG = "ETECH";
const HAKEN_OUTDATED_MESSAGE = "haken 版本过旧，请更新";
const MAX_TEXT_CHARS = 4000;
const MAX_SOURCE_URL_CHARS = 2000;
const MAX_BODY_BYTES = 32 * 1024;
const MAX_OUTPUT_BYTES = 512 * 1024;
const NO_STORE = { "cache-control": "no-store" };

export type HakenStudyOutcome =
  | { readonly status: "ok"; readonly data: Record<string, unknown> }
  | { readonly status: "error"; readonly code: string; readonly message: string }
  | { readonly status: "skipped"; readonly reason: StudySiteBlock };

export type StudySiteBlock = "unsupported" | "intranet" | "company";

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

export function companyPatternsOf(doc: AutoTagsDocument): ReadonlyArray<RegExp> {
  const patterns: Array<RegExp> = [];
  for (const rule of doc.rules) {
    if (rule.tag !== COMPANY_RULE_TAG) continue;
    for (const source of rule.titlePatterns ?? []) {
      try {
        patterns.push(new RegExp(source, "iu"));
      } catch {}
    }
  }
  return patterns;
}

/** Company rules hold title keywords, not domains, so both the host and the page title are matched. */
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

function resolveHakenBinary(env: NodeJS.ProcessEnv = process.env): string | null {
  const override = env[HAKEN_BIN_ENV]?.trim();
  // The login-shell PATH reaches the server only when reading it succeeds; haken installs to ~/.local/bin.
  const usual = env.HOME ? [NodePath.join(env.HOME, ".local", "bin", "haken")] : [];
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

const failure = (code: string, message: string): HakenStudyOutcome => ({
  status: "error",
  code,
  message,
});

/** haken writes JSON to stdout for failures too, so a non-zero exit is still parsed. */
function parseHakenOutput(stdout: string, exitCode: number | null): HakenStudyOutcome {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return failure("haken_bad_output", "haken 输出不是合法 JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return failure("haken_bad_output", "haken 输出不是 JSON 对象");
  }
  const record = parsed as Record<string, unknown>;
  if (record.schema_version !== 1) {
    return failure("haken_bad_output", "haken 输出的 schema_version 不是 1");
  }
  if (exitCode === 0) return { status: "ok", data: record };
  return typeof record.error_code === "string"
    ? failure(record.error_code, typeof record.error === "string" ? record.error : "")
    : failure("haken_bad_output", "haken 失败输出缺少 error_code");
}

export const runHakenStudy = Effect.fn("BrowserStudyHttp.runHaken")(function* (
  runner: ProcessRunner.ProcessRunner["Service"],
  input: {
    readonly args: ReadonlyArray<string>;
    readonly stdin?: string | undefined;
    readonly timeoutMs: number;
    readonly env?: NodeJS.ProcessEnv | undefined;
  },
) {
  const binary = resolveHakenBinary(input.env);
  if (binary === null) return failure("haken_missing", "本机未装 haken，查词不可用");
  const result = yield* Effect.result(
    runner.run({
      command: binary,
      args: input.args,
      ...(input.stdin !== undefined ? { stdin: input.stdin } : {}),
      ...(input.env !== undefined ? { env: input.env } : {}),
      timeout: input.timeoutMs,
      timeoutBehavior: "timedOutResult",
      maxOutputBytes: MAX_OUTPUT_BYTES,
    }),
  );
  if (result._tag === "Failure") {
    return result.failure._tag === "ProcessSpawnError"
      ? failure("haken_missing", "本机未装 haken，查词不可用")
      : failure("haken_bad_output", "读取 haken 输出失败");
  }
  const { stdout, stderr, code, timedOut } = result.success;
  if (timedOut) return failure("haken_timeout", "haken 超时未返回");
  // Older builds report unknown flags on stderr or inside the JSON error.
  if (
    (code === 2 && /unexpected argument '--quick'/u.test(stdout)) ||
    (stdout.trim() === "" && (code === 2 || /unrecognized subcommand/iu.test(stderr)))
  ) {
    return failure("haken_outdated", HAKEN_OUTDATED_MESSAGE);
  }
  return parseHakenOutput(stdout, code);
});

export type HakenStatus = "ok" | "haken_missing" | "haken_outdated";

/** Old haken builds lack `study`; clap then exits non-zero on `study --help`. A slow probe counts as ok. */
export const probeHaken = Effect.fn("BrowserStudyHttp.probeHaken")(function* (
  runner: ProcessRunner.ProcessRunner["Service"],
  env?: NodeJS.ProcessEnv,
) {
  const binary = resolveHakenBinary(env);
  if (binary === null) return "haken_missing" satisfies HakenStatus;
  const result = yield* Effect.result(
    runner.run({
      command: binary,
      args: ["study", "--help"],
      ...(env !== undefined ? { env } : {}),
      timeout: HAKEN_STUDY_COMMANDS.vocab.timeoutMs,
      timeoutBehavior: "timedOutResult",
      maxOutputBytes: MAX_OUTPUT_BYTES,
    }),
  );
  if (result._tag === "Failure") return "haken_missing" satisfies HakenStatus;
  return (
    result.success.timedOut || result.success.code === 0 ? "ok" : "haken_outdated"
  ) satisfies HakenStatus;
});

/** Every stdin shape denies unknown fields, so only contract keys are written. */
function studyStdin(
  text: string,
  rawContext: string | undefined,
  page?: { readonly pageUrl: string; readonly record?: boolean },
): string {
  const context = rawContext?.slice(0, MAX_TEXT_CHARS);
  return JSON.stringify({
    text,
    ...(context !== undefined ? { context } : {}),
    ...(page !== undefined && page.pageUrl.length <= MAX_SOURCE_URL_CHARS
      ? { source_url: page.pageUrl }
      : {}),
    ...(page?.record !== undefined ? { record: page.record } : {}),
  });
}

const LookupRequest = Schema.Struct({
  text: Schema.String,
  context: Schema.optional(Schema.String),
  pageUrl: Schema.String,
  pageTitle: Schema.optional(Schema.String),
});
const ExplainRequest = Schema.Struct({
  text: Schema.String,
  context: Schema.optional(Schema.String),
});
const VocabRequest = Schema.Struct({
  word: Schema.String,
  translation: Schema.optional(Schema.NullOr(Schema.String)),
  note: Schema.optional(Schema.String),
  pageUrl: Schema.optional(Schema.String),
});

const readBody = Effect.fn("BrowserStudyHttp.readBody")(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  return yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_BODY_BYTES)),
    Effect.option,
  );
});
const decodeLookup = Schema.decodeUnknownOption(LookupRequest);
const decodeExplain = Schema.decodeUnknownOption(ExplainRequest);
const decodeVocab = Schema.decodeUnknownOption(VocabRequest);

const validText = (text: string) => {
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_TEXT_CHARS ? trimmed : null;
};

const respond = (outcome: HakenStudyOutcome) =>
  HttpServerResponse.jsonUnsafe(outcome, { headers: NO_STORE });
const badRequest = () =>
  HttpServerResponse.jsonUnsafe(
    { error: "The request body is not valid." },
    { status: 400, headers: NO_STORE },
  );

export interface BrowserStudyRouteOptions {
  readonly loadRules: () => AutoTagsDocument;
  readonly env?: NodeJS.ProcessEnv | undefined;
}

const routes = (
  runner: ProcessRunner.ProcessRunner["Service"],
  options: BrowserStudyRouteOptions,
) => {
  const run = (
    command: keyof typeof HAKEN_STUDY_COMMANDS,
    extraArgs: Array<string>,
    stdin?: string,
  ) =>
    runHakenStudy(runner, {
      args: [...HAKEN_STUDY_COMMANDS[command].args, ...extraArgs],
      stdin,
      timeoutMs: HAKEN_STUDY_COMMANDS[command].timeoutMs,
      env: options.env,
    });

  const status = Effect.fn("BrowserStudyHttp.status")(function* () {
    yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
    const hakenStatus = yield* probeHaken(runner, options.env);
    return HttpServerResponse.jsonUnsafe(
      { status: hakenStatus, available: hakenStatus === "ok" },
      { headers: NO_STORE },
    );
  });

  /** Lookup and compose send page text out, so they answer only on ordinary pages. */
  const onPage = (command: "lookup" | "compose" | "composeQuick", name: string) =>
    Effect.fn(name)(function* () {
      yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
      const body = Option.flatMap(yield* readBody(), decodeLookup);
      if (Option.isNone(body)) return badRequest();
      const text = validText(body.value.text);
      if (text === null) return badRequest();
      const blocked = studySiteBlock(
        body.value.pageUrl,
        body.value.pageTitle,
        companyPatternsOf(options.loadRules()),
      );
      if (blocked !== null) return respond({ status: "skipped", reason: blocked });
      const page =
        command === "lookup"
          ? { pageUrl: body.value.pageUrl, record: true }
          : { pageUrl: body.value.pageUrl };
      const context = command === "composeQuick" ? undefined : body.value.context;
      return respond(yield* run(command, [], studyStdin(text, context, page)));
    });
  const lookup = onPage("lookup", "BrowserStudyHttp.lookup");
  const compose = onPage("compose", "BrowserStudyHttp.compose");
  const composeQuick = onPage("composeQuick", "BrowserStudyHttp.composeQuick");

  const explain = Effect.fn("BrowserStudyHttp.explain")(function* () {
    yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
    const body = Option.flatMap(yield* readBody(), decodeExplain);
    if (Option.isNone(body)) return badRequest();
    const text = validText(body.value.text);
    if (text === null) return badRequest();
    return respond(yield* run("explain", [], studyStdin(text, body.value.context)));
  });

  const vocab = Effect.fn("BrowserStudyHttp.vocab")(function* () {
    yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
    const body = Option.flatMap(yield* readBody(), decodeVocab);
    if (Option.isNone(body)) return badRequest();
    const word = validText(body.value.word);
    if (word === null) return badRequest();
    const translation = body.value.translation?.trim();
    const note = body.value.note?.trim();
    const host = body.value.pageUrl === undefined ? null : URL.parse(body.value.pageUrl)?.hostname;
    return respond(
      yield* run("vocab", [
        "--word",
        word,
        "--language",
        "en",
        ...(translation ? ["--translation", translation] : []),
        ...(note ? ["--note", note] : []),
        ...(host ? ["--source", host] : []),
      ]),
    );
  });

  return Layer.mergeAll(
    HttpRouter.add("GET", `${BROWSER_STUDY_PATH}/status`, status()),
    HttpRouter.add("POST", `${BROWSER_STUDY_PATH}/lookup`, Effect.interruptible(lookup())),
    HttpRouter.add("POST", `${BROWSER_STUDY_PATH}/explain`, Effect.interruptible(explain())),
    HttpRouter.add("POST", `${BROWSER_STUDY_PATH}/vocab`, Effect.interruptible(vocab())),
    HttpRouter.add("POST", `${BROWSER_STUDY_PATH}/compose`, Effect.interruptible(compose())),
    HttpRouter.add(
      "POST",
      `${BROWSER_STUDY_PATH}/compose-quick`,
      Effect.interruptible(composeQuick()),
    ),
  );
};

export const makeBrowserStudyRouteLayer = (options: BrowserStudyRouteOptions) =>
  Layer.unwrap(
    Effect.gen(function* () {
      return routes(yield* ProcessRunner.ProcessRunner, options);
    }),
  ).pipe(Layer.provide(ProcessRunner.layer));

export const browserStudyRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return makeBrowserStudyRouteLayer({
      loadRules: makeAutoTagsLoader(path.join(stateDir, AUTO_TAGS_FILE)),
    });
  }),
);
