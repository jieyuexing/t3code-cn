// oxlint-disable effecttsgo/node-builtin-import -- test fixtures create temporary symlinks and mtime-stamped config files.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { it } from "@effect/vitest";
import {
  CheckpointId,
  CommandId,
  EnvironmentId,
  EventId,
  GuestMessageId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { type Project } from "@t3tools/contracts/project";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { describe, expect } from "vite-plus/test";

import {
  type AutoTagRule,
  companyTagRules,
  extractCommandPathCandidates,
  extractTurnItemSignals,
  makeAutoTagReactorWithDeps,
  makeAutoTagsLoader,
  matchAutoTagMetadataRule,
  matchAutoTagRule,
  matchVisibleTitleRule,
  normalizeDynamicToolMcp,
  parseAutoTagsDocument,
} from "./autoTagReactor.cn.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { ProjectionStoreReadError } from "./ProjectionStore.ts";
import { readEtechMcpThreadContext, shouldEnableEtechMcp } from "../mcp/etechMcpPolicy.cn.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import { applyThreadTagSet } from "./companyTagGuard.cn.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

const UNIVERSE_ROOT = "/workspace/universe";
const WORKTREE_ROOT = "/workspace/worktrees/universe-wt-1";
const PROJECT_ID = ProjectId.make("project-universe");
const DEMO_WORK_PROJECT_ID = ProjectId.make("project-demo-work");
const OTHER_PROJECT_ID = ProjectId.make("project-personal");
const ROOT_THREAD_ID = ThreadId.make("thread-root");
const SUB_THREAD_ID = ThreadId.make("thread-sub");
const FORK_THREAD_ID = ThreadId.make("thread-fork");
const NOW = DateTime.makeUnsafe("2026-12-08T10:00:00.000Z");

const NEUTRAL_TITLE_PATTERNS = [
  "^\\d{4}_(?:[A-Za-z][A-Za-z0-9]*-\\d+\\s+)?(?:demo-ops|acme|batch|work)(?![A-Za-z0-9-])",
  "(?<![a-z0-9])(?:ACME|DEMO)-\\d+(?![a-z0-9])",
  "(?<![a-z0-9])(?:acme|alpha-portal|ops-ticketing|legacy-sir)(?![a-z0-9])",
];

const NEUTRAL_WORK_RULE: AutoTagRule = {
  tag: "WORK",
  projectRoots: [UNIVERSE_ROOT],
  relativePathPrefixes: ["demo-ops", ".state/demo-ops", "host/packages/tracker", ".local/tmp/acme"],
  mcpTools: [{ server: "mcp-hub", toolPattern: "corp__*" }],
  commandPatterns: ["ssh demo-100-win", "t3ctl 100win"],
  titlePatterns: NEUTRAL_TITLE_PATTERNS,
  projectNamePatterns: ["^demo-work$"],
};

function makeThread(
  id: ThreadId,
  over: Partial<OrchestrationV2AppThread> = {},
): OrchestrationV2AppThread {
  return {
    id,
    projectId: PROJECT_ID,
    title: "测试会话",
    modelSelection: {
      provider: "codex",
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    } as unknown as OrchestrationV2AppThread["modelSelection"],
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: ProviderThreadId.make("pt-1"),
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: id,
    },
    forkedFrom: null,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    createdBy: "user",
    creationSource: "web",
    ...over,
  } as OrchestrationV2AppThread;
}

function makeItemEvent(
  threadId: ThreadId,
  payload: OrchestrationV2TurnItem,
): OrchestrationV2DomainEvent {
  return {
    id: EventId.make(`evt-${payload.id}`),
    threadId,
    runId: RunId.make("run-1"),
    nodeId: NodeId.make("node-1"),
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    occurredAt: NOW,
    type: "turn-item.updated",
    payload,
  };
}

function makeThreadEvent(
  type: "thread.created" | "thread.metadata-updated",
  thread: OrchestrationV2AppThread,
  idSuffix = "1",
): OrchestrationV2DomainEvent {
  return {
    id: EventId.make(`evt-${type}-${thread.id}-${idSuffix}`),
    threadId: thread.id,
    occurredAt: NOW,
    type,
    payload: thread,
  };
}

function baseTurnItem(threadId: ThreadId, id: string) {
  return {
    id: TurnItemId.make(id),
    threadId,
    runId: RunId.make("run-1"),
    nodeId: NodeId.make("node-1"),
    providerThreadId: ProviderThreadId.make("pt-1"),
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed" as const,
    title: null,
    startedAt: NOW,
    completedAt: NOW,
    updatedAt: NOW,
  };
}

describe("autoTagReactor.cn pure extraction and matching", () => {
  it("增删旧公司标签和旧自动标记时服务端补后台标记，不影响普通标签和撤标记录", () => {
    for (const [current, tag, tagged, expected] of [
      [["ETECH"], "ETECH", false, ["cn:company"]],
      [["etech", "cn:auto:etech"], "etech", false, ["cn:auto:etech", "cn:company"]],
      [[], "ETECH", true, ["ETECH", "cn:company"]],
      [["ETECH", "cn:company"], "ETECH", true, ["ETECH", "cn:company"]],
      [[], "ETECH", false, []],
      [["demo"], "demo", false, []],
      [["cn:auto-visible:etech"], "cn:auto-visible:etech", false, ["cn:company"]],
      [["cn:auto:etech"], "cn:auto:etech", false, ["cn:company"]],
      [[], "cn:untag:etech", true, ["cn:untag:etech"]],
      [[], "cn:grouped:etech", true, ["cn:grouped:etech", "cn:company"]],
      [["ETECH", "cn:company"], "cn:company", false, ["ETECH", "cn:company"]],
      [["cn:company"], "CN:Company", false, ["cn:company"]],
    ] as const) {
      expect(applyThreadTagSet(current, tag, tagged)).toEqual(expected);
    }
  });

  it("旧客户端只收到受保护标签名，不收到匹配条件或其他分类", () => {
    const rules = [
      { tag: "eTeCh", titlePatterns: ["工时"], projectNamePatterns: ["^work$"] },
      { tag: "总仓", titlePatterns: ["^仓库"] },
    ];
    expect(companyTagRules({ version: 1, rules }).rules).toEqual([{ tag: "ETECH" }]);
    expect(companyTagRules({ version: 1, rules: [rules[1]!] }).rules).toEqual([]);
  });

  it("visibleTitlePatterns 只读取有效正则，不下发给客户端，旧配置缺省时标题不触发归组", () => {
    const parsed = parseAutoTagsDocument(
      JSON.stringify({
        version: 1,
        rules: [
          {
            tag: "ETECH",
            titlePatterns: ["工时"],
            visibleRelativePathPrefixes: ["./work/gwh/", "../outside"],
            visibleTitlePatterns: ["[unclosed", "ACME-\\d+"],
          },
        ],
      }),
    );
    const rule = parsed?.rules[0];
    expect(rule?.visibleRelativePathPrefixes).toEqual(["work/gwh"]);
    expect(rule?.visibleTitlePatterns).toEqual(["ACME-\\d+"]);
    expect(companyTagRules(parsed!).rules).toEqual([{ tag: "ETECH" }]);
    expect(matchVisibleTitleRule(rule!, "1218_acme-12 修复")).toBe(true);
    expect(matchVisibleTitleRule(rule!, "1218 工时 整理")).toBe(false);

    const legacy = parseAutoTagsDocument(
      JSON.stringify({ version: 1, rules: [{ tag: "ETECH", titlePatterns: ["工时"] }] }),
    );
    expect(legacy?.rules[0]?.visibleTitlePatterns).toBeUndefined();
    expect(matchVisibleTitleRule(legacy!.rules[0]!, "1218 工时 整理")).toBe(false);
  });

  it("matches relative command paths under configured prefixes", () => {
    const signals = extractTurnItemSignals(
      {
        ...baseTurnItem(ROOT_THREAD_ID, "item-intake"),
        type: "command_execution",
        input: "python3 -B demo-ops/acme/tools/intake_cli.py status",
      },
      UNIVERSE_ROOT,
    );
    expect(signals.paths).toContain(`${UNIVERSE_ROOT}/demo-ops/acme/tools/intake_cli.py`);
    expect(
      matchAutoTagRule(NEUTRAL_WORK_RULE, signals, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: null,
      }),
    ).toBe(true);
  });

  it("tracks cd, pushd, popd, and git -C directory changes across shell wrappers", () => {
    const wrapped = '/bin/zsh -lc "cd demo-ops && python3 x.py"';
    const signals = extractTurnItemSignals(
      {
        ...baseTurnItem(ROOT_THREAD_ID, "item-cd"),
        type: "command_execution",
        input: wrapped,
      },
      UNIVERSE_ROOT,
    );
    expect(signals.paths).toContain(`${UNIVERSE_ROOT}/demo-ops`);
    expect(
      matchAutoTagRule(NEUTRAL_WORK_RULE, signals, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: null,
      }),
    ).toBe(true);

    const gitC = extractCommandPathCandidates("git -C demo-ops/acme status", UNIVERSE_ROOT);
    expect(gitC.paths).toContain(`${UNIVERSE_ROOT}/demo-ops/acme`);

    const pushPop = extractCommandPathCandidates(
      "pushd .local/tmp/acme && popd && python3 README.md",
      UNIVERSE_ROOT,
    );
    expect(pushPop.paths).toContain(`${UNIVERSE_ROOT}/.local/tmp/acme`);
  });

  it.each([
    "rg -C 2 'work/gwh/config' README.md",
    "rg -e foo -e work/gwh/config README.md",
    "awk -v a=1 -v p=work/gwh/config '{print}' README.md",
    "awk -F : 'work/gwh/config' README.md",
    "git log -S 'work/gwh/config'",
    "git log --grep=work/gwh/config",
    "git log -G work/gwh/config",
    "git grep -e work/gwh/config -- README.md",
  ])("搜索词不当作业务文件 %s", (command) => {
    expect(
      extractCommandPathCandidates(command, UNIVERSE_ROOT, undefined, true).paths,
    ).not.toContain(`${UNIVERSE_ROOT}/work/gwh/config`);
  });

  it.each([
    "rg --regexp=foo work/gwh/config",
    "rg -- -foo work/gwh/config",
    "rg -f patterns.txt work/gwh/config",
    "git log -S foo -- work/gwh/config",
    "awk -v x=1 '{print}' work/gwh/config",
  ])("保留搜索的实际目标 %s", (command) => {
    expect(extractCommandPathCandidates(command, UNIVERSE_ROOT, undefined, true).paths).toContain(
      `${UNIVERSE_ROOT}/work/gwh/config`,
    );
  });

  it("ignores bare words in git commit and echo, comments, heredoc bodies, and non-matching prefixes", () => {
    for (const input of [
      'git commit -m "demo-ops"',
      "echo demo-ops",
      "cat demo-ops-notes/a.md",
      "cat <<'EOF'\ndemo-ops/acme/secret.py\nssh demo-100-win\nEOF\n# demo-ops/acme/comment.py\necho ok",
      'echo "ssh demo-100-win"',
    ]) {
      const signals = extractTurnItemSignals(
        {
          ...baseTurnItem(ROOT_THREAD_ID, "item-neg"),
          type: "command_execution",
          input,
        },
        UNIVERSE_ROOT,
      );
      expect(
        matchAutoTagRule(NEUTRAL_WORK_RULE, signals, {
          workspaceRoot: UNIVERSE_ROOT,
          worktreePath: null,
        }),
        input,
      ).toBe(false);
    }
  });

  it("matches relative paths inside a project worktree and excludes unrelated projects", () => {
    const signals = extractTurnItemSignals(
      {
        ...baseTurnItem(ROOT_THREAD_ID, "item-wt"),
        type: "command_execution",
        input: "python3 -B demo-ops/acme/tools/intake_cli.py",
      },
      WORKTREE_ROOT,
    );
    expect(
      matchAutoTagRule(NEUTRAL_WORK_RULE, signals, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: WORKTREE_ROOT,
      }),
    ).toBe(true);
    expect(
      matchAutoTagRule(NEUTRAL_WORK_RULE, signals, {
        workspaceRoot: "/workspace/personal-app",
        worktreePath: WORKTREE_ROOT,
      }),
    ).toBe(false);
  });

  it("matches dynamic_tool Read paths including .state/demo-ops and ignores non-path body fields", () => {
    const claudeRead = extractTurnItemSignals(
      {
        ...baseTurnItem(ROOT_THREAD_ID, "item-read"),
        type: "dynamic_tool",
        toolName: "Read",
        input: { file_path: ".state/demo-ops/intake/ledger.json" },
      },
      UNIVERSE_ROOT,
    );
    expect(
      matchAutoTagRule(NEUTRAL_WORK_RULE, claudeRead, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: null,
      }),
    ).toBe(true);

    const bodyMentionOnly = extractTurnItemSignals(
      {
        ...baseTurnItem(ROOT_THREAD_ID, "item-body"),
        type: "dynamic_tool",
        toolName: "custom_note",
        input: { content: `${UNIVERSE_ROOT}/demo-ops/acme/a.py` },
      },
      UNIVERSE_ROOT,
    );
    expect(
      matchAutoTagRule(NEUTRAL_WORK_RULE, bodyMentionOnly, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: null,
      }),
    ).toBe(false);
  });

  it("extracts paths from file_change and only results[*].fileName from file_search", () => {
    const fileChange = extractTurnItemSignals(
      {
        ...baseTurnItem(ROOT_THREAD_ID, "item-fc"),
        type: "file_change",
        fileName: "README.md",
        changes: [{ operation: "move", path: "README.md", oldPath: "demo-ops/old.md" }],
      },
      UNIVERSE_ROOT,
    );
    expect(
      matchAutoTagRule(NEUTRAL_WORK_RULE, fileChange, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: null,
      }),
    ).toBe(true);

    const searchPreviewOnly = extractTurnItemSignals(
      {
        ...baseTurnItem(ROOT_THREAD_ID, "item-fs-miss"),
        type: "file_search",
        pattern: "demo-ops/acme/*",
        results: [{ fileName: "host/README.md", preview: "demo-ops/acme/tools/intake_cli.py" }],
      },
      UNIVERSE_ROOT,
    );
    expect(
      matchAutoTagRule(NEUTRAL_WORK_RULE, searchPreviewOnly, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: null,
      }),
    ).toBe(false);

    const searchResultHit = extractTurnItemSignals(
      {
        ...baseTurnItem(ROOT_THREAD_ID, "item-fs-hit"),
        type: "file_search",
        results: [{ fileName: ".state/demo-ops/intake/ledger.json" }],
      },
      UNIVERSE_ROOT,
    );
    expect(
      matchAutoTagRule(NEUTRAL_WORK_RULE, searchResultHit, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: null,
      }),
    ).toBe(true);
  });

  it("normalizes MCP tool names across providers and distinguishes corp vs personal tools", () => {
    expect(normalizeDynamicToolMcp({ toolName: "mcp__mcp-hub__corp__tracker_read" })).toEqual({
      server: "mcp-hub",
      tool: "corp__tracker_read",
    });
    expect(
      normalizeDynamicToolMcp({
        toolName: "mcp-hub.corp__tracker_read",
        toolSource: { key: "mcp:mcp-hub" },
      }),
    ).toEqual({
      server: "mcp-hub",
      tool: "corp__tracker_read",
    });

    const corpMcp = extractTurnItemSignals(
      {
        ...baseTurnItem(ROOT_THREAD_ID, "item-mcp-hit"),
        type: "dynamic_tool",
        toolName: "mcp__mcp-hub__corp__tracker_read",
        input: {},
      },
      UNIVERSE_ROOT,
    );
    expect(
      matchAutoTagRule(NEUTRAL_WORK_RULE, corpMcp, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: null,
      }),
    ).toBe(true);

    const personalMcp = extractTurnItemSignals(
      {
        ...baseTurnItem(ROOT_THREAD_ID, "item-mcp-miss"),
        type: "dynamic_tool",
        toolName: "mcp__mcp-hub__chat_read",
        input: {},
      },
      UNIVERSE_ROOT,
    );
    expect(
      matchAutoTagRule(NEUTRAL_WORK_RULE, personalMcp, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: null,
      }),
    ).toBe(false);
  });

  it("matches commandPatterns like ssh demo-100-win and t3ctl 100win", () => {
    for (const cmd of ["ssh demo-100-win hostname", "t3ctl 100win status"]) {
      const signals = extractTurnItemSignals(
        {
          ...baseTurnItem(ROOT_THREAD_ID, "item-cmd-pat"),
          type: "command_execution",
          input: cmd,
        },
        "/workspace/personal-app",
      );
      expect(
        matchAutoTagRule(NEUTRAL_WORK_RULE, signals, {
          workspaceRoot: "/workspace/personal-app",
          worktreePath: null,
        }),
      ).toBe(true);
    }
  });

  it("matches titlePatterns and projectNamePatterns while rejecting bad samples", () => {
    for (const title of [
      "1208_batch 某事",
      "1208_ABC-12 work 某事",
      "1208_demo-ops 发布检查",
      "ACME-42 登录排查",
    ]) {
      expect(
        matchAutoTagMetadataRule(NEUTRAL_WORK_RULE, { title, projectTitle: "universe" }),
        title,
      ).toBe(true);
    }

    for (const title of [
      "1208_universe work 是否拆出总仓",
      "1208_universe Work Buddy 游戏平台",
      "1208_work-notes 记录",
      "1208_demo batch 工具",
    ]) {
      expect(
        matchAutoTagMetadataRule(NEUTRAL_WORK_RULE, { title, projectTitle: "universe" }),
        title,
      ).toBe(false);
    }

    expect(
      matchAutoTagMetadataRule(NEUTRAL_WORK_RULE, {
        title: "日常排查",
        projectTitle: "demo-work",
      }),
    ).toBe(true);
    expect(
      matchAutoTagMetadataRule(NEUTRAL_WORK_RULE, {
        title: "日常排查",
        projectTitle: "demo-work-notes",
      }),
    ).toBe(false);
  });

  it("handles missing, malformed, or legacy config files silently, drops invalid regexes, and hot-reloads by mtime", () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cn-auto-tag-cfg-"));
    try {
      const configPath = NodePath.join(tmpDir, "cn-auto-tags.json");
      const load = makeAutoTagsLoader(configPath);
      expect(load()).toEqual({ version: 1, rules: [] });

      NodeFS.writeFileSync(configPath, "{broken-json", "utf8");
      expect(load()).toEqual({ version: 1, rules: [] });

      NodeFS.writeFileSync(configPath, JSON.stringify({ version: 2, rules: [] }), "utf8");
      expect(load()).toEqual({ version: 1, rules: [] });

      // Legacy rule without titlePatterns/projectNamePatterns decodes cleanly
      NodeFS.writeFileSync(
        configPath,
        JSON.stringify({
          version: 1,
          rules: [{ tag: "WORK", relativePathPrefixes: ["demo-ops"] }],
        }),
        "utf8",
      );
      const legacyTime = DateTime.toDate(DateTime.makeUnsafe("2026-12-08T11:00:00.000Z"));
      NodeFS.utimesSync(configPath, legacyTime, legacyTime);
      expect(load().rules).toEqual([{ tag: "WORK", relativePathPrefixes: ["demo-ops"] }]);

      // Invalid regex pattern is skipped without rejecting valid patterns
      const validPayload = JSON.stringify({
        version: 1,
        rules: [
          {
            ...NEUTRAL_WORK_RULE,
            titlePatterns: ["[unclosed", ...NEUTRAL_TITLE_PATTERNS],
          },
        ],
      });
      NodeFS.writeFileSync(configPath, validPayload, "utf8");
      const nextTime = DateTime.toDate(DateTime.makeUnsafe("2026-12-08T12:00:00.000Z"));
      NodeFS.utimesSync(configPath, nextTime, nextTime);
      expect(load().rules).toHaveLength(1);
      expect(load().rules[0]?.titlePatterns).toEqual(NEUTRAL_TITLE_PATTERNS);
      expect(
        parseAutoTagsDocument(JSON.stringify({ version: 1, rules: [{ tag: "cn:bad" }] })),
      ).toBeNull();
    } finally {
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("falls back to realpath when lexical path comparison misses through a symlink", () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cn-auto-tag-real-"));
    try {
      const realRoot = NodePath.join(tmpDir, "universe");
      const realWork = NodePath.join(realRoot, "demo-ops", "acme");
      const linkDir = NodePath.join(tmpDir, "shortcut");
      NodeFS.mkdirSync(realWork, { recursive: true });
      NodeFS.symlinkSync(realWork, linkDir);

      const rule: AutoTagRule = {
        tag: "WORK",
        projectRoots: [realRoot],
        relativePathPrefixes: ["demo-ops"],
      };
      const signals = extractTurnItemSignals(
        {
          ...baseTurnItem(ROOT_THREAD_ID, "item-symlink"),
          type: "dynamic_tool",
          toolName: "Read",
          input: { file_path: NodePath.join(linkDir, "new-file.txt") },
        },
        "/workspace/elsewhere",
      );
      expect(
        matchAutoTagRule(rule, signals, {
          workspaceRoot: "/workspace/elsewhere",
          worktreePath: null,
        }),
      ).toBe(true);
    } finally {
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("AutoTagReactor behavior", () => {
  const ETECH_RULE: AutoTagRule = {
    tag: "ETECH",
    projectRoots: [UNIVERSE_ROOT],
    relativePathPrefixes: ["work"],
    visibleRelativePathPrefixes: ["work/gwh"],
    commandPatterns: ["ssh etech-141-win"],
    titlePatterns: ["^\\d{4}_(?:gwh|etech)(?![A-Za-z0-9-])"],
    visibleTitlePatterns: ["(?<![a-z0-9])ACME-\\d+(?![a-z0-9])"],
    projectNamePatterns: ["^demo-work$"],
  };
  // 配置里残留的非公司规则不再产生任何写入。
  const UNIVERSE_RULE: AutoTagRule = { tag: "总仓", titlePatterns: ["^\\d{4}_universe"] };
  const RULES = [ETECH_RULE, UNIVERSE_RULE, NEUTRAL_WORK_RULE];
  const FIRST_HIT = ["cn:company", "cn:grouped:etech"];
  const ETECH_GROUP = { id: "etech", name: "ETECH" };

  const runWithHarness = (options: {
    readonly threads: ReadonlyArray<OrchestrationV2AppThread>;
    readonly rules?: ReadonlyArray<AutoTagRule>;
    readonly failGrouping?: boolean;
    readonly failTagWrite?: (tag: string) => boolean;
    readonly failRead?: (id: ThreadId) => boolean;
    readonly removeGroupAfterEvent?: number;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) =>
    Effect.gen(function* () {
      const threadMap = new Map(options.threads.map((t) => [t.id, { ...t }]));
      type DispatchedCommand = Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0];
      const dispatches: Array<DispatchedCommand> = [];
      const reads: Array<ThreadId> = [];

      const reactor = yield* makeAutoTagReactorWithDeps({
        loadDocument: () => ({ version: 1, rules: options.rules ?? RULES }),
        engine: {
          streamDomainEvents: Stream.empty,
          dispatch: (command) =>
            Effect.sync(() => {
              dispatches.push(command);
              if (command.type === "thread.group.set") {
                if (options.failGrouping) throw new Error("group write failed");
                const current = threadMap.get(command.threadId);
                if (current !== undefined) {
                  threadMap.set(command.threadId, { ...current, group: command.group });
                }
              }
              if (command.type === "thread.tag.set") {
                if (options.failTagWrite?.(command.tag)) throw new Error("tag write failed");
                const current = threadMap.get(command.threadId);
                if (current !== undefined) {
                  threadMap.set(command.threadId, {
                    ...current,
                    tags: applyThreadTagSet(current.tags ?? [], command.tag, command.tagged),
                  });
                }
              }
              return { sequence: dispatches.length, storedEvents: [] };
            }),
        },
        projections: {
          findThread: (id) =>
            Effect.suspend(() => {
              reads.push(id);
              return options.failRead?.(id)
                ? Effect.fail(new ProjectionStoreReadError({ threadId: id, cause: "read" }))
                : Effect.succeed(threadMap.get(id) ?? null);
            }),
          getUnarchivedThreadGroups: () =>
            Effect.succeed(
              [...threadMap.values()].flatMap((thread) =>
                thread.group && thread.archivedAt === null
                  ? [{ threadId: thread.id, group: thread.group }]
                  : [],
              ),
            ),
        },
        projects: {
          getById: (id) =>
            id === PROJECT_ID
              ? Effect.succeedSome({
                  id,
                  title: "universe",
                  workspaceRoot: UNIVERSE_ROOT,
                } as Project)
              : id === DEMO_WORK_PROJECT_ID
                ? Effect.succeedSome({
                    id,
                    title: "demo-work",
                    workspaceRoot: "/workspace/demo-work",
                  } as Project)
                : Effect.succeedSome({
                    id: OTHER_PROJECT_ID,
                    title: "personal",
                    workspaceRoot: "/workspace/other",
                  } as Project),
        },
      }).pipe(Effect.provide(NodeCrypto.layer));

      for (const [index, event] of options.events.entries()) {
        if (event.type === "thread.tags-updated") threadMap.set(event.threadId, event.payload);
        yield* reactor.handle(event);
        const thread = threadMap.get(event.threadId);
        if (index === options.removeGroupAfterEvent && thread) {
          threadMap.set(thread.id, { ...thread, group: null });
        }
      }
      const groupCommands = dispatches.filter((command) => command.type === "thread.group.set");
      const tagCommands = dispatches.flatMap((d) =>
        d.type === "thread.tag.set" ? [[d.threadId, d.tag, d.tagged] as const] : [],
      );
      return { dispatches, groupCommands, tagCommands, threadMap, reads };
    });

  const commandItem = (threadId: ThreadId, id: string, input: string) =>
    makeItemEvent(threadId, {
      ...baseTurnItem(threadId, id),
      type: "command_execution",
      input,
    } as OrchestrationV2TurnItem);
  const readItem = (threadId: ThreadId, id: string, path: string) =>
    makeItemEvent(threadId, {
      ...baseTurnItem(threadId, id),
      type: "dynamic_tool",
      toolName: "Read",
      input: { file_path: path },
    });
  const tagsUpdated = (thread: OrchestrationV2AppThread): OrchestrationV2DomainEvent => ({
    id: EventId.make(`evt-tags-${thread.id}`),
    threadId: thread.id,
    occurredAt: NOW,
    type: "thread.tags-updated",
    payload: thread,
  });
  const childOf = (over: Partial<OrchestrationV2AppThread>) =>
    makeThread(SUB_THREAD_ID, {
      lineage: {
        parentThreadId: ROOT_THREAD_ID,
        relationshipToParent: "subagent",
        rootThreadId: ROOT_THREAD_ID,
      },
      ...over,
    });
  const forkOf = (over: Partial<OrchestrationV2AppThread>) =>
    makeThread(FORK_THREAD_ID, {
      lineage: {
        parentThreadId: ROOT_THREAD_ID,
        relationshipToParent: "fork",
        rootThreadId: ROOT_THREAD_ID,
      },
      ...over,
    });
  const userMessage = (
    threadId: ThreadId,
    text: string,
    n = 1,
    over: Partial<OrchestrationV2ConversationMessage> = {},
  ): OrchestrationV2DomainEvent => {
    const runId = RunId.make(`run-${threadId}-${n}`);
    const messageId = MessageId.make(`msg-${threadId}-${n}`);
    return {
      id: EventId.make(`evt-${messageId}`),
      threadId,
      runId,
      occurredAt: NOW,
      type: "message.updated",
      payload: {
        id: messageId,
        threadId,
        runId,
        nodeId: NodeId.make("node-1"),
        role: "user",
        text,
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: NOW,
        updatedAt: NOW,
        ...over,
      },
    };
  };

  it.effect("a narrow title hit protects and groups once without any visible tag", () =>
    Effect.gen(function* () {
      const root = makeThread(ROOT_THREAD_ID, { title: "1218_ACME-123 修复" });
      const { threadMap, tagCommands, groupCommands } = yield* runWithHarness({
        threads: [root],
        events: [
          makeThreadEvent("thread.created", root),
          makeThreadEvent("thread.metadata-updated", root, "again"),
        ],
      });
      expect(tagCommands).toEqual([
        [ROOT_THREAD_ID, "cn:company", true],
        [ROOT_THREAD_ID, "cn:grouped:etech", true],
      ]);
      expect(groupCommands).toHaveLength(1);
      expect(threadMap.get(ROOT_THREAD_ID)?.group).toEqual(ETECH_GROUP);
    }),
  );

  it.effect("broad hits only protect and never group", () =>
    Effect.gen(function* () {
      const titled = makeThread(ROOT_THREAD_ID, { title: "1211_gwh 修复" });
      const projectNamed = makeThread(FORK_THREAD_ID, { projectId: DEMO_WORK_PROJECT_ID });
      const reader = makeThread(SUB_THREAD_ID);
      const { threadMap, groupCommands } = yield* runWithHarness({
        threads: [titled, projectNamed, reader],
        events: [
          makeThreadEvent("thread.created", titled),
          makeThreadEvent("thread.created", projectNamed),
          readItem(SUB_THREAD_ID, "doc", "work/AGENTS.md"),
          commandItem(SUB_THREAD_ID, "literal", "echo ssh etech-141-win"),
          commandItem(SUB_THREAD_ID, "search", "rg -n 'work/gwh/config' README.md"),
          commandItem(SUB_THREAD_ID, "commit", "git commit -m 'work/gwh/config'"),
        ],
      });
      for (const thread of threadMap.values()) expect(thread.tags).toEqual(["cn:company"]);
      expect(groupCommands).toHaveLength(0);
    }),
  );

  it.effect("real company path and command access group on the first hit only", () =>
    Effect.gen(function* () {
      const { threadMap, groupCommands } = yield* runWithHarness({
        threads: [makeThread(ROOT_THREAD_ID), makeThread(FORK_THREAD_ID)],
        events: [
          readItem(ROOT_THREAD_ID, "item-path", "work/gwh/AGENTS.md"),
          readItem(ROOT_THREAD_ID, "item-path-2", "work/gwh/README.md"),
          commandItem(FORK_THREAD_ID, "item-ssh", "ssh etech-141-win hostname"),
        ],
      });
      expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(FIRST_HIT);
      expect(threadMap.get(FORK_THREAD_ID)?.tags).toEqual(FIRST_HIT);
      expect(groupCommands.map((command) => command.threadId)).toEqual([
        ROOT_THREAD_ID,
        FORK_THREAD_ID,
      ]);
    }),
  );

  it.effect("quoted or searched command literals and personal paths write nothing", () =>
    Effect.gen(function* () {
      const { dispatches } = yield* runWithHarness({
        threads: [makeThread(ROOT_THREAD_ID)],
        rules: [{ ...ETECH_RULE, relativePathPrefixes: ["work/gwh"] }],
        events: [
          commandItem(ROOT_THREAD_ID, "item-grep", "rg 'work-notes' notes.md"),
          readItem(ROOT_THREAD_ID, "item-personal", "wiki/个人/notes.md"),
        ],
      });
      expect(dispatches).toHaveLength(0);
    }),
  );

  it.effect("keeps a thread's own group and never re-adds after a manual move", () =>
    Effect.gen(function* () {
      const root = makeThread(ROOT_THREAD_ID, { title: "ACME-123" });
      const target = {
        id: "etech",
        name: "Renamed group",
        icon: { kind: "monogram", text: "E", color: "blue" } as const,
        parents: [{ id: "archive-project", name: "Projects" }],
        placedAt: 42,
      };
      const other = makeThread(FORK_THREAD_ID, { group: target });
      const grouped = makeThread(ThreadId.make("grouped"), {
        title: root.title,
        group: { id: "own", name: "Own group" },
      });
      const { threadMap, groupCommands } = yield* runWithHarness({
        threads: [root, other, grouped],
        events: [
          makeThreadEvent("thread.created", root),
          makeThreadEvent("thread.created", grouped),
          makeThreadEvent("thread.metadata-updated", root, "later"),
        ],
        removeGroupAfterEvent: 0,
      });
      expect(groupCommands).toEqual([
        expect.objectContaining({ threadId: root.id, group: target, expectedGroup: null }),
      ]);
      expect(threadMap.get(grouped.id)?.group).toEqual(grouped.group);
      // 已在组里的会话也记下一次状态，之后移出组不会补回。
      expect(threadMap.get(grouped.id)?.tags).toEqual(FIRST_HIT);

      const moved = [threadMap.get(root.id)!, { ...threadMap.get(grouped.id)!, group: null }];
      expect(moved[0]!.group).toBeNull();
      const restarted = yield* runWithHarness({
        threads: [...moved, other],
        events: moved.map((thread) => makeThreadEvent("thread.metadata-updated", thread, "boot")),
      });
      expect(restarted.dispatches).toEqual([]);
    }),
  );

  it.effect("keeps protection when grouping fails, does not retry, and skips linked threads", () =>
    Effect.gen(function* () {
      const root = makeThread(ROOT_THREAD_ID, { title: "ACME-123" });
      const linked = makeThread(SUB_THREAD_ID, {
        title: root.title,
        tags: ["cn:research:fixture"],
      });
      const result = yield* runWithHarness({
        threads: [root, linked],
        failGrouping: true,
        events: [
          makeThreadEvent("thread.created", root),
          makeThreadEvent("thread.created", linked),
          makeThreadEvent("thread.metadata-updated", root, "retry"),
        ],
      });
      expect(result.threadMap.get(root.id)?.tags).toEqual(FIRST_HIT);
      expect(result.threadMap.get(linked.id)?.tags).toEqual(["cn:research:fixture", ...FIRST_HIT]);
      expect(result.groupCommands).toEqual([expect.objectContaining({ threadId: root.id })]);
    }),
  );

  it.effect("历史公司标签与撤标记录只补后台保护，不归组、不改写", () =>
    Effect.gen(function* () {
      for (const history of [
        ["ETECH"],
        ["etech", "cn:company"],
        ["cn:company", "ETECH"],
        ["ETECH", "cn:auto:etech"],
        ["cn:company", "cn:auto-visible:etech", "ETECH"],
        ["cn:auto-visible:etech"],
        ["cn:untag:etech", "cn:company"],
        ["cn:company", "cn:grouped:etech"],
      ]) {
        const root = makeThread(ROOT_THREAD_ID, { title: "1218_ACME-123", tags: history });
        const { threadMap, groupCommands, tagCommands } = yield* runWithHarness({
          threads: [root],
          events: [
            makeThreadEvent("thread.metadata-updated", root),
            readItem(ROOT_THREAD_ID, "item-path", "work/gwh/AGENTS.md"),
          ],
        });
        const missing = !history.includes("cn:company");
        expect(groupCommands, history.join()).toHaveLength(0);
        expect(tagCommands, history.join()).toEqual(
          missing ? [[ROOT_THREAD_ID, "cn:company", true]] : [],
        );
        expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(
          missing ? [...history, "cn:company"] : history,
        );
      }
    }),
  );

  it.effect("delegated child hits protect the root too but only the child records grouping", () =>
    Effect.gen(function* () {
      const root = makeThread(ROOT_THREAD_ID);
      const child = childOf({ title: "1218_ACME-123 修复" });
      const { threadMap, groupCommands } = yield* runWithHarness({
        threads: [root, child],
        events: [
          makeThreadEvent("thread.created", child),
          readItem(SUB_THREAD_ID, "item-path", "work/gwh/AGENTS.md"),
        ],
      });
      expect(threadMap.get(SUB_THREAD_ID)?.tags).toEqual(FIRST_HIT);
      expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["cn:company"]);
      expect(groupCommands).toHaveLength(0);
    }),
  );

  const OUTER_ID = ThreadId.make("outer-subagent");
  const subagentOf = (id: ThreadId, parentThreadId: ThreadId, rootThreadId = ROOT_THREAD_ID) =>
    makeThread(id, {
      lineage: { parentThreadId, relationshipToParent: "subagent", rootThreadId },
    });
  const marked = (threadMap: Map<ThreadId, OrchestrationV2AppThread>) =>
    [...threadMap.values()]
      .filter((thread) => thread.tags?.includes("cn:company"))
      .map((thread) => thread.id)
      .sort();
  const hit = (threadId: ThreadId, id = "hit") => readItem(threadId, id, "work/AGENTS.md");

  it.effect("a child under a fork protects the fork, not the fork's source", () =>
    Effect.gen(function* () {
      const threads = [
        makeThread(ROOT_THREAD_ID),
        forkOf({}),
        subagentOf(OUTER_ID, FORK_THREAD_ID),
        subagentOf(SUB_THREAD_ID, OUTER_ID),
      ];
      const direct = yield* runWithHarness({ threads, events: [hit(OUTER_ID)] });
      expect(marked(direct.threadMap)).toEqual([FORK_THREAD_ID, OUTER_ID].sort());
      const nested = yield* runWithHarness({ threads, events: [hit(SUB_THREAD_ID)] });
      expect(marked(nested.threadMap)).toEqual([FORK_THREAD_ID, SUB_THREAD_ID].sort());
      const titled = { ...threads[3]!, title: "1211_gwh 修复" };
      const byTitle = yield* runWithHarness({
        threads: [...threads.slice(0, 3), titled],
        events: [makeThreadEvent("thread.created", titled)],
      });
      expect(marked(byTitle.threadMap)).toEqual([FORK_THREAD_ID, SUB_THREAD_ID].sort());
    }),
  );

  it.effect("reads the ancestors once, and only after a real hit", () =>
    Effect.gen(function* () {
      const threads = [
        makeThread(ROOT_THREAD_ID),
        forkOf({}),
        subagentOf(OUTER_ID, FORK_THREAD_ID),
        subagentOf(SUB_THREAD_ID, OUTER_ID),
      ];
      const miss = (n: number) => readItem(SUB_THREAD_ID, `miss-${n}`, "README.md");
      const quiet = yield* runWithHarness({ threads, events: [miss(1), miss(2)] });
      expect(quiet.reads).toEqual([SUB_THREAD_ID, SUB_THREAD_ID]);
      const busy = yield* runWithHarness({
        threads,
        events: [miss(1), hit(SUB_THREAD_ID, "1"), hit(SUB_THREAD_ID, "2"), miss(2)],
      });
      expect(busy.reads.filter((id) => id === OUTER_ID)).toEqual([OUTER_ID]);
    }),
  );

  it.effect("keeps the root rule when the parent chain is missing or loops", () =>
    Effect.gen(function* () {
      for (const threads of [
        [subagentOf(SUB_THREAD_ID, OUTER_ID)],
        [subagentOf(SUB_THREAD_ID, OUTER_ID), subagentOf(OUTER_ID, SUB_THREAD_ID)],
      ]) {
        const { threadMap } = yield* runWithHarness({
          threads: [makeThread(ROOT_THREAD_ID), ...threads],
          events: [hit(SUB_THREAD_ID)],
        });
        expect(marked(threadMap)).toEqual([ROOT_THREAD_ID, SUB_THREAD_ID].sort());
      }
    }),
  );

  it.effect("retries a transient parent read within the same hit", () =>
    Effect.gen(function* () {
      for (const owner of [makeThread(ROOT_THREAD_ID), forkOf({})]) {
        let failures = 1;
        const { threadMap, reads } = yield* runWithHarness({
          threads: [
            makeThread(ROOT_THREAD_ID),
            owner,
            subagentOf(OUTER_ID, owner.id),
            subagentOf(SUB_THREAD_ID, OUTER_ID),
          ],
          failRead: (id) => id === OUTER_ID && failures-- > 0,
          events: [hit(SUB_THREAD_ID)],
        });
        expect(marked(threadMap)).toEqual([owner.id, SUB_THREAD_ID].sort());
        expect(reads.filter((id) => id === OUTER_ID)).toHaveLength(2);
      }
    }),
  );

  it.effect("protects only the child while a parent read keeps failing", () =>
    Effect.gen(function* () {
      const threads = [
        makeThread(ROOT_THREAD_ID),
        forkOf({}),
        subagentOf(OUTER_ID, FORK_THREAD_ID),
        subagentOf(SUB_THREAD_ID, OUTER_ID),
      ];
      const run = (events: ReadonlyArray<OrchestrationV2DomainEvent>) => {
        let failures = 3;
        return runWithHarness({
          threads,
          failRead: (id) => id === OUTER_ID && failures-- > 0,
          events,
        });
      };
      const once = yield* run([hit(SUB_THREAD_ID, "1")]);
      expect(marked(once.threadMap)).toEqual([SUB_THREAD_ID]);
      expect(once.reads.filter((id) => id === OUTER_ID)).toHaveLength(3);
      // The failure is not cached, so a later hit still finds the owner.
      const again = yield* run([hit(SUB_THREAD_ID, "1"), hit(SUB_THREAD_ID, "2")]);
      expect(marked(again.threadMap)).toEqual([FORK_THREAD_ID, SUB_THREAD_ID].sort());
    }),
  );

  it.effect("survives one transient failure of any thread read within a single hit", () =>
    Effect.gen(function* () {
      const titled = makeThread(ROOT_THREAD_ID, { title: "1218_ACME-123 修复" });
      const nested = [
        makeThread(ROOT_THREAD_ID),
        forkOf({}),
        subagentOf(OUTER_ID, FORK_THREAD_ID),
        subagentOf(SUB_THREAD_ID, OUTER_ID),
      ];
      const access = (threadId: ThreadId) => readItem(threadId, "hit", "work/gwh/AGENTS.md");
      for (const scenario of [
        {
          threads: nested,
          event: access(SUB_THREAD_ID),
          // 初读、父链两层、两个目标写前读、归组前读、入组前读。
          reads: [
            SUB_THREAD_ID,
            OUTER_ID,
            FORK_THREAD_ID,
            SUB_THREAD_ID,
            FORK_THREAD_ID,
            SUB_THREAD_ID,
            SUB_THREAD_ID,
          ],
          protectedIds: [FORK_THREAD_ID, SUB_THREAD_ID],
          groups: 0,
        },
        {
          threads: [makeThread(ROOT_THREAD_ID)],
          event: access(ROOT_THREAD_ID),
          reads: Array<ThreadId>(4).fill(ROOT_THREAD_ID),
          protectedIds: [ROOT_THREAD_ID],
          groups: 1,
        },
        {
          threads: [titled],
          event: makeThreadEvent("thread.created", titled),
          reads: Array<ThreadId>(4).fill(ROOT_THREAD_ID),
          protectedIds: [ROOT_THREAD_ID],
          groups: 1,
        },
      ]) {
        const run = (failAt: number) => {
          let read = 0;
          return runWithHarness({
            threads: scenario.threads,
            events: [scenario.event],
            failRead: () => ++read === failAt,
          });
        };
        const clean = yield* run(0);
        expect(clean.reads).toEqual(scenario.reads);
        expect(marked(clean.threadMap)).toEqual([...scenario.protectedIds].sort());
        expect(clean.groupCommands).toHaveLength(scenario.groups);
        expect(clean.tagCommands).toHaveLength(scenario.protectedIds.length + 1);
        for (const [index] of scenario.reads.entries()) {
          const failed = yield* run(index + 1);
          const at = `read ${index + 1}`;
          expect(failed.reads, at).toHaveLength(scenario.reads.length + 1);
          expect(failed.tagCommands, at).toEqual(clean.tagCommands);
          expect(failed.groupCommands, at).toHaveLength(scenario.groups);
          expect(marked(failed.threadMap), at).toEqual(marked(clean.threadMap));
        }
      }
    }),
  );

  it.effect("stops after three failed reads and retries neither writes nor missing records", () =>
    Effect.gen(function* () {
      const threads = [
        makeThread(ROOT_THREAD_ID),
        forkOf({}),
        subagentOf(SUB_THREAD_ID, FORK_THREAD_ID),
      ];
      // 父链读成功后，目标的写前读连续失败三次。
      const targetDown = (events: ReadonlyArray<OrchestrationV2DomainEvent>) => {
        let read = 0;
        return runWithHarness({
          threads,
          events,
          failRead: (id) => id === FORK_THREAD_ID && ++read >= 2 && read <= 4,
        });
      };
      const once = yield* targetDown([hit(SUB_THREAD_ID, "1")]);
      expect(marked(once.threadMap)).toEqual([SUB_THREAD_ID]);
      expect(once.reads.filter((id) => id === FORK_THREAD_ID)).toHaveLength(4);
      const again = yield* targetDown([hit(SUB_THREAD_ID, "1"), hit(SUB_THREAD_ID, "2")]);
      expect(marked(again.threadMap)).toEqual([FORK_THREAD_ID, SUB_THREAD_ID].sort());
      expect(again.tagCommands).toEqual([
        [SUB_THREAD_ID, "cn:company", true],
        [FORK_THREAD_ID, "cn:company", true],
      ]);

      const unreadable = yield* runWithHarness({
        threads,
        events: [hit(SUB_THREAD_ID)],
        failRead: () => true,
      });
      expect(unreadable.reads).toEqual(Array<ThreadId>(3).fill(SUB_THREAD_ID));
      expect(unreadable.dispatches).toEqual([]);

      const orphan = yield* runWithHarness({
        threads: [makeThread(ROOT_THREAD_ID), subagentOf(SUB_THREAD_ID, OUTER_ID)],
        events: [hit(SUB_THREAD_ID)],
      });
      expect(orphan.reads.filter((id) => id === OUTER_ID)).toHaveLength(1);

      const rejected = yield* runWithHarness({
        threads: [makeThread(ROOT_THREAD_ID)],
        events: [hit(ROOT_THREAD_ID)],
        failTagWrite: () => true,
      });
      expect(rejected.tagCommands).toEqual([[ROOT_THREAD_ID, "cn:company", true]]);
    }),
  );

  it.effect("keeps the side chat and remote delegation rules", () =>
    Effect.gen(function* () {
      const sideChat = forkOf({
        lineage: {
          parentThreadId: ROOT_THREAD_ID,
          relationshipToParent: "fork",
          rootThreadId: ROOT_THREAD_ID,
          sideChat: true,
        },
      });
      const own = yield* runWithHarness({
        threads: [makeThread(ROOT_THREAD_ID), sideChat],
        events: [hit(FORK_THREAD_ID)],
      });
      expect(marked(own.threadMap)).toEqual([FORK_THREAD_ID, ROOT_THREAD_ID].sort());
      const below = yield* runWithHarness({
        threads: [makeThread(ROOT_THREAD_ID), sideChat, subagentOf(SUB_THREAD_ID, FORK_THREAD_ID)],
        events: [hit(SUB_THREAD_ID)],
      });
      expect(marked(below.threadMap)).toEqual([ROOT_THREAD_ID, SUB_THREAD_ID].sort());
      const forkSideChat = makeThread(OUTER_ID, {
        lineage: { ...sideChat.lineage, parentThreadId: FORK_THREAD_ID },
      });
      const belowFork = yield* runWithHarness({
        threads: [
          makeThread(ROOT_THREAD_ID),
          forkOf({}),
          forkSideChat,
          subagentOf(SUB_THREAD_ID, OUTER_ID),
        ],
        events: [hit(SUB_THREAD_ID)],
      });
      expect(marked(belowFork.threadMap)).toEqual([ROOT_THREAD_ID, SUB_THREAD_ID].sort());

      const remote = makeThread(SUB_THREAD_ID, {
        delegatedFrom: {
          environmentId: EnvironmentId.make("environment:elsewhere"),
          threadId: ROOT_THREAD_ID,
          title: "Remote parent",
        },
      });
      const delegated = yield* runWithHarness({
        threads: [makeThread(ROOT_THREAD_ID), remote],
        events: [hit(SUB_THREAD_ID)],
      });
      expect(marked(delegated.threadMap)).toEqual([SUB_THREAD_ID]);
    }),
  );

  it.effect("an inherited fork title does not group, the fork's own title or access does", () =>
    Effect.gen(function* () {
      const fork = forkOf({
        title: "1218_ACME-123 排查 fork",
        tags: ["cn:company"],
      });
      const events = [
        makeThreadEvent("thread.created", fork),
        makeThreadEvent("thread.metadata-updated", fork, "same"),
      ];
      const initial = yield* runWithHarness({ threads: [fork], events });
      expect(initial.threadMap.get(FORK_THREAD_ID)?.tags).toEqual(["cn:company"]);
      expect(initial.groupCommands).toHaveLength(0);
      const renamed = yield* runWithHarness({
        threads: [fork],
        events: [
          ...events,
          makeThreadEvent(
            "thread.metadata-updated",
            { ...fork, title: "1218_ACME-456 核对" },
            "rename",
          ),
        ],
      });
      expect(renamed.threadMap.get(FORK_THREAD_ID)?.tags).toEqual(FIRST_HIT);
      expect(renamed.groupCommands).toHaveLength(1);
    }),
  );

  it.effect("#etech in direct web or mobile input only protects, with or without rules", () =>
    Effect.gen(function* () {
      for (const text of [
        "处理一下 #ETECH 的事",
        "#etech 开工",
        "> 引用 #etech 不算\n\n#etech",
        "```text\n例子 #etech\n```\n#EtEcH",
        "示例 `写 #etech 即可`，实际需要 #etech 开工",
      ]) {
        for (const creationSource of ["web", "mobile"] as const) {
          const message = userMessage(ROOT_THREAD_ID, text, 2, { creationSource });
          const { threadMap, dispatches } = yield* runWithHarness({
            threads: [makeThread(ROOT_THREAD_ID)],
            rules: [],
            events: [message, message],
          });
          expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["cn:company"]);
          expect(dispatches).toHaveLength(1);
        }
      }
    }),
  );

  it.effect("ignores non-standalone or quoted #etech examples", () =>
    Effect.gen(function* () {
      for (const text of [
        "#ETECHX",
        "abc#ETECH",
        "#ETECH-2 的事",
        "-#etech etech#",
        "#-ETECH",
        "见 #ETECH。",
        "> 例子 #ETECH",
        "> 示例\n#etech 续行",
        "示例 `请写 #ETECH 以加标`",
        "示例 ``请写\n#ETECH 以加标``",
        "他说“请写 #ETECH 以加标”",
        '例子 "前缀 #etech 后缀"',
        '例子 "带引号 \\" #etech 的例子"',
        '例子 "跨行\n#etech\n结束"',
        "例子 '跨行\n#etech\n结束'",
        "    #ETECH",
        "```bash\n#ETECH\n```",
        "~~~bash\n#ETECH",
        "```\n- ```\n#etech\n```",
        "- ```bash\n  #ETECH\n  ```",
        "    ```bash\n    #ETECH\n    ```",
        "<!-- 示例 #etech -->",
        "<blockquote>示例 #etech </blockquote>",
      ]) {
        const { dispatches } = yield* runWithHarness({
          threads: [makeThread(ROOT_THREAD_ID)],
          events: [userMessage(ROOT_THREAD_ID, text)],
        });
        expect(dispatches, text).toHaveLength(0);
      }
    }),
  );

  it.effect("only direct user input protects a delegated child, and only itself", () =>
    Effect.gen(function* () {
      const root = makeThread(ROOT_THREAD_ID);
      const child = childOf({});
      for (const over of [
        { createdBy: "agent", creationSource: "mcp" },
        { createdBy: "agent", creationSource: "web" },
        { createdBy: "system", creationSource: "server" },
        { creationSource: "mcp" },
        { creationSource: "provider" },
        { role: "assistant" },
        { threadId: ROOT_THREAD_ID },
        { senderThreadId: ROOT_THREAD_ID },
        {
          linkedSender: {
            environmentId: EnvironmentId.make("env-1"),
            threadId: ROOT_THREAD_ID,
            title: "source",
          },
        },
        {
          context: {
            version: 1,
            records: [],
            guest: {
              guestMessageId: GuestMessageId.make("guest-1"),
              name: "guest",
              text: "#etech",
            },
          },
        },
        { scheduledTaskId: ScheduledTaskId.make("task-1") },
        { workflowScript: true },
      ] satisfies Array<Partial<OrchestrationV2ConversationMessage>>) {
        const { dispatches } = yield* runWithHarness({
          threads: [root, child],
          events: [userMessage(SUB_THREAD_ID, "任务书 #ETECH", 1, over)],
        });
        expect(dispatches, JSON.stringify(over)).toHaveLength(0);
      }

      const { threadMap } = yield* runWithHarness({
        threads: [root, child],
        events: [userMessage(SUB_THREAD_ID, "#ETECH", 2)],
      });
      expect(threadMap.get(SUB_THREAD_ID)?.tags).toEqual(["cn:company"]);
      expect(threadMap.get(ROOT_THREAD_ID)?.tags).toBeUndefined();
    }),
  );

  it.effect("#标签 and non-company rules no longer classify anything", () =>
    Effect.gen(function* () {
      const root = makeThread(ROOT_THREAD_ID, { title: "1208_universe work 整理" });
      const worker = makeThread(FORK_THREAD_ID, { title: "1208_ABC-12 batch" });
      const { dispatches } = yield* runWithHarness({
        threads: [root, worker],
        rules: [UNIVERSE_RULE, NEUTRAL_WORK_RULE],
        events: [
          makeThreadEvent("thread.created", root),
          makeThreadEvent("thread.created", worker),
          userMessage(ROOT_THREAD_ID, "#总仓 和 #WORK"),
          makeItemEvent(ROOT_THREAD_ID, {
            ...baseTurnItem(ROOT_THREAD_ID, "item-user"),
            type: "user_message",
            messageId: MessageId.make("msg-user"),
            inputIntent: "turn_start",
            text: "#总仓 和 #WORK",
            attachments: [],
            createdBy: "user",
            creationSource: "web",
          }),
          readItem(ROOT_THREAD_ID, "item-work", ".state/demo-ops/ledger.json"),
        ],
      });
      expect(dispatches).toHaveLength(0);
    }),
  );

  it.effect("后台保护写失败一次时，归组记录在同一次写入里补上保护", () =>
    Effect.gen(function* () {
      let failures = 1;
      const root = makeThread(ROOT_THREAD_ID, { title: "1218_ACME-123 修复" });
      const { threadMap, groupCommands } = yield* runWithHarness({
        threads: [root],
        failTagWrite: (tag) => tag === "cn:company" && failures-- > 0,
        events: [makeThreadEvent("thread.created", root)],
      });
      expect(threadMap.get(ROOT_THREAD_ID)?.tags?.toSorted()).toEqual(FIRST_HIT);
      expect(groupCommands).toHaveLength(1);
    }),
  );

  it.effect("后台保护持续写不进时不会出现无保护的归组", () =>
    Effect.gen(function* () {
      const root = makeThread(ROOT_THREAD_ID, { title: "1218_ACME-123 修复" });
      const events = [
        makeThreadEvent("thread.created", root),
        readItem(ROOT_THREAD_ID, "item-retry", "work/gwh/AGENTS.md"),
      ];
      const down = yield* runWithHarness({ threads: [root], failTagWrite: () => true, events });
      expect(down.threadMap.get(ROOT_THREAD_ID)?.tags).toBeUndefined();
      expect(down.groupCommands).toHaveLength(0);

      const markerDown = yield* runWithHarness({
        threads: [root],
        failTagWrite: (tag) => tag === "cn:company",
        events,
      });
      const thread = markerDown.threadMap.get(ROOT_THREAD_ID);
      expect(thread?.group).toEqual(ETECH_GROUP);
      expect(thread?.tags).toContain("cn:company");
    }),
  );

  it.effect("thread.tags-updated invalidates the cache so lost protection is written again", () =>
    Effect.gen(function* () {
      const root = makeThread(ROOT_THREAD_ID);
      const hit = readItem(ROOT_THREAD_ID, "item-again", "work/AGENTS.md");
      const { tagCommands } = yield* runWithHarness({
        threads: [root],
        events: [hit, hit, tagsUpdated({ ...root, tags: [] }), hit],
      });
      expect(tagCommands).toEqual([
        [ROOT_THREAD_ID, "cn:company", true],
        [ROOT_THREAD_ID, "cn:company", true],
      ]);
    }),
  );
});

const pipelineInstanceId = ProviderInstanceId.make("codex");
const pipelineModel = { instanceId: pipelineInstanceId, model: "gpt-5.1-codex" };
const pipelineAdapter = {
  instanceId: pipelineInstanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: (input) =>
    Effect.succeed({
      instanceId: pipelineInstanceId,
      driver: ProviderDriverKind.make("codex"),
      providerSessionId: input.providerSessionId,
      providerSession: {
        id: input.providerSessionId,
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: pipelineInstanceId,
        status: "ready",
        cwd: input.runtimePolicy.cwd,
        model: pipelineModel.model,
        capabilities: CodexProviderCapabilities,
        createdAt: NOW,
        updatedAt: NOW,
        lastError: null,
      },
      events: Stream.never,
    } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerPipelineDatabase = SqlitePersistence.layerMemory;
const layerPipeline = Layer.mergeAll(
  layerPipelineDatabase,
  ProjectionStore.layer.pipe(
    Layer.provide(NodeCrypto.layerDigest),
    Layer.provide(layerPipelineDatabase),
  ),
  ProviderReplayHarness.layerWithRegistry(
    { name: "company-tag-pipeline" },
    ProviderAdapterRegistry.layerFromAdapters([pipelineAdapter]),
    { databaseLayer: layerPipelineDatabase, runEffectWorker: false },
  ),
);

const LEGACY_TAGS = [
  "release",
  "总仓",
  "cn:auto:总仓",
  "cn:untag:工时",
  "ETECH",
  "cn:auto-visible:etech",
  "cn:grouped:etech",
];

const createPipelineThread = (name: string, tags: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make(`thread:${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${name}`),
      threadId,
      projectId: PROJECT_ID,
      title: name,
      modelSelection: pipelineModel,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    for (const tag of tags) {
      yield* orchestrator.dispatch({
        type: "thread.tag.set",
        commandId: CommandId.make(`tag:${name}:${tag}`),
        threadId,
        tag,
        tagged: true,
      });
    }
    return threadId;
  });

const completeRun = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const runId = RunId.make(`run:done:${threadId}`);
    yield* projections.apply({
      id: EventId.make(`done:${threadId}`),
      type: "run.created",
      threadId,
      occurredAt: NOW,
      payload: {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: pipelineInstanceId,
        modelSelection: pipelineModel,
        providerThreadId: null,
        userMessageId: MessageId.make(`message:done:${threadId}`),
        rootNodeId: null,
        activeAttemptId: null,
        status: "completed",
        requestedAt: NOW,
        startedAt: NOW,
        completedAt: NOW,
        checkpointId: CheckpointId.make(`checkpoint:done:${threadId}`),
        contextHandoffId: null,
      },
    });
  });

it.layer(layerPipeline)("公司标签在真实编排链路上", (it) => {
  it.effect("通用撤标命令删不掉后台保护", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = yield* createPipelineThread("untag", ["ETECH"]);
      for (const tag of ["ETECH", "cn:company"]) {
        yield* orchestrator.dispatch({
          type: "thread.tag.set",
          commandId: CommandId.make(`untag:${tag}`),
          threadId,
          tag,
          tagged: false,
        });
      }
      expect((yield* projections.getThreadShell(threadId))?.tags).toEqual(["cn:company"]);
    }),
  );

  it.effect("分叉和分叉的分叉在创建记录里就不带旧自动分类", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      let sourceThreadId = yield* createPipelineThread("fork-source", LEGACY_TAGS);
      for (const name of ["fork-child", "fork-grandchild"]) {
        const targetThreadId = ThreadId.make(`thread:${name}`);
        yield* completeRun(sourceThreadId);
        yield* orchestrator.dispatch({
          type: "thread.fork",
          commandId: CommandId.make(`fork:${name}`),
          sourceThreadId,
          targetThreadId,
          sourcePoint: { type: "latest_stable" },
          createdBy: "user",
          creationSource: "web",
        });
        expect((yield* projections.getThreadShell(targetThreadId))?.tags).toEqual([
          "release",
          "cn:company",
        ]);
        sourceThreadId = targetThreadId;
      }
    }),
  );

  it.effect("运行中追加与委派：追加的 #etech 进入本轮策略，子会话创建时就归一", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = yield* createPipelineThread("steer", LEGACY_TAGS);
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("greet"),
        threadId,
        messageId: MessageId.make("message:greet"),
        text: "你好",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const run = (yield* projections.getThreadProjection(threadId)).runs[0]!;
      const demanded = Effect.gen(function* () {
        const { thread } = yield* projections.getThreadProjection(threadId);
        const context = yield* readEtechMcpThreadContext({
          thread,
          registeredMcpServers: { "etech-mcp": { enabled: true } },
          reader: projections,
        });
        return shouldEnableEtechMcp({
          registeredEnabled: true,
          threadOverride: undefined,
          context,
        });
      });
      expect(yield* demanded).toBe(false);
      const steer = (id: string, text: string) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(id),
          threadId,
          messageId: MessageId.make(`message:${id}`),
          text,
          attachments: [],
          dispatchMode: { type: "steer_active", targetRunId: run.id },
          createdBy: "user",
          creationSource: "web",
        });
      yield* steer("steer-etech", "#etech 继续看登录逻辑");
      expect(yield* demanded).toBe(true);
      yield* steer("steer-off", "不要用 etech-mcp 了");
      expect(yield* demanded).toBe(false);

      yield* orchestrator.dispatch({
        type: "delegated_task.request",
        createdBy: "agent",
        creationSource: "mcp",
        commandId: CommandId.make("delegate"),
        parentThreadId: threadId,
        parentRunId: run.id,
        parentNodeId: run.rootNodeId!,
        task: "Review the diff",
        modelSelection: pipelineModel,
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      const { subagents } = yield* projections.getThreadProjection(threadId);
      const child = yield* projections.getThreadShell(subagents[0]!.childThreadId!);
      expect(child?.tags).toEqual(["release", "cn:company"]);
    }),
  );
});
