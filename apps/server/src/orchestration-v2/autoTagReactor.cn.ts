// oxlint-disable effecttsgo/node-builtin-import -- pure path matching and mtime-cached config reads use synchronous Node fs/path.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isListedThreadLineage,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
  type ThreadGroup,
} from "@t3tools/contracts/orchestrationV2";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { forkParked } from "../serverActivation.ts";
import { COMPANY_MARKER_TAG, COMPANY_TAG, COMPANY_TAG_KEY } from "./companyTagGuard.cn.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { canShareGroup } from "./threadGroups.ts";

export const AUTO_TAGS_FILE = "cn-auto-tags.json";
const AUTO_TAG_MARKER_PREFIX = "cn:auto:";
const AUTO_TAG_UNTAG_PREFIX = "cn:untag:";
export { COMPANY_TAG_KEY };
export const COMPANY_AUTO_TAG = `${AUTO_TAG_MARKER_PREFIX}${COMPANY_TAG_KEY}`;
const COMPANY_UNTAG = `${AUTO_TAG_UNTAG_PREFIX}${COMPANY_TAG_KEY}`;
// 规则自动打上的可见 ETECH 带此标记，MCP 不把它当成本人手动标签。
// 刻意不用 `cn:auto:` 前缀：该前缀下的 ETECH 是旧版隐藏标记，客户端保持不显示。
export const COMPANY_AUTO_VISIBLE_TAG = `cn:auto-visible:${COMPANY_TAG_KEY}`;

const MAX_TAG_LENGTH = 64;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const MAX_CACHE_ENTRIES = 4096;

export interface AutoTagMcpToolRule {
  readonly server: string;
  readonly toolPattern: string;
}

export interface AutoTagRule {
  readonly tag: string;
  readonly projectRoots?: ReadonlyArray<string> | undefined;
  readonly relativePathPrefixes?: ReadonlyArray<string> | undefined;
  readonly absolutePathPrefixes?: ReadonlyArray<string> | undefined;
  readonly mcpTools?: ReadonlyArray<AutoTagMcpToolRule> | undefined;
  readonly commandPatterns?: ReadonlyArray<string> | undefined;
  readonly titlePatterns?: ReadonlyArray<string> | undefined;
  readonly projectNamePatterns?: ReadonlyArray<string> | undefined;
  /** 侧栏 ETECH 单独匹配业务路径与标题，缺省时不使用后台的宽泛条件。 */
  readonly visibleRelativePathPrefixes?: ReadonlyArray<string> | undefined;
  readonly visibleTitlePatterns?: ReadonlyArray<string> | undefined;
}

export interface AutoTagTitleRule {
  readonly tag: string;
  readonly titlePatterns?: ReadonlyArray<string> | undefined;
  readonly projectNamePatterns?: ReadonlyArray<string> | undefined;
}

export interface AutoTagTitleRulesDocument {
  readonly version: 1;
  readonly rules: ReadonlyArray<AutoTagTitleRule>;
}

export interface AutoTagsDocument {
  readonly version: 1;
  readonly rules: ReadonlyArray<AutoTagRule>;
}

const EMPTY_AUTO_TAGS_DOCUMENT: AutoTagsDocument = {
  version: 1,
  rules: [],
};

const RawMcpToolRuleSchema = Schema.Struct({
  server: Schema.String,
  toolPattern: Schema.String,
});

const RawAutoTagRuleSchema = Schema.Struct({
  tag: Schema.String,
  projectRoots: Schema.optional(Schema.Array(Schema.String)),
  relativePathPrefixes: Schema.optional(Schema.Array(Schema.String)),
  absolutePathPrefixes: Schema.optional(Schema.Array(Schema.String)),
  mcpTools: Schema.optional(Schema.Array(RawMcpToolRuleSchema)),
  commandPatterns: Schema.optional(Schema.Array(Schema.String)),
  titlePatterns: Schema.optional(Schema.Array(Schema.String)),
  projectNamePatterns: Schema.optional(Schema.Array(Schema.String)),
  visibleRelativePathPrefixes: Schema.optional(Schema.Array(Schema.String)),
  visibleTitlePatterns: Schema.optional(Schema.Array(Schema.String)),
});

const RawAutoTagsDocumentSchema = Schema.Struct({
  version: Schema.Literal(1),
  rules: Schema.Array(RawAutoTagRuleSchema),
});

const decodeRawDocument = Schema.decodeUnknownOption(RawAutoTagsDocumentSchema);

function normalizeTagName(raw: string): string | null {
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_TAG_LENGTH ||
    CONTROL_CHAR_RE.test(trimmed) ||
    trimmed.toLowerCase().startsWith("cn:")
  ) {
    return null;
  }
  return trimmed;
}

function normalizeRelativePrefix(raw: string): string | null {
  let normalized = raw.trim().replaceAll("\\", "/");
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  normalized = normalized.replace(/\/+$/u, "");
  if (
    normalized.length === 0 ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../")
  ) {
    return null;
  }
  if (NodePath.isAbsolute(normalized)) return null;
  return normalized;
}

function normalizeAbsolutePrefix(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  return NodePath.resolve(trimmed);
}

function compileCaseInsensitivePattern(source: string): RegExp | null {
  if (source.length === 0) return null;
  try {
    return new RegExp(source, "i");
  } catch {
    return null;
  }
}

function normalizeRegexPatterns(raw: ReadonlyArray<string> | undefined): Array<string> | undefined {
  if (raw === undefined) return undefined;
  const valid: Array<string> = [];
  for (const item of raw) {
    if (item.length === 0 || compileCaseInsensitivePattern(item) === null) continue;
    valid.push(item);
  }
  return valid.length > 0 ? valid : undefined;
}

export function extractTitleTagRules(doc: AutoTagsDocument): AutoTagTitleRulesDocument {
  const rules: Array<AutoTagTitleRule> = [];
  for (const rule of doc.rules) {
    // 客户端按规则顺序给大类配色。只保留名称，不下发公司资料的匹配条件。
    if (rule.tag.trim().toLowerCase() === COMPANY_TAG_KEY) {
      rules.push({ tag: COMPANY_TAG });
      continue;
    }
    const titlePatterns = normalizeRegexPatterns(rule.titlePatterns);
    const projectNamePatterns = normalizeRegexPatterns(rule.projectNamePatterns);
    if (titlePatterns === undefined && projectNamePatterns === undefined) continue;
    rules.push({
      tag: rule.tag,
      ...(titlePatterns !== undefined ? { titlePatterns } : {}),
      ...(projectNamePatterns !== undefined ? { projectNamePatterns } : {}),
    });
  }
  return { version: 1, rules };
}

export function parseAutoTagsDocument(rawJson: string): AutoTagsDocument | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  const decoded = decodeRawDocument(parsed);
  if (Option.isNone(decoded)) return null;

  const rules: Array<AutoTagRule> = [];
  for (const rawRule of decoded.value.rules) {
    const tag = normalizeTagName(rawRule.tag);
    if (tag === null) return null;

    const projectRoots = rawRule.projectRoots
      ?.map((item) => normalizeAbsolutePrefix(item))
      .filter((item): item is string => item !== null);
    const relativePathPrefixes = rawRule.relativePathPrefixes
      ?.map((item) => normalizeRelativePrefix(item))
      .filter((item): item is string => item !== null);
    const visibleRelativePathPrefixes = rawRule.visibleRelativePathPrefixes
      ?.map(normalizeRelativePrefix)
      .filter((item): item is string => item !== null);
    const absolutePathPrefixes = rawRule.absolutePathPrefixes
      ?.map((item) => normalizeAbsolutePrefix(item))
      .filter((item): item is string => item !== null);
    const mcpTools = rawRule.mcpTools
      ?.map((item) => ({
        server: item.server.trim(),
        toolPattern: item.toolPattern.trim(),
      }))
      .filter((item) => item.server.length > 0 && item.toolPattern.length > 0);
    const commandPatterns = rawRule.commandPatterns
      ?.map((item) => item.trim().replace(/\s+/gu, " "))
      .filter((item) => item.length > 0);
    const titlePatterns = normalizeRegexPatterns(rawRule.titlePatterns);
    const projectNamePatterns = normalizeRegexPatterns(rawRule.projectNamePatterns);
    const visibleTitlePatterns = normalizeRegexPatterns(rawRule.visibleTitlePatterns);

    rules.push({
      tag,
      ...(projectRoots && projectRoots.length > 0 ? { projectRoots } : {}),
      ...(relativePathPrefixes && relativePathPrefixes.length > 0 ? { relativePathPrefixes } : {}),
      ...(absolutePathPrefixes && absolutePathPrefixes.length > 0 ? { absolutePathPrefixes } : {}),
      ...(mcpTools && mcpTools.length > 0 ? { mcpTools } : {}),
      ...(commandPatterns && commandPatterns.length > 0 ? { commandPatterns } : {}),
      ...(titlePatterns !== undefined ? { titlePatterns } : {}),
      ...(projectNamePatterns !== undefined ? { projectNamePatterns } : {}),
      ...(visibleRelativePathPrefixes?.length ? { visibleRelativePathPrefixes } : {}),
      ...(visibleTitlePatterns !== undefined ? { visibleTitlePatterns } : {}),
    });
  }

  return { version: 1, rules };
}

export function makeAutoTagsLoader(filePath: string) {
  let cached: {
    readonly mtimeMs: number;
    readonly size: number;
    readonly doc: AutoTagsDocument;
  } | null = null;

  return (): AutoTagsDocument => {
    let stat: NodeFS.Stats;
    try {
      stat = NodeFS.statSync(filePath);
    } catch {
      cached = null;
      return EMPTY_AUTO_TAGS_DOCUMENT;
    }

    if (cached !== null && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.doc;
    }

    let raw: string;
    try {
      raw = NodeFS.readFileSync(filePath, "utf8");
    } catch {
      cached = { mtimeMs: stat.mtimeMs, size: stat.size, doc: EMPTY_AUTO_TAGS_DOCUMENT };
      return EMPTY_AUTO_TAGS_DOCUMENT;
    }

    const doc = parseAutoTagsDocument(raw) ?? EMPTY_AUTO_TAGS_DOCUMENT;
    cached = { mtimeMs: stat.mtimeMs, size: stat.size, doc };
    return doc;
  };
}

// Codex runs each command as `/bin/zsh -lc <script>`, quoting the script in pieces.
const SHELL_WRAPPER =
  /^\s*(?:\/usr\/bin\/env\s+)?(?:\S*\/)?(?:ba|z|da|k)?sh\s+-[a-z]*c\s+(?=["'])([\s\S]*)$/u;
const SHELL_WORD_PIECE = /"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'|\\([\s\S])|(\S)/gu;
const HEREDOC_OPENER = /<<-?[ \t]*(['"]?)(\w+)\1/uy;
const COMMAND_SEPARATOR = /&&|\|\||[;|\n]/u;
const COMMAND_SEPARATORS = new RegExp(COMMAND_SEPARATOR, "gu");

function unwrapShellScript(input: string): string {
  let current = input;
  for (let depth = 0; depth < 2; depth++) {
    const [, wrapped] = SHELL_WRAPPER.exec(current) ?? [];
    if (wrapped === undefined) break;
    current = Array.from(
      wrapped.matchAll(SHELL_WORD_PIECE),
      ([, double, single, escaped, bare]) =>
        double?.replace(/\\(["\\$`])/gu, "$1") ?? single ?? escaped ?? bare,
    ).join("");
  }
  return current;
}

function heredocOpener(script: string, at: number) {
  HEREDOC_OPENER.lastIndex = at;
  const [, , tag] = HEREDOC_OPENER.exec(script) ?? [];
  return tag === undefined ? undefined : { end: HEREDOC_OPENER.lastIndex, tag };
}

function heredocBodyEnd(script: string, lineStart: number, tag: string): number {
  while (lineStart !== -1) {
    const lineEnd = script.indexOf("\n", lineStart + 1);
    const end = lineEnd === -1 ? script.length : lineEnd;
    if (script.slice(lineStart + 1, end).trim() === tag) return end;
    lineStart = lineEnd;
  }
  return script.length;
}

function heredocEnd(script: string, at: number): number | undefined {
  const heredoc = heredocOpener(script, at);
  if (heredoc === undefined) return undefined;
  const lineStart = script.indexOf("\n", heredoc.end);
  return lineStart === -1 ? undefined : heredocBodyEnd(script, lineStart, heredoc.tag);
}

function doubleQuoteEnd(script: string, at: number): number {
  let index = at + 1;
  while (index < script.length) {
    const char = script[index];
    if (char === '"') return index + 1;
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (script.startsWith("$(", index)) {
      let opener = index + 2;
      while (opener < script.length && !'"()'.includes(script[opener] ?? "")) {
        if (script.startsWith("<<", opener)) break;
        opener++;
      }
      const end = heredocEnd(script, opener);
      index = end ?? index + 2;
      continue;
    }
    index++;
  }
  return script.length;
}

interface CarriedPiece {
  readonly start: number;
  readonly end: number;
  readonly kind: "escape" | "quote" | "comment" | "heredoc";
}

function scanCarriedPieces(script: string): ReadonlyArray<CarriedPiece> {
  const pieces: Array<CarriedPiece> = [];
  const pending: Array<{ readonly tag: string }> = [];
  let wordStart = true;
  let index = 0;
  const carry = (end: number, kind: CarriedPiece["kind"]) => {
    pieces.push({ start: index, end: Math.min(end, script.length), kind });
    index = end;
    wordStart = false;
  };
  while (index < script.length) {
    const char = script[index] ?? "";
    if (char === "\n" && pending.length > 0) {
      for (const { tag } of pending) {
        if (index >= script.length) break;
        const end = heredocBodyEnd(script, index, tag);
        pieces.push({ start: index, end, kind: "heredoc" });
        index = end;
      }
      pending.length = 0;
    } else if (char === "\\") {
      carry(index + 2, "escape");
    } else if (script.startsWith("$'", index)) {
      let end = index + 2;
      while (end < script.length && script[end] !== "'") end += script[end] === "\\" ? 2 : 1;
      carry(end + 1, "quote");
    } else if (char === "'") {
      const close = script.indexOf("'", index + 1);
      carry(close === -1 ? script.length : close + 1, "quote");
    } else if (char === '"') {
      carry(doubleQuoteEnd(script, index), "quote");
    } else if (char === "#" && wordStart) {
      const lineEnd = script.indexOf("\n", index);
      carry(lineEnd === -1 ? script.length : lineEnd, "comment");
    } else if (script.startsWith("<<<", index)) {
      index += 3;
      wordStart = false;
    } else {
      const heredoc = char === "<" ? heredocOpener(script, index) : undefined;
      if (heredoc !== undefined) {
        pending.push({ tag: heredoc.tag });
        index = heredoc.end;
        wordStart = false;
      } else {
        wordStart = /[\s;&|(]/u.test(char);
        index++;
      }
    }
  }
  return pieces;
}

function replacePieces(
  script: string,
  pieces: ReadonlyArray<CarriedPiece>,
  replace: (piece: CarriedPiece) => string,
): string {
  let result = "";
  let index = 0;
  for (const piece of pieces) {
    result += script.slice(index, piece.start) + replace(piece);
    index = piece.end;
  }
  return result + script.slice(index);
}

/** Strips heredoc bodies and comments while keeping quoted arguments intact for path parsing. */
function cleanCommandSegments(script: string): ReadonlyArray<string> {
  const pieces = scanCarriedPieces(script);
  const cleaned = replacePieces(script, pieces, (piece) =>
    piece.kind === "heredoc" || piece.kind === "comment"
      ? ""
      : script.slice(piece.start, piece.end),
  );
  const cleanedPieces = scanCarriedPieces(cleaned);
  const masked = replacePieces(cleaned, cleanedPieces, ({ start, end }) => "_".repeat(end - start));
  const segments: Array<string> = [];
  let start = 0;
  for (const separator of masked.matchAll(COMMAND_SEPARATORS)) {
    segments.push(cleaned.slice(start, separator.index));
    start = separator.index + separator[0].length;
  }
  segments.push(cleaned.slice(start));
  return segments;
}

function shellCodeForPatternMatch(script: string): string {
  const pieces = scanCarriedPieces(script);
  return replacePieces(script, pieces, ({ start, end, kind }) => {
    if (kind === "escape") return script.slice(start, end);
    if (kind === "heredoc" || kind === "comment") return "";
    return "''";
  });
}

function tokenizeShellSegment(
  segment: string,
): ReadonlyArray<{ readonly value: string; readonly quoted: boolean }> {
  const tokens: Array<{ readonly value: string; readonly quoted: boolean }> = [];
  let index = 0;

  while (index < segment.length) {
    while (index < segment.length && /\s/u.test(segment[index]!)) index++;
    if (index >= segment.length) break;

    let value = "";
    let quoted = false;
    while (index < segment.length && !/\s/u.test(segment[index]!)) {
      const char = segment[index]!;
      if (char === "\\") {
        if (index + 1 < segment.length) {
          value += segment[index + 1]!;
          index += 2;
        } else {
          index++;
        }
      } else if (segment.startsWith("$'", index)) {
        quoted = true;
        index += 2;
        while (index < segment.length && segment[index] !== "'") {
          if (segment[index] === "\\" && index + 1 < segment.length) {
            value += segment[index + 1]!;
            index += 2;
          } else {
            value += segment[index]!;
            index++;
          }
        }
        if (index < segment.length && segment[index] === "'") index++;
      } else if (char === "'") {
        quoted = true;
        index++;
        const close = segment.indexOf("'", index);
        if (close === -1) {
          value += segment.slice(index);
          index = segment.length;
        } else {
          value += segment.slice(index, close);
          index = close + 1;
        }
      } else if (char === '"') {
        quoted = true;
        index++;
        while (index < segment.length && segment[index] !== '"') {
          if (segment[index] === "\\" && index + 1 < segment.length) {
            const next = segment[index + 1]!;
            value += '"\\$`'.includes(next) ? next : `\\${next}`;
            index += 2;
          } else {
            value += segment[index]!;
            index++;
          }
        }
        if (index < segment.length && segment[index] === '"') index++;
      } else {
        value += char;
        index++;
      }
    }

    if (value.length > 0 || quoted) {
      tokens.push({ value, quoted });
    }
  }

  return tokens;
}

const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u;
const REDIRECT_PREFIX_RE = /^(?:[0-9]*>>?|<|&>>?)/u;
const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=([\s\S]*)$/u;
const COMMAND_WRAPPERS = new Set(["env", "command", "builtin", "time", "nohup", "exec"]);
const GIT_VALUE_FLAGS = new Set([
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
  "--exec-path",
]);

function looksLikePathToken(token: string): boolean {
  if (token.length === 0) return false;
  if (URL_SCHEME_RE.test(token)) return token.startsWith("file://");
  if (token.startsWith("/") || token.startsWith("~/")) return true;
  if (token === "." || token === ".." || token.startsWith("./") || token.startsWith("../")) {
    return true;
  }
  return token.includes("/");
}

function resolveCandidatePath(
  rawToken: string,
  cwd: string | null,
  homeDir: string,
): string | null {
  let token = rawToken.trim();
  if (token.length === 0) return null;
  if (token.startsWith("file://")) {
    token = token.slice("file://".length);
    if (token.length === 0) return null;
  } else if (URL_SCHEME_RE.test(token)) {
    return null;
  }
  if (token === "~") return NodePath.resolve(homeDir);
  if (token.startsWith("~/")) {
    return NodePath.resolve(homeDir, token.slice(2));
  }
  if (NodePath.isAbsolute(token)) {
    return NodePath.resolve(token);
  }
  if (cwd === null) return null;
  return NodePath.resolve(cwd, token);
}

function collectTokenPathCandidates(
  token: { readonly value: string; readonly quoted: boolean },
  cwd: string | null,
  homeDir: string,
  out: Set<string>,
  forcePath = false,
): void {
  const raw = token.quoted ? token.value : token.value.replace(REDIRECT_PREFIX_RE, "");
  if (raw.length === 0) return;

  const eqIdx = raw.indexOf("=");
  if (eqIdx > 0 && !forcePath) {
    const rhs = raw.slice(eqIdx + 1);
    if (looksLikePathToken(rhs)) {
      const resolved = resolveCandidatePath(rhs, cwd, homeDir);
      if (resolved !== null) out.add(resolved);
    }
  }

  if (forcePath || looksLikePathToken(raw)) {
    const resolved = resolveCandidatePath(raw, cwd, homeDir);
    if (resolved !== null) out.add(resolved);
  }
}

// 搜索词和筛选参数可以长得像路径，只保留搜索目标。后台保护仍扫描完整命令。
function searchFileArgs(tokens: ReturnType<typeof tokenizeShellSegment>, start: number) {
  const awk = NodePath.basename(tokens[start - 1]!.value) === "awk";
  let needsPattern = true;
  let i = start;
  for (; i < tokens.length; i++) {
    const value = tokens[i]!.value;
    if (value === "--") return i + (needsPattern ? 2 : 1);
    if (awk && (value === "-F" || value === "-v")) i++;
    else if (value === "--files") needsPattern = false;
    else if (/^(?:-e|-f|--file|--regexp|--expression)$/u.test(value)) {
      i++;
      needsPattern = false;
    } else if (/^(?:-[ef].+|--(?:file|regexp|expression)=)/u.test(value)) needsPattern = false;
    else if (
      /^(?:-[gGtTABCm]|--(?:glob|iglob|type|type-not|context|after-context|before-context|max-count))$/u.test(
        value,
      )
    )
      i++;
    else if (!value.startsWith("-")) {
      if (!needsPattern) break;
      needsPattern = false;
    }
  }
  return i;
}

export function extractCommandPathCandidates(
  input: string,
  initialCwd: string | null,
  homeDir: string = NodeOS.homedir(),
  visibleOnly = false,
): {
  readonly paths: ReadonlyArray<string>;
  readonly patternText: string;
} {
  const unwrapped = unwrapShellScript(input);
  const segments = cleanCommandSegments(unwrapped);
  const visibleCommands: string[] = [];

  let cwd = initialCwd !== null ? NodePath.resolve(initialCwd) : null;
  let prevCwd = cwd;
  const dirStack: Array<string> = [];
  const candidates = new Set<string>();

  for (const segment of segments) {
    const tokens = tokenizeShellSegment(segment);
    if (tokens.length === 0) continue;

    let cmdIndex = 0;
    while (cmdIndex < tokens.length) {
      const tok = tokens[cmdIndex]!;
      if (!tok.quoted && ENV_ASSIGNMENT_RE.test(tok.value)) {
        if (!visibleOnly) collectTokenPathCandidates(tok, cwd, homeDir, candidates);
        cmdIndex++;
        continue;
      }
      if (!tok.quoted && COMMAND_WRAPPERS.has(tok.value)) {
        cmdIndex++;
        continue;
      }
      break;
    }

    if (cmdIndex >= tokens.length) continue;
    const cmd = tokens[cmdIndex]!.value;
    const executable = NodePath.basename(cmd);
    const search = /^(?:rg|[ef]?grep|ag|sed|awk)$/u.test(executable);
    if (visibleOnly) {
      // 只讨论或打印命令不算执行。搜索命令的文件参数仍可指向业务目录。
      if (/^(?:echo|printf|print|logger|true|false|:)$/u.test(executable)) continue;
      if (!search && executable !== "git") visibleCommands.push(shellCodeForPatternMatch(segment));
    }

    if (cmd === "cd" || cmd === "pushd") {
      let argIndex = cmdIndex + 1;
      while (argIndex < tokens.length) {
        const flag = tokens[argIndex]!.value;
        if (flag === "--") {
          argIndex++;
          break;
        }
        if (flag.startsWith("-") && flag !== "-") {
          argIndex++;
          continue;
        }
        break;
      }
      const target = tokens[argIndex]?.value;
      if (target === undefined || target === "~") {
        if (cmd === "cd") {
          prevCwd = cwd;
          cwd = NodePath.resolve(homeDir);
        }
      } else if (target === "-") {
        if (cmd === "cd" && prevCwd !== null) {
          const next = prevCwd;
          prevCwd = cwd;
          cwd = next;
        }
      } else {
        const nextCwd = resolveCandidatePath(target, cwd, homeDir);
        if (nextCwd !== null) {
          candidates.add(nextCwd);
          if (cmd === "pushd" && cwd !== null) dirStack.push(cwd);
          prevCwd = cwd;
          cwd = nextCwd;
        }
      }
      continue;
    }

    if (cmd === "popd") {
      const popped = dirStack.pop();
      if (popped !== undefined) {
        prevCwd = cwd;
        cwd = popped;
      }
      continue;
    }

    if (cmd === "git" || cmd.endsWith("/git")) {
      let segmentCwd = cwd;
      let i = cmdIndex + 1;
      let subcommand: string | undefined;
      while (i < tokens.length) {
        const tok = tokens[i]!;
        if (subcommand === undefined) {
          if (tok.value === "-C") {
            const dirTok = tokens[i + 1];
            if (dirTok !== undefined) {
              const resolved = resolveCandidatePath(dirTok.value, segmentCwd, homeDir);
              if (resolved !== null) {
                candidates.add(resolved);
                segmentCwd = resolved;
              }
              i += 2;
              continue;
            }
          } else if (tok.value.startsWith("-C") && tok.value.length > 2) {
            const resolved = resolveCandidatePath(tok.value.slice(2), segmentCwd, homeDir);
            if (resolved !== null) {
              candidates.add(resolved);
              segmentCwd = resolved;
            }
            i++;
            continue;
          } else if (GIT_VALUE_FLAGS.has(tok.value)) {
            collectTokenPathCandidates(tok, segmentCwd, homeDir, candidates);
            if (tokens[i + 1] !== undefined) {
              collectTokenPathCandidates(tokens[i + 1]!, segmentCwd, homeDir, candidates);
            }
            i += 2;
            continue;
          } else if (!tok.value.startsWith("-")) {
            subcommand = tok.value;
            i = visibleOnly && subcommand === "grep" ? searchFileArgs(tokens, i + 1) : i + 1;
            continue;
          }
        }
        if (
          visibleOnly &&
          ((subcommand === "commit" && /^(?:-m|--message)(?:=|$)/u.test(tok.value)) ||
            (subcommand === "log" && /^(?:-S|-G|--grep|--grep-reflog)(?:=|$)/u.test(tok.value)))
        ) {
          i += tok.value.includes("=") ? 1 : 2;
          continue;
        }
        collectTokenPathCandidates(tok, segmentCwd, homeDir, candidates);
        i++;
      }
      continue;
    }

    const first = visibleOnly ? (search ? searchFileArgs(tokens, cmdIndex + 1) : cmdIndex) : 0;
    for (let i = first; i < tokens.length; i++) {
      if (i === cmdIndex && !looksLikePathToken(tokens[i]!.value)) continue;
      collectTokenPathCandidates(tokens[i]!, cwd, homeDir, candidates);
    }
  }

  return {
    paths: [...candidates],
    patternText: (visibleOnly ? visibleCommands.join(";") : shellCodeForPatternMatch(unwrapped))
      .replace(/\s+/gu, " ")
      .trim(),
  };
}

export interface NormalizedMcpTool {
  readonly server: string;
  readonly tool: string;
}

export function normalizeDynamicToolMcp(item: {
  readonly toolName: string | null;
  readonly toolSource?: { readonly key?: string | undefined } | undefined;
}): NormalizedMcpTool | null {
  const rawName = item.toolName?.trim();
  const sourceKey = item.toolSource?.key?.trim();
  const serverFromSource =
    sourceKey !== undefined && sourceKey.toLowerCase().startsWith("mcp:")
      ? sourceKey.slice(4).trim()
      : undefined;

  if (rawName !== undefined && rawName.length > 0) {
    const cleanedName = rawName.replace(/^mcp__claude_ai_/iu, "mcp__");
    const mcpMatch = /^mcp__(.+?)__(.+)$/iu.exec(cleanedName);
    if (mcpMatch !== null) {
      return { server: mcpMatch[1]!.trim(), tool: mcpMatch[2]!.trim() };
    }

    if (serverFromSource !== undefined && serverFromSource.length > 0) {
      const prefix = `${serverFromSource}.`;
      const tool = cleanedName.toLowerCase().startsWith(prefix.toLowerCase())
        ? cleanedName.slice(prefix.length).trim()
        : cleanedName;
      return tool.length > 0 ? { server: serverFromSource, tool } : null;
    }

    const dottedMatch = /^([A-Za-z0-9_-]+)\.(.+)$/u.exec(cleanedName);
    if (dottedMatch !== null && !cleanedName.includes("/")) {
      return { server: dottedMatch[1]!.trim(), tool: dottedMatch[2]!.trim() };
    }
  }

  return null;
}

const DYNAMIC_TOOL_PATH_KEYS = [
  "file_path",
  "filePath",
  "path",
  "target_file",
  "targetFile",
  "target_directory",
  "targetDirectory",
  "cwd",
  "workdir",
  "directory",
  "dir",
  "file",
  "files",
  "paths",
  "targetDirectories",
] as const;

function collectDynamicToolPaths(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>,
  defaultCwd: string | null,
  homeDir: string,
): ReadonlyArray<string> {
  const rawPaths: Array<string> = [];
  if (typeof item.viewedImagePath === "string" && item.viewedImagePath.trim().length > 0) {
    rawPaths.push(item.viewedImagePath.trim());
  }

  let effectiveCwd = defaultCwd;
  if (typeof item.input === "object" && item.input !== null && !Array.isArray(item.input)) {
    const inputRecord = item.input as Record<string, unknown>;
    const explicitCwd = inputRecord.cwd ?? inputRecord.workdir;
    if (typeof explicitCwd === "string" && explicitCwd.trim().length > 0) {
      const resolvedExplicit = resolveCandidatePath(explicitCwd, defaultCwd, homeDir);
      if (resolvedExplicit !== null) effectiveCwd = resolvedExplicit;
    }

    for (const key of DYNAMIC_TOOL_PATH_KEYS) {
      const value = inputRecord[key];
      if (typeof value === "string" && value.trim().length > 0) {
        rawPaths.push(value.trim());
      } else if (Array.isArray(value)) {
        for (const entry of value) {
          if (typeof entry === "string" && entry.trim().length > 0) {
            rawPaths.push(entry.trim());
          }
        }
      }
    }
  }

  const resolved = new Set<string>();
  for (const raw of rawPaths) {
    const abs = resolveCandidatePath(raw, effectiveCwd, homeDir);
    if (abs !== null) resolved.add(abs);
  }
  return [...resolved];
}

export interface ExtractedTurnItemSignals {
  readonly paths: ReadonlyArray<string>;
  readonly mcpTool: NormalizedMcpTool | null;
  readonly commandPatternText: string | null;
}

export function extractTurnItemSignals(
  item: OrchestrationV2TurnItem,
  defaultCwd: string | null,
  homeDir: string = NodeOS.homedir(),
): ExtractedTurnItemSignals {
  switch (item.type) {
    case "file_change": {
      const rawPaths = new Set<string>([item.fileName]);
      for (const detail of item.changes ?? []) {
        rawPaths.add(detail.path);
        if (detail.oldPath !== undefined) rawPaths.add(detail.oldPath);
      }
      const resolved = new Set<string>();
      for (const raw of rawPaths) {
        const abs = resolveCandidatePath(raw, defaultCwd, homeDir);
        if (abs !== null) resolved.add(abs);
      }
      return { paths: [...resolved], mcpTool: null, commandPatternText: null };
    }
    case "file_search": {
      const resolved = new Set<string>();
      for (const result of item.results ?? []) {
        const abs = resolveCandidatePath(result.fileName, defaultCwd, homeDir);
        if (abs !== null) resolved.add(abs);
      }
      return { paths: [...resolved], mcpTool: null, commandPatternText: null };
    }
    case "dynamic_tool": {
      return {
        paths: collectDynamicToolPaths(item, defaultCwd, homeDir),
        mcpTool: normalizeDynamicToolMcp(item),
        commandPatternText: null,
      };
    }
    case "command_execution": {
      const { paths, patternText } = extractCommandPathCandidates(item.input, defaultCwd, homeDir);
      return {
        paths,
        mcpTool: null,
        commandPatternText: patternText.length > 0 ? patternText : null,
      };
    }
    default:
      return { paths: [], mcpTool: null, commandPatternText: null };
  }
}

export interface RealpathCache {
  resolve(targetPath: string): string | null;
  resolveWithParentFallback(targetPath: string): string | null;
}

function createRealpathCache(): RealpathCache {
  const cache = new Map<string, string | null>();
  const resolveExact = (targetPath: string): string | null => {
    const key = NodePath.resolve(targetPath);
    if (cache.has(key)) return cache.get(key) ?? null;
    let resolved: string | null = null;
    try {
      resolved = NodeFS.realpathSync(key);
    } catch {
      resolved = null;
    }
    if (cache.size >= MAX_CACHE_ENTRIES) cache.clear();
    cache.set(key, resolved);
    return resolved;
  };
  return {
    resolve: resolveExact,
    resolveWithParentFallback(targetPath: string): string | null {
      const exact = resolveExact(targetPath);
      if (exact !== null) return exact;
      const key = NodePath.resolve(targetPath);
      const parent = NodePath.dirname(key);
      if (parent === key) return null;
      const realParent = resolveExact(parent);
      return realParent === null ? null : NodePath.join(realParent, NodePath.basename(key));
    },
  };
}

function matchesDirectoryPrefix(candidate: string, prefix: string): boolean {
  if (candidate === prefix) return true;
  if (prefix === "/") return candidate.startsWith("/");
  return candidate.startsWith(`${prefix}/`);
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function globToRegExp(pattern: string): RegExp {
  let source = "^";
  for (const ch of pattern) {
    if (ch === "*") source += ".*";
    else if (ch === "?") source += ".";
    else source += escapeRegExp(ch);
  }
  source += "$";
  return new RegExp(source, "iu");
}

export function commandPatternToRegExp(pattern: string): RegExp {
  const parts = pattern
    .trim()
    .split(/\s+/u)
    .filter((part) => part.length > 0)
    .map(escapeRegExp);
  return new RegExp(`(?<![A-Za-z0-9_-])${parts.join("\\s+")}(?![A-Za-z0-9_-])`, "iu");
}

function sameRootPath(left: string, right: string, realpathCache: RealpathCache): boolean {
  const a = NodePath.resolve(left);
  const b = NodePath.resolve(right);
  if (a === b) return true;
  const realA = realpathCache.resolve(a);
  const realB = realpathCache.resolve(b);
  return realA !== null && realB !== null && realA === realB;
}

export function matchAutoTagRule(
  rule: AutoTagRule,
  signals: ExtractedTurnItemSignals,
  context: {
    readonly workspaceRoot: string | null;
    readonly worktreePath: string | null;
  },
  realpathCache: RealpathCache = createRealpathCache(),
): boolean {
  if (signals.mcpTool !== null && rule.mcpTools !== undefined) {
    for (const mcpRule of rule.mcpTools) {
      if (
        signals.mcpTool.server.toLowerCase() === mcpRule.server.toLowerCase() &&
        globToRegExp(mcpRule.toolPattern).test(signals.mcpTool.tool)
      ) {
        return true;
      }
    }
  }

  if (signals.commandPatternText !== null && rule.commandPatterns !== undefined) {
    for (const pattern of rule.commandPatterns) {
      if (commandPatternToRegExp(pattern).test(signals.commandPatternText)) {
        return true;
      }
    }
  }

  if (signals.paths.length > 0) {
    const prefixes = new Set<string>(rule.absolutePathPrefixes ?? []);
    const relativePrefixes = rule.relativePathPrefixes ?? [];

    if (relativePrefixes.length > 0) {
      const roots = rule.projectRoots ?? [];
      for (const root of roots) {
        for (const rel of relativePrefixes) {
          prefixes.add(NodePath.resolve(root, rel));
        }
      }

      const threadMatchesConfiguredRoot =
        roots.length === 0 ||
        (context.workspaceRoot !== null &&
          roots.some((root) => sameRootPath(context.workspaceRoot!, root, realpathCache)));

      if (threadMatchesConfiguredRoot) {
        if (context.worktreePath !== null) {
          for (const rel of relativePrefixes) {
            prefixes.add(NodePath.resolve(context.worktreePath, rel));
          }
        }
        if (roots.length === 0 && context.workspaceRoot !== null) {
          for (const rel of relativePrefixes) {
            prefixes.add(NodePath.resolve(context.workspaceRoot, rel));
          }
        }
      }
    }

    const prefixList = [...prefixes];
    for (const candidate of signals.paths) {
      for (const prefix of prefixList) {
        if (matchesDirectoryPrefix(candidate, prefix)) return true;
      }
    }

    // Realpath fallback only when lexical matching missed, to follow symlinks without unnecessary I/O.
    for (const candidate of signals.paths) {
      const realCandidate = realpathCache.resolveWithParentFallback(candidate);
      if (realCandidate === null) continue;
      for (const prefix of prefixList) {
        const realPrefix = realpathCache.resolve(prefix);
        if (realPrefix !== null && matchesDirectoryPrefix(realCandidate, realPrefix)) {
          return true;
        }
      }
    }
  }

  return false;
}

const compiledMetadataPatternCache = new WeakMap<
  AutoTagRule,
  {
    readonly titleRegexes: ReadonlyArray<RegExp>;
    readonly projectNameRegexes: ReadonlyArray<RegExp>;
    readonly visibleTitleRegexes: ReadonlyArray<RegExp>;
  }
>();

function getCompiledMetadataPatterns(rule: AutoTagRule) {
  const cached = compiledMetadataPatternCache.get(rule);
  if (cached !== undefined) return cached;
  const compiled = {
    titleRegexes: (rule.titlePatterns ?? [])
      .map(compileCaseInsensitivePattern)
      .filter((re): re is RegExp => re !== null),
    projectNameRegexes: (rule.projectNamePatterns ?? [])
      .map(compileCaseInsensitivePattern)
      .filter((re): re is RegExp => re !== null),
    visibleTitleRegexes: (rule.visibleTitlePatterns ?? [])
      .map(compileCaseInsensitivePattern)
      .filter((re): re is RegExp => re !== null),
  };
  compiledMetadataPatternCache.set(rule, compiled);
  return compiled;
}

export function matchAutoTagMetadataRule(
  rule: AutoTagRule,
  metadata: {
    readonly title: string;
    readonly projectTitle: string | null;
  },
): boolean {
  const { titleRegexes, projectNameRegexes } = getCompiledMetadataPatterns(rule);
  const title = metadata.title.trim();
  if (title.length > 0 && titleRegexes.some((re) => re.test(title))) {
    return true;
  }
  const projectTitle = metadata.projectTitle?.trim() ?? "";
  if (projectTitle.length > 0 && projectNameRegexes.some((re) => re.test(projectTitle))) {
    return true;
  }
  return false;
}

export function matchVisibleTitleRule(rule: AutoTagRule, title: string): boolean {
  const trimmed = title.trim();
  return (
    trimmed.length > 0 &&
    getCompiledMetadataPatterns(rule).visibleTitleRegexes.some((re) => re.test(trimmed))
  );
}

function isCompanyRule(rule: AutoTagRule): boolean {
  return rule.tag.trim().toLowerCase() === COMPANY_TAG_KEY;
}

function evaluateThreadTagEligibility(
  tags: ReadonlyArray<string> | undefined,
  tag: string,
): "apply" | "skip" {
  const lowerKey = tag.trim().toLowerCase();
  const untagKey = `${AUTO_TAG_UNTAG_PREFIX}${lowerKey}`;
  for (const raw of tags ?? []) {
    const normalized = raw.trim().toLowerCase();
    if (normalized === lowerKey || (lowerKey !== COMPANY_MARKER_TAG && normalized === untagKey)) {
      return "skip";
    }
  }
  return "apply";
}

function automaticTag(tag: string): string {
  return tag.trim().toLowerCase() === COMPANY_TAG_KEY ? COMPANY_MARKER_TAG : tag;
}

function autoTagTargetsForThread(
  thread: Pick<OrchestrationV2AppThread, "id" | "lineage" | "delegatedFrom">,
): ReadonlyArray<ThreadId> {
  const isDelegatedChild = !isListedThreadLineage(thread.lineage) || thread.delegatedFrom != null;
  if (isDelegatedChild && thread.lineage.rootThreadId !== thread.id) {
    return [thread.id, thread.lineage.rootThreadId];
  }
  return [thread.id];
}

function isDelegatedChildThread(
  thread: Pick<OrchestrationV2AppThread, "lineage" | "delegatedFrom">,
): boolean {
  return thread.lineage.relationshipToParent === "subagent" || thread.delegatedFrom != null;
}

/** 公司标签只属于本人写下它的会话。普通 fork 仍照旧继承其他标签。 */
function planInheritedTagCleanup(
  tags: ReadonlyArray<string>,
  delegated: boolean,
): {
  readonly addCompanyMarker: boolean;
  readonly drop: ReadonlyArray<string>;
} {
  const lower = (tag: string) => tag.trim().toLowerCase();
  const keys = new Set(tags.map(lower));
  const autoKeys = new Set(
    [...keys]
      .filter((key) => key.startsWith(AUTO_TAG_MARKER_PREFIX))
      .map((key) => key.slice(AUTO_TAG_MARKER_PREFIX.length)),
  );
  const drop = tags.filter((tag) => {
    const key = lower(tag);
    return (
      key === COMPANY_TAG_KEY ||
      key === COMPANY_AUTO_TAG ||
      key === COMPANY_AUTO_VISIBLE_TAG ||
      key === COMPANY_UNTAG ||
      (delegated &&
        (key.startsWith(AUTO_TAG_MARKER_PREFIX) ||
          key.startsWith(AUTO_TAG_UNTAG_PREFIX) ||
          autoKeys.has(key)))
    );
  });
  return {
    addCompanyMarker:
      (keys.has(COMPANY_TAG_KEY) ||
        keys.has(COMPANY_AUTO_TAG) ||
        keys.has(COMPANY_AUTO_VISIBLE_TAG)) &&
      !keys.has(COMPANY_MARKER_TAG),
    drop,
  };
}

const COMPANY_HASHTAG = /(?:^|\s)#etech(?=\s|$)/iu;
const CODE_FENCE = /^[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)*(`{3,}|~{3,})([^\r\n]*)$/u;
const CODE_FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/u;
const QUOTE_LINE = /^[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)*>/u;
const HTML_NON_PROSE_RE =
  /<!--[\s\S]*?(?:-->|$)|<(pre|code|blockquote)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/giu;
const INLINE_CODE_SPAN_RE = /(?<![`\\])(`+)(?!`)([\s\S]*?)(?<!`)\1(?!`)/gu;
const QUOTED_PROSE_RE =
  /"(?:\\[\s\S]|[^"\\])*"|(?<![\p{L}\p{N}])'(?:\\[\s\S]|[^'\\])*'(?![\p{L}\p{N}])|“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』/gu;
export const INLINE_CODE_OR_QUOTE_RE = new RegExp(
  `${INLINE_CODE_SPAN_RE.source}|${QUOTED_PROSE_RE.source}`,
  "gu",
);

export type DirectUserInputMessage = Pick<
  OrchestrationV2ConversationMessage,
  | "threadId"
  | "role"
  | "createdBy"
  | "creationSource"
  | "scheduledTaskId"
  | "senderThreadId"
  | "linkedSender"
  | "context"
  | "workflowScript"
  | "notification"
  | "delegatedCompletion"
>;

export function isDirectUserInputMessage(
  threadId: ThreadId,
  message: DirectUserInputMessage,
): boolean {
  return (
    threadId === message.threadId &&
    message.role === "user" &&
    message.createdBy === "user" &&
    (message.creationSource === "web" || message.creationSource === "mobile") &&
    message.scheduledTaskId === undefined &&
    message.senderThreadId === undefined &&
    message.linkedSender === undefined &&
    message.context?.guest === undefined &&
    !message.workflowScript &&
    message.notification === undefined &&
    message.delegatedCompletion === undefined
  );
}

export function stripNonProseBlocks(text: string): string {
  const prose: string[] = [];
  let fence: string | undefined;
  let quoted = false;
  for (const line of text.split(/\r\n?|\n/u)) {
    if (fence !== undefined) {
      if (CODE_FENCE_CLOSE.exec(line)?.[1]?.startsWith(fence)) fence = undefined;
      continue;
    }
    if (QUOTE_LINE.test(line)) {
      quoted = true;
      prose.push("");
      continue;
    }
    const opener = CODE_FENCE.exec(line);
    if (line.trim() === "" || opener) quoted = false;
    if (quoted) continue;
    if (opener?.[1] && (opener[1][0] === "~" || !opener[2]?.includes("`"))) {
      fence = opener[1];
      prose.push("");
      continue;
    }
    if (/^(?: {4}| {0,3}\t)/u.test(line)) continue;
    prose.push(line);
  }

  return prose.join("\n").replace(HTML_NON_PROSE_RE, "_");
}

export function hasExplicitCompanyHashtag(text: string): boolean {
  if (!COMPANY_HASHTAG.test(text)) return false;
  return COMPANY_HASHTAG.test(
    stripNonProseBlocks(text).replace(INLINE_CODE_SPAN_RE, "_").replace(QUOTED_PROSE_RE, "_"),
  );
}

/** `#标签` only counts as a whole word: after the start, whitespace or punctuation, and not followed by a letter, digit or `-`. */
function findHashtaggedRuleTags(
  text: string,
  ruleTags: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return ruleTags.filter((tag) =>
    new RegExp(`(?<![^\\s\\p{P}])#${escapeRegExp(tag)}(?![A-Za-z0-9-])`, "iu").test(text),
  );
}

export class AutoTagReactor extends Context.Service<
  AutoTagReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/autoTagReactor.cn/AutoTagReactor") {}

export interface AutoTagReactorDeps {
  readonly engine: Pick<Orchestrator.OrchestratorV2Shape, "streamDomainEvents" | "dispatch">;
  readonly projections: Pick<
    ProjectionStore.ProjectionStoreV2Shape,
    "findThread" | "getRun" | "getUnarchivedThreadGroups"
  >;
  readonly projects: Pick<ProjectService.ProjectService["Service"], "getById">;
  readonly loadDocument: () => AutoTagsDocument;
  readonly homeDir?: string;
}

export const makeAutoTagReactorWithDeps = Effect.fn("AutoTagReactor.make")(function* (
  deps: AutoTagReactorDeps,
) {
  const { engine, projections, projects } = deps;
  const random = yield* SecureRandom.SecureRandom;
  const threadLocks = yield* KeyedLock.makeRunner<ThreadId>();
  const realpathCache = createRealpathCache();
  const homeDir = deps.homeDir ?? NodeOS.homedir();

  // Maps target ThreadId -> lowercased rule tags already present or suppressed (`cn:untag:*`).
  const satisfiedTagsByThread = new Map<ThreadId, Set<string>>();
  // Maps event ThreadId -> rootThreadId (or null when non-delegated) to skip redundant lookups while streaming.
  const rootByEventThread = new Map<ThreadId, ThreadId | null>();
  const handledCompanyMessages = new Set<string>();

  const markSatisfied = (threadId: ThreadId, tag: string) => {
    if (satisfiedTagsByThread.size >= MAX_CACHE_ENTRIES) satisfiedTagsByThread.clear();
    const set = satisfiedTagsByThread.get(threadId) ?? new Set<string>();
    set.add(tag.trim().toLowerCase());
    satisfiedTagsByThread.set(threadId, set);
  };

  const isRuleSatisfiedOnThread = (threadId: ThreadId, tag: string): boolean =>
    satisfiedTagsByThread.get(threadId)?.has(tag.trim().toLowerCase()) ?? false;

  const isRuleSatisfiedEverywhere = (eventThreadId: ThreadId, tag: string): boolean => {
    if (!isRuleSatisfiedOnThread(eventThreadId, tag)) return false;
    if (!rootByEventThread.has(eventThreadId)) return false;
    const rootThreadId = rootByEventThread.get(eventThreadId) ?? null;
    return rootThreadId === null || isRuleSatisfiedOnThread(rootThreadId, tag);
  };

  // 后台保护（cn:company）与可见 ETECH 各自记账，已有保护不得挡住可见标签。
  const needsHiddenProtection = (rule: AutoTagRule, threadId: ThreadId) =>
    !isRuleSatisfiedEverywhere(threadId, automaticTag(rule.tag));
  const needsVisibleCompanyTag = (rule: AutoTagRule, threadId: ThreadId) =>
    isCompanyRule(rule) && !isRuleSatisfiedOnThread(threadId, COMPANY_TAG);

  const setTag = Effect.fnUntraced(function* (
    threadId: ThreadId,
    sourceId: string,
    tag: string,
    tagged: boolean,
  ) {
    const suffix = yield* random.uuidV4();
    yield* engine.dispatch({
      type: "thread.tag.set",
      commandId: CommandId.make(`server:cn-auto-tag:${threadId}:${sourceId}:${tag}:${suffix}`),
      threadId,
      tag,
      tagged,
    });
  });

  const joinCompanyGroup = Effect.fnUntraced(
    function* (threadId: ThreadId) {
      const thread = yield* projections.findThread(threadId);
      if (
        thread === null ||
        thread.deletedAt !== null ||
        thread.archivedAt !== null ||
        thread.group != null ||
        !canShareGroup(thread) ||
        thread.tags?.some((tag) => tag.startsWith("cn:research:"))
      )
        return;

      const groups = yield* projections.getUnarchivedThreadGroups();
      let existing: ThreadGroup | undefined;
      for (const { group } of groups) {
        const path = [...(group.parents ?? []), group];
        const at = path.findIndex((entry) => entry.id === COMPANY_TAG_KEY);
        if (at === -1) continue;
        const entry = path[at]!;
        if (existing && (existing.placedAt ?? 0) > (entry.placedAt ?? 0)) continue;
        if (
          existing &&
          (existing.placedAt ?? 0) === (entry.placedAt ?? 0) &&
          existing.icon &&
          !entry.icon
        )
          continue;
        existing = at === 0 ? entry : { ...entry, parents: path.slice(0, at) };
      }
      yield* engine.dispatch({
        type: "thread.group.set",
        commandId: CommandId.make(`server:cn-auto-company-group:${threadId}`),
        threadId,
        group: existing ?? { id: COMPANY_TAG_KEY, name: COMPANY_TAG },
        expectedGroup: null,
        ...(existing ? { requiredGroupId: existing.id } : {}),
      });
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("cn automatic company group write failed", { threadId, cause }),
        ),
      ),
  );

  const applyRuleToTarget = Effect.fnUntraced(function* (
    targetThreadId: ThreadId,
    tag: string,
    itemId: string,
    manual = false,
  ) {
    if (isRuleSatisfiedOnThread(targetThreadId, tag)) return;
    yield* threadLocks.run(
      targetThreadId,
      Effect.gen(function* () {
        if (isRuleSatisfiedOnThread(targetThreadId, tag)) return;
        const thread = yield* projections.findThread(targetThreadId);
        if (thread === null || thread.deletedAt !== null) return;

        if (evaluateThreadTagEligibility(thread.tags, tag) === "skip") {
          markSatisfied(targetThreadId, tag);
          return;
        }

        const lowerKey = tag.trim().toLowerCase();
        const markerTag =
          lowerKey === COMPANY_TAG_KEY
            ? COMPANY_AUTO_VISIBLE_TAG
            : `${AUTO_TAG_MARKER_PREFIX}${lowerKey}`;
        const existingLowerTags = new Set(
          (thread.tags ?? []).map((existing) => existing.trim().toLowerCase()),
        );

        // 先写来源，避免两次事件之间被当成手动 ETECH 而开启 MCP。
        const addMarker =
          !manual && tag !== COMPANY_MARKER_TAG && !existingLowerTags.has(markerTag);
        if (addMarker && tag === COMPANY_TAG)
          yield* setTag(targetThreadId, itemId, markerTag, true);
        yield* setTag(targetThreadId, itemId, tag, true);
        if (addMarker && tag !== COMPANY_TAG) {
          yield* setTag(targetThreadId, itemId, markerTag, true);
        }
        markSatisfied(targetThreadId, tag);
        if (addMarker && tag === COMPANY_TAG && thread.group == null) {
          yield* joinCompanyGroup(targetThreadId);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("cn auto tag dispatch failed", {
                threadId: targetThreadId,
                tag,
                cause,
              }),
        ),
      ),
    );
  });

  const dropInheritedTags = Effect.fnUntraced(function* (
    threadId: ThreadId,
    eventId: string,
    delegated: boolean,
  ) {
    yield* threadLocks.run(
      threadId,
      Effect.gen(function* () {
        const thread = yield* projections.findThread(threadId);
        if (thread === null || thread.deletedAt !== null) return;
        const { addCompanyMarker, drop } = planInheritedTagCleanup(thread.tags ?? [], delegated);
        if (addCompanyMarker) yield* setTag(threadId, eventId, COMPANY_MARKER_TAG, true);
        for (const tag of drop) {
          yield* setTag(threadId, eventId, tag, false);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("cn inherited tag cleanup failed", { threadId, cause }),
        ),
      ),
    );
  });

  const tagFromExplicitCompanyInput = Effect.fnUntraced(function* (
    threadId: ThreadId,
    message: OrchestrationV2ConversationMessage,
  ) {
    if (!isDirectUserInputMessage(threadId, message) || !hasExplicitCompanyHashtag(message.text)) {
      return;
    }

    const messageKey = `${threadId}\0${message.id}`;
    yield* threadLocks.run(
      threadId,
      Effect.gen(function* () {
        if (handledCompanyMessages.has(messageKey)) return;
        const thread = yield* projections.findThread(threadId);
        if (thread === null || thread.deletedAt !== null) return;
        const tags = thread.tags ?? [];
        const keys = tags.map((tag) => tag.trim().toLowerCase());

        // 先保留公司保护，再清理自动标记和撤销记录，让本人写的 #etech 升为手动标签。
        if (!keys.includes(COMPANY_MARKER_TAG))
          yield* setTag(threadId, message.id, COMPANY_MARKER_TAG, true);
        if (!keys.includes(COMPANY_TAG_KEY)) yield* setTag(threadId, message.id, COMPANY_TAG, true);
        for (const tag of tags) {
          const key = tag.trim().toLowerCase();
          if (key === COMPANY_AUTO_TAG || key === COMPANY_AUTO_VISIBLE_TAG || key === COMPANY_UNTAG)
            yield* setTag(threadId, message.id, tag, false);
        }
        if (handledCompanyMessages.size >= MAX_CACHE_ENTRIES) handledCompanyMessages.clear();
        handledCompanyMessages.add(messageKey);
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("cn explicit company tag dispatch failed", { threadId, cause }),
        ),
      ),
    );
  });

  const tagFromFirstMessage = Effect.fnUntraced(function* (
    threadId: ThreadId,
    item: Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>,
  ) {
    if (item.runId === null || !item.text.includes("#")) return;
    const ruleTags = deps
      .loadDocument()
      .rules.map((rule) => rule.tag)
      .filter((tag) => tag.trim().toLowerCase() !== COMPANY_TAG_KEY);
    const tags = findHashtaggedRuleTags(item.text, ruleTags);
    if (tags.length === 0) return;

    const run = yield* projections.getRun(threadId, item.runId);
    if (run === undefined || run.ordinal !== 1 || run.userMessageId !== item.messageId) return;
    const thread = yield* projections.findThread(threadId);
    if (thread === null || thread.deletedAt !== null) return;

    for (const tag of tags) {
      for (const targetThreadId of autoTagTargetsForThread(thread)) {
        yield* applyRuleToTarget(targetThreadId, tag, item.id, true);
      }
    }
  });

  const handle: AutoTagReactor["Service"]["handle"] = Effect.fn("AutoTagReactor.handle")(
    function* (event) {
      if (event.type === "thread.tags-updated") {
        satisfiedTagsByThread.delete(event.threadId);
        return;
      }

      if (event.type === "message.updated") {
        yield* tagFromExplicitCompanyInput(event.threadId, event.payload);
        return;
      }

      if (event.type === "thread.created") {
        const delegated = isDelegatedChildThread(event.payload);
        if (delegated || event.payload.lineage.relationshipToParent === "fork") {
          yield* dropInheritedTags(event.threadId, event.id, delegated);
        }
      }

      if (event.type === "thread.created" || event.type === "thread.metadata-updated") {
        const doc = deps.loadDocument();
        if (doc.rules.length === 0) return;

        const activeRules = doc.rules.filter(
          (rule) =>
            (((rule.titlePatterns?.length ?? 0) > 0 ||
              (rule.projectNamePatterns?.length ?? 0) > 0) &&
              needsHiddenProtection(rule, event.threadId)) ||
            ((rule.visibleTitlePatterns?.length ?? 0) > 0 &&
              needsVisibleCompanyTag(rule, event.threadId)),
        );
        if (activeRules.length === 0) return;

        const thread = yield* projections.findThread(event.threadId);
        if (thread === null || thread.deletedAt !== null) return;

        const targets = autoTagTargetsForThread(thread);
        if (rootByEventThread.size >= MAX_CACHE_ENTRIES) rootByEventThread.clear();
        rootByEventThread.set(event.threadId, targets.length > 1 ? targets[1]! : null);

        const project = yield* projects
          .getById(thread.projectId)
          .pipe(Effect.orElseSucceed(() => Option.none()));
        const projectTitle = Option.getOrUndefined(project)?.title ?? null;

        // ThreadForkService 默认沿用父标题加 " fork"。其他元数据更新也会携带这个标题。
        const inheritedTitle =
          thread.lineage.relationshipToParent === "fork" && event.payload.title?.endsWith(" fork");
        for (const rule of activeRules) {
          const visibleHit =
            !inheritedTitle &&
            needsVisibleCompanyTag(rule, event.threadId) &&
            matchVisibleTitleRule(rule, event.payload.title);
          if (
            visibleHit ||
            matchAutoTagMetadataRule(rule, { title: event.payload.title, projectTitle })
          ) {
            for (const targetThreadId of targets) {
              yield* applyRuleToTarget(targetThreadId, automaticTag(rule.tag), event.id);
            }
          }
          // 标题只给本会话打可见标签，不经父子关系传给根会话。
          if (visibleHit) yield* applyRuleToTarget(event.threadId, COMPANY_TAG, event.id);
        }
        return;
      }

      if (event.type !== "turn-item.updated") return;

      const item = event.payload;
      if (item.type === "user_message") {
        yield* tagFromFirstMessage(event.threadId, item);
        return;
      }
      if (
        item.type !== "file_change" &&
        item.type !== "file_search" &&
        item.type !== "dynamic_tool" &&
        item.type !== "command_execution"
      ) {
        return;
      }

      const doc = deps.loadDocument();
      if (doc.rules.length === 0) return;

      const activeRules = doc.rules.filter(
        (rule) =>
          needsHiddenProtection(rule, event.threadId) ||
          needsVisibleCompanyTag(rule, event.threadId),
      );
      if (activeRules.length === 0) return;

      const thread = yield* projections.findThread(event.threadId);
      if (thread === null || thread.deletedAt !== null) return;

      const targets = autoTagTargetsForThread(thread);
      if (rootByEventThread.size >= MAX_CACHE_ENTRIES) rootByEventThread.clear();
      rootByEventThread.set(event.threadId, targets.length > 1 ? targets[1]! : null);

      const project = yield* projects
        .getById(thread.projectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      const workspaceRoot = Option.getOrUndefined(project)?.workspaceRoot ?? null;
      const defaultCwd = thread.worktreePath ?? workspaceRoot;

      const signals = extractTurnItemSignals(item, defaultCwd, homeDir);
      if (
        signals.paths.length === 0 &&
        signals.mcpTool === null &&
        signals.commandPatternText === null
      ) {
        return;
      }

      for (const rule of activeRules) {
        if (
          !matchAutoTagRule(
            rule,
            signals,
            { workspaceRoot, worktreePath: thread.worktreePath },
            realpathCache,
          )
        ) {
          continue;
        }
        for (const targetThreadId of targets) {
          yield* applyRuleToTarget(targetThreadId, automaticTag(rule.tag), item.id);
        }
        // 真实访问公司路径、命令或工具才显示 ETECH，且只落在发生访问的会话。
        if (!needsVisibleCompanyTag(rule, event.threadId)) continue;
        const command =
          item.type === "command_execution"
            ? extractCommandPathCandidates(item.input, defaultCwd, homeDir, true)
            : null;
        if (
          matchAutoTagRule(
            { ...rule, relativePathPrefixes: rule.visibleRelativePathPrefixes ?? [] },
            command
              ? {
                  paths: command.paths,
                  commandPatternText: command.patternText || null,
                  mcpTool: null,
                }
              : signals,
            { workspaceRoot, worktreePath: thread.worktreePath },
            realpathCache,
          )
        )
          yield* applyRuleToTarget(event.threadId, COMPANY_TAG, item.id);
      }
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("cn auto tag reactor failed", {
                threadId: event.threadId,
                cause,
              }),
        ),
      ),
  );

  const start: AutoTagReactor["Service"]["start"] = Effect.fn("AutoTagReactor.start")(function* () {
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, handle).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("cn auto tag event stream failed", { cause }),
        ),
      ),
    );
  });

  return { start, handle } satisfies AutoTagReactor["Service"];
});

const layer = Layer.effect(
  AutoTagReactor,
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const loadDocument = makeAutoTagsLoader(path.join(stateDir, AUTO_TAGS_FILE));
    return yield* makeAutoTagReactorWithDeps({
      loadDocument,
      engine: yield* Orchestrator.OrchestratorV2,
      projections: yield* ProjectionStore.ProjectionStoreV2,
      projects: yield* ProjectService.ProjectService,
    });
  }),
);

export const autoTagReactorLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const reactor = yield* AutoTagReactor;
    yield* reactor.start();
  }),
).pipe(Layer.provide(layer));
