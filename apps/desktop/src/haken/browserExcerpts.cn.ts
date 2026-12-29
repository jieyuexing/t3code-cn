// oxlint-disable effecttsgo/node-builtin-import -- 桌面适配器计算稳定的入库身份。
import * as NodeCrypto from "node:crypto";

import {
  BROWSER_EXCERPT_MAX_TEXT,
  BROWSER_EXCERPT_MAX_TITLE,
  BrowserExcerptTimestampSchema,
  type BrowserExcerpt,
  type BrowserExcerptErrorCode,
  type BrowserExcerptListResult,
  type BrowserExcerptRange,
  type BrowserExcerptReadInput,
  type BrowserExcerptReadResult,
  type BrowserExcerptSaveInput,
  type BrowserExcerptSaveResult,
} from "@t3tools/contracts/browserExcerpts.cn";

import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { safeBrowserExcerptSource } from "../preview/browserExcerptSource.cn.ts";
import {
  defaultRunHakenProcess,
  resolveHakenBinary,
  type HakenProcessRunner,
  type HakenProcessRunResult,
} from "./hakenDesktop.cn.ts";

const CALLER = "t3-browser-excerpts";
const MARKER = "T3EXCERPT";
const TITLE_PREFIX = `${MARKER} `;
const TIMEOUT_MS = 8_000;
const MAX_LIST_BYTES = 8 * 1024 * 1024;
const MAX_RECEIPT_BYTES = 16 * 1024;
const INSTANCE = "t3-browser-excerpt";
const MAX_RANGE_MS = 26 * 60 * 60 * 1000;
const isTimestamp = Schema.is(BrowserExcerptTimestampSchema);
const sortableTimestamp = (value: string) =>
  value.replace(
    /(?:\.(\d{1,9}))?Z$/u,
    (_, fraction: string | undefined) => `.${(fraction ?? "").padEnd(9, "0")}Z`,
  );

const failure = (code: BrowserExcerptErrorCode) => ({ ok: false as const, code });

interface Selection {
  readonly url: URL;
  readonly title: string;
  readonly text: string;
}

interface BrowserExcerptDeps {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly resolveBinary?: typeof resolveHakenBinary | undefined;
  readonly runProcess?: HakenProcessRunner | undefined;
  readonly siteBlocked: (url: string, title: string) => boolean;
}

function readJson(stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function runError(run: HakenProcessRunResult): BrowserExcerptErrorCode {
  if (run.timedOut) return "timeout";
  if (run.overflow) return "output_limit";
  if (run.spawnErrorCode === "ENOENT") return "missing";
  const error = record(readJson(run.stdout));
  const code = error?.error_code;
  if (run.code === 9 || code === "read_denied") return "read_denied";
  if (run.code === 3) return "outdated";
  if (run.code === 4) return "migration_required";
  if (
    run.code === 2 &&
    /unrecognized subcommand|unexpected argument/iu.test(
      `${run.stderr} ${typeof error?.error === "string" ? error.error : ""}`,
    )
  ) {
    return "outdated";
  }
  if (run.code === 0) return "bad_output";
  return "failed";
}

export function makeBrowserExcerptService(deps: BrowserExcerptDeps) {
  const env = deps.env ?? process.env;
  const runProcess = deps.runProcess ?? defaultRunHakenProcess;
  const run = async (args: ReadonlyArray<string>, maxOutputBytes: number, stdin?: string) => {
    const command = (deps.resolveBinary ?? resolveHakenBinary)(env);
    if (command === null) return null;
    try {
      return await runProcess({ command, args, env, stdin, maxOutputBytes, timeoutMs: TIMEOUT_MS });
    } catch {
      return { code: null, stdout: "", stderr: "", timedOut: false, overflow: false };
    }
  };
  const isFailedRun = (result: HakenProcessRunResult) =>
    result.code !== 0 || result.timedOut || result.overflow || result.spawnErrorCode !== undefined;

  const save = async (
    selection: Selection,
    privacy: BrowserExcerptSaveInput["privacy"],
  ): Promise<BrowserExcerptSaveResult> => {
    const url = safeBrowserExcerptSource(selection.url.href);
    if (!url || deps.siteBlocked(url.href, selection.title)) return failure("blocked_site");
    const text = selection.text.trim();
    if (!text) return failure("no_selection");
    if (text.length > BROWSER_EXCERPT_MAX_TEXT) return failure("too_large");
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(text)) return failure("protected_selection");

    // 隐私选项变化时另存一条，重试不会覆盖此前条目的隐私等级。
    const identityUrl = new URL(url.href);
    if (!/^#[/!]/u.test(identityUrl.hash)) identityUrl.hash = "";
    const hash = NodeCrypto.createHash("sha256")
      .update(JSON.stringify([identityUrl.href, text, privacy]))
      .digest("hex");
    const externalId = `excerpt:${hash}`;
    const title = `${TITLE_PREFIX}${selection.title.replace(/\p{Cc}/gu, " ").trim() || url.hostname}`;
    if (Buffer.byteLength(title, "utf8") > BROWSER_EXCERPT_MAX_TITLE) return failure("too_large");
    const input = {
      source: "web",
      instance: INSTANCE,
      external_id: externalId,
      link: url.href,
      title,
      text,
      privacy_tier: privacy,
      attention_level: "l2_intentional",
      tags: [INSTANCE],
    };
    const result = await run(
      ["ingest", "item", "--file", "-", "--json"],
      MAX_RECEIPT_BYTES,
      JSON.stringify(input),
    );
    if (!result) return failure("missing");
    if (isFailedRun(result)) return failure(runError(result));
    const output = record(readJson(result.stdout));
    const row =
      Array.isArray(output?.items) && output.items.length === 1 ? record(output.items[0]) : null;
    if (
      row?.status === "rejected" ||
      (typeof output?.rejected === "number" && output.rejected > 0)
    ) {
      return failure("rejected");
    }
    if (
      !row ||
      row.index !== 0 ||
      row.external_id !== externalId ||
      output?.schema_version !== 1 ||
      output.rejected !== 0 ||
      (row.privacy_tier !== "private" && row.privacy_tier !== "local_only") ||
      (privacy === "local_only" && row.privacy_tier !== "local_only") ||
      (row.status !== "inserted" && row.status !== "revised" && row.status !== "unchanged") ||
      output[row.status] !== 1 ||
      ["inserted", "revised", "unchanged"].some(
        (status) => status !== row.status && output[status] !== 0,
      )
    ) {
      return failure("bad_output");
    }
    return {
      ok: true,
      status: row.status === "unchanged" ? "unchanged" : "saved",
      privacy: row.privacy_tier,
    };
  };

  const readTimeline = async (bounds?: BrowserExcerptRange): Promise<BrowserExcerptListResult> => {
    const result = await run(
      [
        "--caller",
        CALLER,
        "timeline",
        "--source",
        "web",
        "--query",
        MARKER,
        ...(bounds ? ["--from", bounds.from, "--to", bounds.to] : []),
        "--json",
      ],
      MAX_LIST_BYTES,
    );
    if (!result) return failure("missing");
    if (isFailedRun(result)) {
      const error = record(readJson(result.stdout));
      if (result.code === 1 && error?.error === "store does not exist; run haken store init") {
        return { ok: true, excerpts: [] };
      }
      return failure(runError(result));
    }
    const rows = readJson(result.stdout);
    if (!Array.isArray(rows)) return failure("bad_output");
    const lower = bounds ? sortableTimestamp(bounds.from) : null;
    const upper = bounds ? sortableTimestamp(bounds.to) : null;
    const excerpts: BrowserExcerpt[] = [];
    const readableKeys = new Set<string>();
    for (const value of rows as ReadonlyArray<unknown>) {
      const row = record(value);
      if (!row || row.source !== "web" || !isTimestamp(row.started_at)) {
        return failure("bad_output");
      }
      if (lower !== null && upper !== null) {
        const timestamp = sortableTimestamp(row.started_at);
        if (timestamp < lower || timestamp > upper) continue;
      }
      if (typeof row.title !== "string" || typeof row.link !== "string") continue;
      if (!row.title.startsWith(TITLE_PREFIX)) continue;
      const title = row.title.slice(TITLE_PREFIX.length);
      const url = safeBrowserExcerptSource(row.link);
      if (
        !url ||
        !title.trim() ||
        title.length > BROWSER_EXCERPT_MAX_TITLE ||
        deps.siteBlocked(url.href, title) ||
        !Number.isFinite(Date.parse(row.started_at))
      ) {
        continue;
      }
      const cognitive = record(record(row.structured)?.cognitive);
      const body = row.body;
      if (
        typeof body === "string" &&
        (!Array.isArray(cognitive?.tags) || !cognitive.tags.includes(INSTANCE))
      ) {
        continue;
      }
      if (
        body !== undefined &&
        body !== null &&
        (typeof body !== "string" || !body.trim() || body.length > BROWSER_EXCERPT_MAX_TEXT)
      ) {
        return failure("bad_output");
      }
      const text = typeof body === "string" ? body : null;
      const key =
        text === null
          ? `${row.started_at}:${excerpts.length}`
          : NodeCrypto.createHash("sha256")
              .update(JSON.stringify([row.started_at, title, url.href, text]))
              .digest("hex");
      if (text !== null) {
        if (readableKeys.has(key)) continue;
        readableKeys.add(key);
      }
      excerpts.push({ key, title, url: url.href, savedAt: row.started_at, text });
    }
    excerpts.sort((a, b) =>
      sortableTimestamp(b.savedAt).localeCompare(sortableTimestamp(a.savedAt)),
    );
    return { ok: true, excerpts };
  };

  const list = async (range?: BrowserExcerptRange): Promise<BrowserExcerptListResult> => {
    if (!range) return readTimeline();
    const startMs = Date.parse(range.from);
    const endMs = Date.parse(range.to);
    if (
      !Number.isFinite(startMs) ||
      !Number.isFinite(endMs) ||
      endMs <= startMs ||
      endMs - startMs > MAX_RANGE_MS ||
      DateTime.formatIso(DateTime.makeUnsafe(startMs)) !== range.from ||
      DateTime.formatIso(DateTime.makeUnsafe(endMs)) !== range.to
    ) {
      return failure("invalid_range");
    }
    // timeline 的上界是含端点的；日期或分钟窗口的下一窗口从整点开始。
    const inclusiveEnd = DateTime.formatIso(DateTime.makeUnsafe(endMs - 1)).replace(
      /Z$/u,
      "999999Z",
    );
    return readTimeline({ from: range.from, to: inclusiveEnd });
  };

  const readForQuote = async (
    input: BrowserExcerptReadInput,
  ): Promise<BrowserExcerptReadResult> => {
    if (!isTimestamp(input.savedAt) || !Number.isFinite(Date.parse(input.savedAt))) {
      return failure("invalid_range");
    }
    const result = await readTimeline({ from: input.savedAt, to: input.savedAt });
    if (!result.ok) return result;
    const excerpt = result.excerpts.find(
      (row) => row.savedAt === input.savedAt && row.key === input.key,
    );
    return excerpt && excerpt.text !== null
      ? { ok: true, excerpt: { ...excerpt, text: excerpt.text } }
      : failure("excerpt_changed");
  };

  return { save, list, readForQuote };
}
