// oxlint-disable effecttsgo/node-builtin-import -- mtime-cached cn-auto-tags reads and path prefix checks use Node path.
import * as NodePath from "node:path";

import type {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type { ThreadToolOverrides } from "@t3tools/contracts/agentTools";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ServerConfig from "../config.ts";
import {
  AUTO_TAGS_FILE,
  COMPANY_AUTO_TAG,
  COMPANY_AUTO_VISIBLE_TAG,
  COMPANY_TAG_KEY,
  INLINE_CODE_OR_QUOTE_RE,
  commandPatternToRegExp,
  escapeRegExp,
  extractCommandPathCandidates,
  hasExplicitCompanyHashtag,
  isDirectUserInputMessage,
  makeAutoTagsLoader,
  matchAutoTagRule,
  stripNonProseBlocks,
  type AutoTagRule,
  type AutoTagsDocument,
  type DirectUserInputMessage,
} from "../orchestration-v2/autoTagReactor.cn.ts";
import * as ProjectService from "../project/ProjectService.ts";
import type { OrchestratorV2Error } from "../orchestration-v2/Orchestrator.ts";
import type { ProjectionStoreV2Error } from "../orchestration-v2/ProjectionStore.ts";

export const ETECH_MCP_SERVER_NAME = "etech-mcp";

const EMPTY_AUTO_TAGS_DOCUMENT: AutoTagsDocument = { version: 1, rules: [] };
const autoTagLoaders = new Map<string, () => AutoTagsDocument>();

const SENTENCE_SPLIT_RE = /[。！？；\n.!?;]+/u;
const SUBCLAUSE_SPLIT_RE = /[，,]+/u;
const CODE_SPAN_PLACEHOLDER_PREFIX = "\uE000";
const CODE_SPAN_PLACEHOLDER_RE = /\uE000(\d+)\uE000/gu;

const GENERIC_ID_EXCLUSIONS = new Set([
  "app",
  "client",
  "code",
  "docs",
  "host",
  "plugin",
  "server",
  "skills",
  "test",
  "web",
  "wiki",
  "work",
]);

const NON_COMPANY_COMPOUND_RE = /\bjira-session\b/giu;
const ETECH_MCP_GLOBAL_RE = /(?<![a-z0-9_-])etech[-_\s]+mcp(?![a-z0-9_-])/giu;
const ETECH_MCP_RE = /(?<![a-z0-9_-])etech[-_\s]+mcp(?![a-z0-9_-])/iu;
const EXPLICIT_COMPANY_TARGET_RE =
  /(?:公司代码|公司仓库|公司仓|公司项目|公司业务|公司系统|公司库|公司线|公司内网|公司生产|公司环境)|(?<![a-z0-9_-])etech(?![a-z0-9_-])/iu;

const EXPLICIT_DISABLE_ETECH_MCP_RE =
  /(?:不要|不用|不想用|不想开|不想启|不想挂|别|无需|不需要|勿|禁止|不能|不许|停止|取消|关闭|禁用|卸载|别用|不要用|不挂载|别挂载|不开启|别开启|不启用|别启用)\s*(?:去|再|把|给|为|来)?\s*(?:挂载|开启|启用|使用|调用|用|连接)?\s*etech[-_\s]+mcp/iu;

const CLAUSE_NEGATION_RE =
  /(?:不要|不用|不想用|不想开|不想启|不想挂|别|无需|不需要|勿|禁止|不能|不许|不让|跳过|排除|忽略|不涉及|无关|没关系|不要用|别用|不查|别查|不看|别看|不碰|别碰)\s*(?:去|再|来|把|用|开|启|挂载|调用|查|查询|搜|搜索|找|看|读|分析|排查|碰|涉及|改)?[\s\S]{0,16}(?:etech[-_\s]+mcp|etech|公司代码|公司仓|公司业务|公司项目|业务代码|work\/)/iu;

const CLAUSE_TRAILING_NEGATION_RE =
  /(?:etech[-_\s]+mcp|etech|公司代码|公司仓|公司业务|公司项目|业务代码|work\/)[\s\S]{0,4}(?:不要|不用|无需|不需要|别|勿|不|禁止)\s*(?:去|再|来)?\s*(?:查|查询|搜|搜索|找|看|读|分析|排查|碰|涉及|改|挂载|调用|使用)/iu;

const CLAUSE_MENTION_OR_EXAMPLE_RE =
  /(?:^|[\s，,])(?:比如|例如|譬如|示例|例子|举例|比方说|假设|假如|如果只是|只是提|顺便提|顺便说|顺口提|顺口说|提到|提及|聊到|说到|谈到|引用|原文|原话|转述)|(?:测试|验证|检查|看看).*?(?:会不会|是否会|能否)?\s*(?:触发|误触发|误挂载)/iu;

const CLAUSE_META_CONFIG_RE =
  /(?:resolveAgentTools|threadOverrides|cn-auto-tags|cn:company|cn:auto|McpGateway|tools\.list|mcpServers|settings\.json|t3code-cn|默认不挂载|按需挂载|临时挂载|显式开关|摘标|测试会话|怎么判断|如何判断|怎么配置|如何配置|怎么挂载|如何挂载|怎么开启|如何开启|怎么启用|如何启用)/iu;

const QUERY_INTENT_RE =
  /(?:查|查询|查一?[下查]|搜|搜索|检索|找|找一下|翻|看|看一下|看下|读|读一下|追踪|跟踪|排查|定位|梳理|核对|确认|分析|调研|对照|比对|解释一下|在哪|哪里|怎么|如何|什么作用|哪些地方)|(?<![a-z0-9])(?:search|query|lookup|look\s+up|find|check|inspect|read|trace|debug|investigate|analyze|analyse|verify|compare|callers?|callees?|code[_-]?graph|hybrid[_-]?rrf)(?![a-z0-9])/iu;

const BUSINESS_ACTION_INTENT_RE =
  /(?:处理|解决|修复|改一下|修改|重构|补充|实现|开发|部署|发版|联调|提测|写一下|写个|接手|续做|执行|跑一下)|(?<![a-z0-9])(?:fix|resolve|handle|implement|modify|update|refactor|patch|deploy)(?![a-z0-9])/iu;

const TOOL_USE_INTENT_RE =
  /(?:用|使用|调|调用|通过|走|挂载并|开启并|启用并|use|call)\s*(?:`[^`]*`|\s)*etech[-_\s]+mcp/iu;

const TOPIC_INTRODUCER_RE = /^(?:关于|针对|对于)\s*[\s\S]+$/u;
const BARE_REQUEST_PREFIX_RE =
  /^(?:我?想|请|帮我|帮忙|麻烦)?\s*(?:查|查询|查一下|搜|搜索|检索|找|找一下|看|看一下|看下|排查|定位|分析|梳理|核对|处理|修复)[：:]*$/u;

const PATH_TOKEN_SPLIT_RE = /[\s"'`()[\]{}<>,，。！？；：;]+/u;
const ACTIVE_RUN_STATUSES = new Set<OrchestrationV2Run["status"]>([
  "preparing",
  "starting",
  "running",
  "waiting",
]);

export type EtechMcpTurnMessage = DirectUserInputMessage & {
  readonly id?: string | undefined;
  readonly text: string;
};

export interface EtechMcpTurnInput {
  readonly runId?: RunId | undefined;
  readonly message?: {
    readonly createdBy: OrchestrationV2ConversationMessage["createdBy"];
    readonly creationSource: OrchestrationV2ConversationMessage["creationSource"];
    readonly text: string;
  };
  readonly inlineContextLength?: number | undefined;
  readonly resume?: boolean | undefined;
}

export interface EtechMcpThreadContext {
  readonly threadId?: ThreadId | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly turnMessage?: EtechMcpTurnMessage | null | undefined;
  readonly workspaceRoot?: string | null | undefined;
  readonly worktreePath?: string | null | undefined;
  readonly autoTagsDoc?: AutoTagsDocument | undefined;
  readonly includeGatedServers?: boolean | undefined;
}

export type TurnEtechMcpDemand = "none" | "hashtag" | "query";

interface CompiledEtechMatchers {
  readonly rules: ReadonlyArray<AutoTagRule>;
  readonly keywordRegexes: ReadonlyArray<RegExp>;
  readonly commandRegexes: ReadonlyArray<RegExp>;
  readonly relativePathPrefixes: ReadonlyArray<string>;
}

const compiledEtechMatchersCache = new WeakMap<AutoTagsDocument, CompiledEtechMatchers>();

function extractTitleIdAlternationRegex(pattern: string): RegExp | null {
  if (!pattern.startsWith("^")) return null;
  const match = /\(\?:([^()]+)\)\(\?!\[A-Za-z0-9-\]\)$/u.exec(pattern);
  if (match === null) return null;
  const ids = match[1]!
    .split("|")
    .map((part) => part.replaceAll("\\", "").trim())
    .filter((id) => id.length >= 2 && !GENERIC_ID_EXCLUSIONS.has(id.toLowerCase()));
  if (ids.length === 0) return null;
  return new RegExp(`(?<![a-z0-9_-])(?:${ids.map(escapeRegExp).join("|")})(?![a-z0-9_-])`, "iu");
}

function compileEtechMatchers(doc: AutoTagsDocument): CompiledEtechMatchers {
  const cached = compiledEtechMatchersCache.get(doc);
  if (cached !== undefined) return cached;

  const rules = doc.rules.filter((rule) => rule.tag.trim().toLowerCase() === COMPANY_TAG_KEY);
  const keywordRegexes: RegExp[] = [];
  const commandRegexes: RegExp[] = [];
  const relativePathPrefixes = new Set<string>();
  const tmpIds = new Set<string>();

  for (const rule of rules) {
    for (const pattern of rule.titlePatterns ?? []) {
      if (pattern.startsWith("^")) {
        const extracted = extractTitleIdAlternationRegex(pattern);
        if (extracted !== null) keywordRegexes.push(extracted);
        continue;
      }
      try {
        keywordRegexes.push(new RegExp(pattern, "iu"));
      } catch {
        // Ignore invalid patterns just like autoTagReactor.cn.ts.
      }
    }
    for (const pattern of rule.commandPatterns ?? []) {
      commandRegexes.push(commandPatternToRegExp(pattern));
    }
    for (const prefix of rule.relativePathPrefixes ?? []) {
      const normalized = prefix.trim().replaceAll("\\", "/").replace(/\/+$/u, "");
      if (normalized.length === 0) continue;
      relativePathPrefixes.add(normalized);
      if (normalized.startsWith(".local/tmp/")) {
        const id = normalized.slice(".local/tmp/".length).trim();
        if (id.length >= 2 && !GENERIC_ID_EXCLUSIONS.has(id.toLowerCase())) {
          tmpIds.add(id);
        }
      }
    }
  }

  if (tmpIds.size > 0) {
    keywordRegexes.push(
      new RegExp(
        `(?<![a-z0-9_-])(?:${[...tmpIds].map(escapeRegExp).join("|")})(?![a-z0-9_-])`,
        "iu",
      ),
    );
  }

  const compiled = {
    rules,
    keywordRegexes,
    commandRegexes,
    relativePathPrefixes: [...relativePathPrefixes],
  };
  compiledEtechMatchersCache.set(doc, compiled);
  return compiled;
}

interface ExtractedClause {
  readonly prose: string;
  readonly inlineCodeSpans: ReadonlyArray<string>;
}

function resolvePartSpans(part: string, allSpans: ReadonlyArray<string>): ReadonlyArray<string> {
  const found: string[] = [];
  for (const match of part.matchAll(CODE_SPAN_PLACEHOLDER_RE)) {
    const idx = Number(match[1]);
    const span = allSpans[idx];
    if (span !== undefined) found.push(span);
  }
  return found;
}

function matchesRelativePrefixToken(
  token: string,
  relativePathPrefixes: ReadonlyArray<string>,
): boolean {
  if (!token.includes("/")) return false;
  let normalized = token.trim().replaceAll("\\", "/");
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  normalized = normalized.replace(/\/+$/u, "");
  if (normalized.length === 0) return false;
  return relativePathPrefixes.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

function matchesRulePathsOrCommands(
  text: string,
  matchers: CompiledEtechMatchers,
  context: {
    readonly workspaceRoot: string | null;
    readonly worktreePath: string | null;
  },
): boolean {
  if (matchers.rules.length === 0) return false;
  for (const re of matchers.commandRegexes) {
    if (re.test(text)) return true;
  }
  for (const token of text.split(PATH_TOKEN_SPLIT_RE)) {
    if (matchesRelativePrefixToken(token, matchers.relativePathPrefixes)) {
      return true;
    }
  }
  const { paths } = extractCommandPathCandidates(
    text,
    context.worktreePath ?? context.workspaceRoot,
  );
  if (paths.length === 0) return false;
  return matchers.rules.some((rule) =>
    matchAutoTagRule(rule, { paths, mcpTool: null, commandPatternText: null }, context),
  );
}

function hasCompanyTargetText(
  prose: string,
  inlineCodeSpans: ReadonlyArray<string>,
  matchers: CompiledEtechMatchers,
  context: {
    readonly workspaceRoot: string | null;
    readonly worktreePath: string | null;
  } = { workspaceRoot: null, worktreePath: null },
): boolean {
  const candidates = [prose, ...inlineCodeSpans];
  for (const rawCandidate of candidates) {
    const candidate = rawCandidate.replace(NON_COMPANY_COMPOUND_RE, "_");
    if (ETECH_MCP_RE.test(candidate) || EXPLICIT_COMPANY_TARGET_RE.test(candidate)) {
      return true;
    }
    if (matchers.keywordRegexes.some((re) => re.test(candidate))) {
      return true;
    }
    if (matchesRulePathsOrCommands(candidate, matchers, context)) {
      return true;
    }
  }
  return false;
}

/**
 * 仅本人手动的可见 ETECH 触发常驻挂载；规则自动打的（含 cn:auto-visible:etech）、历史自动标签组合（含 cn:auto:etech）和纯后台保护 cn:company 都不算。
 */
export function hasVisibleUserEtechTag(tags: ReadonlyArray<string> | undefined): boolean {
  if (tags === undefined || tags.length === 0) return false;
  const keys = new Set(tags.map((tag) => tag.trim().toLowerCase()));
  return (
    keys.has(COMPANY_TAG_KEY) && !keys.has(COMPANY_AUTO_TAG) && !keys.has(COMPANY_AUTO_VISIBLE_TAG)
  );
}

/**
 * 识别当前直发用户消息是否需要开启 etech-mcp：
 * - 独立 `#etech`（与 autoTagReactor 同口径，消除首条消息落库竞态）
 * - 明确的当轮公司代码查询 / 业务请求（普通提及、引用、代码块、否定、元配置讨论及模型/代理消息不触发）
 */
export function detectTurnEtechMcpDemand(input: {
  readonly threadId: ThreadId;
  readonly message: EtechMcpTurnMessage;
  readonly autoTagsDoc: AutoTagsDocument;
  readonly workspaceRoot?: string | null | undefined;
  readonly worktreePath?: string | null | undefined;
}): TurnEtechMcpDemand {
  if (!isDirectUserInputMessage(input.threadId, input.message)) {
    return "none";
  }
  if (hasExplicitCompanyHashtag(input.message.text)) {
    return "hashtag";
  }
  const matchers = compileEtechMatchers(input.autoTagsDoc);
  const pathContext = {
    workspaceRoot: input.workspaceRoot ?? null,
    worktreePath: input.worktreePath ?? null,
  };
  const clauses = extractClausesWithMatchers(input.message.text, matchers, pathContext);
  const fullProse = clauses.map((clause) => clause.prose).join(" ");
  if (EXPLICIT_DISABLE_ETECH_MCP_RE.test(fullProse)) {
    return "none";
  }

  for (const clause of clauses) {
    if (
      CLAUSE_NEGATION_RE.test(clause.prose) ||
      CLAUSE_TRAILING_NEGATION_RE.test(clause.prose) ||
      CLAUSE_MENTION_OR_EXAMPLE_RE.test(clause.prose)
    ) {
      continue;
    }
    const isMetaOnly = CLAUSE_META_CONFIG_RE.test(clause.prose);
    const hasIntent =
      QUERY_INTENT_RE.test(clause.prose) ||
      BUSINESS_ACTION_INTENT_RE.test(clause.prose) ||
      TOOL_USE_INTENT_RE.test(clause.prose);
    if (!hasIntent) continue;

    if (
      isMetaOnly &&
      !TOOL_USE_INTENT_RE.test(clause.prose) &&
      !matchers.keywordRegexes.some((re) =>
        [clause.prose, ...clause.inlineCodeSpans].some((part) =>
          re.test(part.replace(NON_COMPANY_COMPOUND_RE, "_").replace(ETECH_MCP_GLOBAL_RE, "_")),
        ),
      ) &&
      !clause.inlineCodeSpans.some((span) =>
        matchesRulePathsOrCommands(span, matchers, pathContext),
      )
    ) {
      continue;
    }

    if (hasCompanyTargetText(clause.prose, clause.inlineCodeSpans, matchers, pathContext)) {
      return "query";
    }
  }
  return "none";
}

function extractClausesWithMatchers(
  text: string,
  matchers: CompiledEtechMatchers,
  pathContext: {
    readonly workspaceRoot: string | null;
    readonly worktreePath: string | null;
  },
): ReadonlyArray<ExtractedClause> {
  const cleaned = stripNonProseBlocks(text);
  const spans: string[] = [];
  const masked = cleaned.replace(INLINE_CODE_OR_QUOTE_RE, (_match, ticks, codeBody) => {
    if (ticks !== undefined && typeof codeBody === "string") {
      const trimmed = codeBody.trim();
      if (trimmed.length > 0) {
        const idx = spans.length;
        spans.push(trimmed);
        return `${CODE_SPAN_PLACEHOLDER_PREFIX}${idx}${CODE_SPAN_PLACEHOLDER_PREFIX}`;
      }
    }
    return "_";
  });

  const clauses: ExtractedClause[] = [];
  for (const sentence of masked.split(SENTENCE_SPLIT_RE)) {
    const rawParts = sentence
      .split(SUBCLAUSE_SPLIT_RE)
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (rawParts.length === 0) continue;

    const mergedParts: string[] = [];
    for (let i = 0; i < rawParts.length; i++) {
      const part = rawParts[i]!;
      const plainPart = part.replace(CODE_SPAN_PLACEHOLDER_RE, "_").trim();
      const next = rawParts[i + 1];
      if (
        next !== undefined &&
        (BARE_REQUEST_PREFIX_RE.test(plainPart) ||
          (TOPIC_INTRODUCER_RE.test(plainPart) &&
            hasCompanyTargetText(plainPart, resolvePartSpans(part, spans), matchers, pathContext)))
      ) {
        mergedParts.push(`${part}，${next}`);
        i += 1;
        continue;
      }
      mergedParts.push(part);
    }

    for (const part of mergedParts) {
      const inlineCodeSpans = resolvePartSpans(part, spans);
      const prose = part.replace(CODE_SPAN_PLACEHOLDER_RE, "_").trim();
      if (prose.length > 0) {
        clauses.push({ prose, inlineCodeSpans });
      }
    }
  }
  return clauses;
}

export function shouldEnableEtechMcp(input: {
  readonly registeredEnabled: boolean;
  readonly threadOverride: boolean | undefined;
  readonly context?: EtechMcpThreadContext | undefined;
}): boolean {
  if (input.threadOverride !== undefined) {
    return input.threadOverride;
  }
  if (input.context?.includeGatedServers === true) {
    return input.registeredEnabled;
  }
  if (!input.registeredEnabled) {
    return false;
  }
  if (hasVisibleUserEtechTag(input.context?.tags)) {
    return true;
  }
  if (input.context?.threadId !== undefined && input.context.turnMessage != null) {
    return (
      detectTurnEtechMcpDemand({
        threadId: input.context.threadId,
        message: input.context.turnMessage,
        autoTagsDoc: input.context.autoTagsDoc ?? EMPTY_AUTO_TAGS_DOCUMENT,
        workspaceRoot: input.context.workspaceRoot,
        worktreePath: input.context.worktreePath,
      }) !== "none"
    );
  }
  return false;
}

export function applyEtechMcpPolicyToEffectiveTools<
  Tools extends Pick<ServerSettings, "disabledSkills" | "mcpServers">,
>(
  effective: Tools,
  threadOverrides: ThreadToolOverrides | undefined,
  context?: EtechMcpThreadContext,
): Tools {
  if (!Object.hasOwn(effective.mcpServers, ETECH_MCP_SERVER_NAME)) {
    return effective;
  }
  const current = effective.mcpServers[ETECH_MCP_SERVER_NAME]!;
  const threadOverride =
    threadOverrides?.mcpServers !== undefined &&
    Object.hasOwn(threadOverrides.mcpServers, ETECH_MCP_SERVER_NAME)
      ? threadOverrides.mcpServers[ETECH_MCP_SERVER_NAME]
      : undefined;
  const enabled = shouldEnableEtechMcp({
    registeredEnabled: current.enabled,
    threadOverride,
    context,
  });
  if (enabled === current.enabled) {
    return effective;
  }
  return {
    ...effective,
    mcpServers: {
      ...effective.mcpServers,
      [ETECH_MCP_SERVER_NAME]: { ...current, enabled },
    },
  };
}

const loadAutoTagsForServer = Effect.fn("cn.etechMcpPolicy.loadAutoTags")(function* (
  explicitStateDir?: string,
) {
  let stateDir = explicitStateDir;
  if (stateDir === undefined) {
    const configOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    if (Option.isSome(configOpt)) {
      stateDir = configOpt.value.stateDir;
    } else {
      const fromEnv = yield* Config.option(Config.String("T3_STATE_DIR")).pipe(
        Effect.orElseSucceed(() => Option.none<string>()),
      );
      if (Option.isSome(fromEnv) && fromEnv.value.trim().length > 0) {
        stateDir = NodePath.resolve(fromEnv.value.trim());
      }
    }
  }
  if (stateDir === undefined) {
    return EMPTY_AUTO_TAGS_DOCUMENT;
  }
  const filePath = NodePath.join(stateDir, AUTO_TAGS_FILE);
  let load = autoTagLoaders.get(filePath);
  if (load === undefined) {
    load = makeAutoTagsLoader(filePath);
    autoTagLoaders.set(filePath, load);
  }
  return load();
});

export interface ThreadRecordsReader {
  readonly getThreadRecords: (
    threadId: ThreadId,
    fields: ReadonlyArray<"runs" | "messages">,
  ) => Effect.Effect<
    {
      readonly runs: ReadonlyArray<OrchestrationV2Run>;
      readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
    },
    ProjectionStoreV2Error | OrchestratorV2Error
  >;
}

function resolveActiveTurnMessage(
  runs: ReadonlyArray<OrchestrationV2Run>,
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
  threadId: ThreadId,
  turnInput?: EtechMcpTurnInput,
): EtechMcpTurnMessage | null {
  const targetRun =
    turnInput?.runId !== undefined
      ? runs.find((run) => run.id === turnInput.runId)
      : runs.findLast((run) => ACTIVE_RUN_STATUSES.has(run.status));

  let cursor = targetRun;
  for (let hop = 0; hop < 5 && cursor !== undefined; hop++) {
    const msg = messages.find((candidate) => candidate.id === cursor!.userMessageId);
    if (msg !== undefined) {
      if (
        msg.creationSource === "server" &&
        (cursor.restartContinuationOfRunId !== undefined ||
          cursor.usageLimitContinuationOfRunId !== undefined)
      ) {
        const prevRunId = cursor.restartContinuationOfRunId ?? cursor.usageLimitContinuationOfRunId;
        cursor = runs.find((run) => run.id === prevRunId);
        continue;
      }
      return msg;
    }
    break;
  }

  if (turnInput?.message !== undefined) {
    const rawText =
      turnInput.inlineContextLength !== undefined && turnInput.inlineContextLength > 0
        ? turnInput.message.text.slice(turnInput.inlineContextLength)
        : turnInput.message.text;
    return {
      threadId,
      role: "user",
      createdBy: turnInput.message.createdBy,
      creationSource: turnInput.message.creationSource,
      text: rawText,
      scheduledTaskId: undefined,
      senderThreadId: undefined,
      linkedSender: undefined,
      context: undefined,
      workflowScript: undefined,
      notification: undefined,
      delegatedCompletion: undefined,
    };
  }
  return null;
}

export const readEtechMcpThreadContext = Effect.fn("cn.etechMcpPolicy.readThreadContext")(
  function* (input: {
    readonly thread: Pick<
      OrchestrationV2AppThread,
      "id" | "projectId" | "tags" | "toolOverrides" | "worktreePath"
    >;
    readonly registeredMcpServers: Readonly<Record<string, { readonly enabled: boolean }>>;
    readonly reader: ThreadRecordsReader;
    readonly projectService?: Pick<ProjectService.ProjectService["Service"], "getById"> | undefined;
    readonly turnInput?: EtechMcpTurnInput | undefined;
    readonly stateDir?: string | undefined;
  }): Effect.fn.Return<EtechMcpThreadContext> {
    const registered = Object.hasOwn(input.registeredMcpServers, ETECH_MCP_SERVER_NAME)
      ? input.registeredMcpServers[ETECH_MCP_SERVER_NAME]
      : undefined;
    if (
      registered === undefined ||
      !registered.enabled ||
      (input.thread.toolOverrides?.mcpServers !== undefined &&
        Object.hasOwn(input.thread.toolOverrides.mcpServers, ETECH_MCP_SERVER_NAME)) ||
      hasVisibleUserEtechTag(input.thread.tags)
    ) {
      return {
        threadId: input.thread.id,
        tags: input.thread.tags,
      };
    }

    const records = yield* input.reader
      .getThreadRecords(input.thread.id, ["runs", "messages"])
      .pipe(Effect.orElseSucceed(() => null));
    const turnMessage = resolveActiveTurnMessage(
      records?.runs ?? [],
      records?.messages ?? [],
      input.thread.id,
      input.turnInput,
    );
    if (turnMessage === null) {
      return {
        threadId: input.thread.id,
        tags: input.thread.tags,
      };
    }

    const autoTagsDoc = yield* loadAutoTagsForServer(input.stateDir);
    const workspaceRoot =
      input.projectService === undefined
        ? null
        : (Option.getOrUndefined(
            yield* input.projectService
              .getById(input.thread.projectId)
              .pipe(Effect.orElseSucceed(() => Option.none())),
          )?.workspaceRoot ?? null);

    return {
      threadId: input.thread.id,
      tags: input.thread.tags,
      turnMessage,
      workspaceRoot,
      worktreePath: input.thread.worktreePath,
      autoTagsDoc,
    };
  },
);

export const readEtechMcpGatewayContext = Effect.fn("cn.etechMcpPolicy.readGatewayContext")(
  function* (
    settings: ServerSettings,
    thread: Pick<
      OrchestrationV2AppThread,
      "id" | "projectId" | "tags" | "toolOverrides" | "worktreePath"
    > | null,
    serverName: string,
    reader: ThreadRecordsReader,
  ): Effect.fn.Return<EtechMcpThreadContext | undefined> {
    if (thread === null || serverName !== ETECH_MCP_SERVER_NAME) return undefined;
    const projectSettings = resolveProjectSettings(settings, thread.projectId).settings;
    const projectService = Option.getOrUndefined(
      yield* Effect.serviceOption(ProjectService.ProjectService),
    );
    return yield* readEtechMcpThreadContext({
      thread,
      registeredMcpServers: projectSettings.mcpServers,
      reader,
      projectService,
    });
  },
);

export const readEtechMcpListContext = Effect.fn("cn.etechMcpPolicy.readListContext")(function* (
  settings: ServerSettings,
  thread:
    | Pick<OrchestrationV2AppThread, "id" | "projectId" | "tags" | "toolOverrides" | "worktreePath">
    | undefined,
  reader: ThreadRecordsReader,
  projectService?: Pick<ProjectService.ProjectService["Service"], "getById">,
): Effect.fn.Return<EtechMcpThreadContext | undefined> {
  if (thread === undefined) return undefined;
  const projectSettings = resolveProjectSettings(settings, thread.projectId).settings;
  return yield* readEtechMcpThreadContext({
    thread,
    registeredMcpServers: projectSettings.mcpServers,
    reader,
    projectService,
  });
});

/** 仅用于单测清理缓存，不影响生产行为。 */
export function resetEtechMcpPolicyStateForTests(): void {
  autoTagLoaders.clear();
}
