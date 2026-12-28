// oxlint-disable effecttsgo/node-builtin-import -- test fixtures create temporary symlinks and mtime-stamped config files.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { it } from "@effect/vitest";
import {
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
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { type Project } from "@t3tools/contracts/project";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { describe, expect } from "vite-plus/test";

import {
  type AutoTagRule,
  extractCommandPathCandidates,
  extractTitleTagRules,
  extractTurnItemSignals,
  makeAutoTagReactorWithDeps,
  makeAutoTagsLoader,
  matchAutoTagMetadataRule,
  matchAutoTagRule,
  matchVisibleTitleRule,
  normalizeDynamicToolMcp,
  parseAutoTagsDocument,
} from "./autoTagReactor.cn.ts";
import { applyThreadTagSet } from "./companyTagGuard.cn.ts";
import * as Orchestrator from "./Orchestrator.ts";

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
  it("增删可见公司标签时服务端补后台标记，不影响普通标签和显式撤销标记", () => {
    for (const [current, tag, tagged, expected] of [
      [["ETECH"], "ETECH", false, ["cn:company"]],
      [["etech", "cn:auto:etech"], "etech", false, ["cn:auto:etech", "cn:company"]],
      [[], "ETECH", true, ["ETECH", "cn:company"]],
      [["ETECH", "cn:company"], "ETECH", true, ["ETECH", "cn:company"]],
      [[], "ETECH", false, []],
      [["demo"], "demo", false, []],
      [["ETECH", "cn:company"], "cn:company", false, ["ETECH"]],
    ] as const) {
      expect(applyThreadTagSet(current, tag, tagged)).toEqual(expected);
    }
  });

  it("公司标签只保留大类顺序，客户端不接收其标题或项目匹配条件", () => {
    const rules = [
      { tag: "eTeCh", titlePatterns: ["工时"], projectNamePatterns: ["^work$"] },
      { tag: "总仓", titlePatterns: ["^仓库"] },
    ];
    expect(extractTitleTagRules({ version: 1, rules }).rules).toEqual([
      { tag: "ETECH" },
      { tag: "总仓", titlePatterns: ["^仓库"] },
    ]);
  });

  it("visibleTitlePatterns 只读取有效正则，不下发给客户端，旧配置缺省时标题不触发可见标签", () => {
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
    expect(extractTitleTagRules(parsed!).rules).toEqual([{ tag: "ETECH" }]);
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
      expect(extractTitleTagRules(load())).toEqual({ version: 1, rules: [] });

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
      expect(extractTitleTagRules(load())).toEqual({
        version: 1,
        rules: [
          {
            tag: "WORK",
            titlePatterns: NEUTRAL_TITLE_PATTERNS,
            projectNamePatterns: ["^demo-work$"],
          },
        ],
      });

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
  const runWithHarness = (options: {
    readonly threads: ReadonlyArray<OrchestrationV2AppThread>;
    readonly rules?: ReadonlyArray<AutoTagRule>;
    readonly failGrouping?: boolean;
    readonly removeGroupAfterEvent?: number;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
    readonly runs?: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "userMessageId">>;
  }) =>
    Effect.gen(function* () {
      const threadMap = new Map(options.threads.map((t) => [t.id, { ...t }]));
      type DispatchedCommand = Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0];
      const dispatches: Array<DispatchedCommand> = [];

      const reactor = yield* makeAutoTagReactorWithDeps({
        loadDocument: () => ({ version: 1, rules: options.rules ?? [NEUTRAL_WORK_RULE] }),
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
                const current = threadMap.get(command.threadId);
                if (current !== undefined) {
                  const prevTags = current.tags ?? [];
                  threadMap.set(command.threadId, {
                    ...current,
                    tags: command.tagged
                      ? prevTags.includes(command.tag)
                        ? prevTags
                        : [...prevTags, command.tag]
                      : prevTags.filter((tag) => tag !== command.tag),
                  });
                }
              }
              return { sequence: dispatches.length, storedEvents: [] };
            }),
        },
        projections: {
          findThread: (id) => Effect.succeed(threadMap.get(id) ?? null),
          getUnarchivedThreadGroups: () =>
            Effect.succeed(
              [...threadMap.values()].flatMap((thread) =>
                thread.group && thread.archivedAt === null
                  ? [{ threadId: thread.id, group: thread.group }]
                  : [],
              ),
            ),
          getRun: (_threadId, runId) =>
            Effect.succeed(
              options.runs?.find((run) => run.id === runId) as OrchestrationV2Run | undefined,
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
      return { dispatches, threadMap };
    });

  it.effect(
    "tags thread with WORK and cn:auto:work once across streaming updates, using unique commandIds",
    () =>
      Effect.gen(function* () {
        const root = makeThread(ROOT_THREAD_ID);
        const hitItem: OrchestrationV2TurnItem = {
          ...baseTurnItem(ROOT_THREAD_ID, "item-stream"),
          status: "running",
          type: "dynamic_tool",
          toolName: "Read",
          input: { file_path: ".state/demo-ops/intake/ledger.json" },
        };
        const { dispatches, threadMap } = yield* runWithHarness({
          threads: [root],
          events: [
            makeItemEvent(ROOT_THREAD_ID, hitItem),
            makeItemEvent(ROOT_THREAD_ID, { ...hitItem, status: "completed" }),
          ],
        });

        expect(dispatches).toHaveLength(2);
        expect(
          dispatches.map((d) => (d.type === "thread.tag.set" ? [d.threadId, d.tag, d.tagged] : [])),
        ).toEqual([
          [ROOT_THREAD_ID, "WORK", true],
          [ROOT_THREAD_ID, "cn:auto:work", true],
        ]);
        expect(new Set(dispatches.map((d) => d.commandId)).size).toBe(2);
        expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["WORK", "cn:auto:work"]);
      }),
  );

  it.effect(
    "tags on thread.created and thread.metadata-updated using titlePatterns and projectNamePatterns, ignoring bad samples and legacy configs",
    () =>
      Effect.gen(function* () {
        const createdBatch = makeThread(ThreadId.make("t-created-batch"), {
          title: "1208_batch 某事",
        });
        const createdBadSample1 = makeThread(ThreadId.make("t-bad-1"), {
          title: "1208_universe work 是否拆出总仓",
        });
        const createdBadSample2 = makeThread(ThreadId.make("t-bad-2"), {
          title: "1208_universe Work Buddy 游戏平台",
        });
        const renamedThread = makeThread(ThreadId.make("t-renamed"), {
          title: "1208_ABC-12 work 某事",
        });
        const projectNamedThread = makeThread(ThreadId.make("t-proj-work"), {
          projectId: DEMO_WORK_PROJECT_ID,
          title: "普通标题",
        });

        const { dispatches, threadMap } = yield* runWithHarness({
          threads: [
            createdBatch,
            createdBadSample1,
            createdBadSample2,
            renamedThread,
            projectNamedThread,
          ],
          events: [
            makeThreadEvent("thread.created", createdBatch),
            makeThreadEvent("thread.created", createdBadSample1),
            makeThreadEvent("thread.created", createdBadSample2),
            makeThreadEvent("thread.created", { ...renamedThread, title: "未命名会话" }, "init"),
            makeThreadEvent("thread.metadata-updated", renamedThread, "rename"),
            makeThreadEvent("thread.metadata-updated", renamedThread, "rename-2"),
            makeThreadEvent("thread.created", projectNamedThread),
          ],
        });

        expect(threadMap.get(createdBatch.id)?.tags).toEqual(["WORK", "cn:auto:work"]);
        expect(threadMap.get(createdBadSample1.id)?.tags).toBeUndefined();
        expect(threadMap.get(createdBadSample2.id)?.tags).toBeUndefined();
        expect(threadMap.get(renamedThread.id)?.tags).toEqual(["WORK", "cn:auto:work"]);
        expect(threadMap.get(projectNamedThread.id)?.tags).toEqual(["WORK", "cn:auto:work"]);
        expect(dispatches).toHaveLength(6);

        // Legacy rule without titlePatterns/projectNamePatterns skips silently
        const legacyResult = yield* runWithHarness({
          threads: [createdBatch],
          rules: [{ tag: "WORK", relativePathPrefixes: ["demo-ops"] }],
          events: [makeThreadEvent("thread.created", createdBatch)],
        });
        expect(legacyResult.dispatches).toHaveLength(0);
      }),
  );

  it.effect("skips tagging when cn:untag:work or case-insensitive WORK is already present", () =>
    Effect.gen(function* () {
      const untagged = makeThread(ROOT_THREAD_ID, {
        title: "1208_batch 某事",
        tags: ["cn:untag:work"],
      });
      const alreadyTagged = makeThread(ThreadId.make("thread-manual"), {
        title: "1208_ABC-12 work 某事",
        tags: ["work"],
      });
      const { dispatches } = yield* runWithHarness({
        threads: [untagged, alreadyTagged],
        events: [
          makeThreadEvent("thread.created", untagged),
          makeThreadEvent("thread.metadata-updated", alreadyTagged),
          makeItemEvent(untagged.id, {
            ...baseTurnItem(untagged.id, "item-1"),
            type: "dynamic_tool",
            toolName: "mcp__mcp-hub__corp__tracker_read",
            input: {},
          }),
          makeItemEvent(alreadyTagged.id, {
            ...baseTurnItem(alreadyTagged.id, "item-2"),
            type: "dynamic_tool",
            toolName: "mcp__mcp-hub__corp__tracker_read",
            input: {},
          }),
        ],
      });
      expect(dispatches).toHaveLength(0);
    }),
  );

  it.effect(
    "propagates delegated child matches (both tool and title) to rootThreadId while respecting root untag, and does not propagate normal forks",
    () =>
      Effect.gen(function* () {
        const root = makeThread(ROOT_THREAD_ID);
        const subagent = makeThread(SUB_THREAD_ID, {
          title: "1208_batch 子任务",
          lineage: {
            parentThreadId: ROOT_THREAD_ID,
            relationshipToParent: "subagent",
            rootThreadId: ROOT_THREAD_ID,
          },
        });
        const forkThread = makeThread(FORK_THREAD_ID, {
          title: "1208_ABC-12 work 分支",
          lineage: {
            parentThreadId: ROOT_THREAD_ID,
            relationshipToParent: "fork",
            rootThreadId: ROOT_THREAD_ID,
          },
        });

        const subTitleResult = yield* runWithHarness({
          threads: [root, subagent],
          events: [makeThreadEvent("thread.created", subagent)],
        });
        expect(subTitleResult.threadMap.get(SUB_THREAD_ID)?.tags).toEqual(["WORK", "cn:auto:work"]);
        expect(subTitleResult.threadMap.get(ROOT_THREAD_ID)?.tags).toEqual([
          "WORK",
          "cn:auto:work",
        ]);

        const untaggedRoot = makeThread(ROOT_THREAD_ID, { tags: ["cn:untag:work"] });
        const sideChat = makeThread(SUB_THREAD_ID, {
          lineage: {
            parentThreadId: ROOT_THREAD_ID,
            relationshipToParent: "fork",
            rootThreadId: ROOT_THREAD_ID,
            sideChat: true,
          },
        });
        const sideChatResult = yield* runWithHarness({
          threads: [untaggedRoot, sideChat],
          events: [
            makeItemEvent(SUB_THREAD_ID, {
              ...baseTurnItem(SUB_THREAD_ID, "item-side"),
              type: "dynamic_tool",
              toolName: "mcp__mcp-hub__corp__tracker_read",
              input: {},
            }),
          ],
        });
        expect(sideChatResult.threadMap.get(SUB_THREAD_ID)?.tags).toEqual(["WORK", "cn:auto:work"]);
        expect(sideChatResult.threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["cn:untag:work"]);

        const forkResult = yield* runWithHarness({
          threads: [root, forkThread],
          events: [makeThreadEvent("thread.created", forkThread)],
        });
        expect(forkResult.threadMap.get(FORK_THREAD_ID)?.tags).toEqual(["WORK", "cn:auto:work"]);
        expect(forkResult.threadMap.get(ROOT_THREAD_ID)?.tags).toBeUndefined();
      }),
  );

  it.effect(
    "invalidates per-thread cache on thread.tags-updated so clearing untag lets tagging run again",
    () =>
      Effect.gen(function* () {
        const root = makeThread(ROOT_THREAD_ID, { tags: ["cn:untag:work"] });
        const hit = makeItemEvent(ROOT_THREAD_ID, {
          ...baseTurnItem(ROOT_THREAD_ID, "item-retag"),
          type: "command_execution",
          input: "python3 -B demo-ops/acme/tools/intake_cli.py",
        });
        const { dispatches, threadMap } = yield* runWithHarness({
          threads: [root],
          events: [
            hit,
            {
              id: EventId.make("evt-tags"),
              threadId: ROOT_THREAD_ID,
              occurredAt: NOW,
              type: "thread.tags-updated",
              payload: { ...root, tags: [] },
            },
            hit,
          ],
        });
        expect(dispatches).toHaveLength(2);
        expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["WORK", "cn:auto:work"]);
      }),
  );
  describe("delegated child tag inheritance and #tag", () => {
    const ETECH_RULE: AutoTagRule = {
      tag: "ETECH",
      projectRoots: [UNIVERSE_ROOT],
      relativePathPrefixes: ["work"],
      visibleRelativePathPrefixes: ["work/gwh"],
      titlePatterns: ["^\\d{4}_(?:gwh|etech)(?![A-Za-z0-9-])"],
      projectNamePatterns: ["^demo-work$"],
    };
    const UNIVERSE_RULE: AutoTagRule = { tag: "总仓", titlePatterns: ["^\\d{4}_universe"] };
    const RULES = [ETECH_RULE, UNIVERSE_RULE];

    const childOf = (over: Partial<OrchestrationV2AppThread>) =>
      makeThread(SUB_THREAD_ID, {
        lineage: {
          parentThreadId: ROOT_THREAD_ID,
          relationshipToParent: "subagent",
          rootThreadId: ROOT_THREAD_ID,
        },
        ...over,
      });

    const tagCommands = (
      dispatches: ReadonlyArray<Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0]>,
    ) =>
      dispatches.flatMap((d) =>
        d.type === "thread.tag.set" ? [[d.threadId, d.tag, d.tagged] as const] : [],
      );

    it.effect(
      "T1/T2 child drops an inherited ETECH (auto or manual) and keeps a hidden cn:company",
      () =>
        Effect.gen(function* () {
          for (const parentTags of [["ETECH", "cn:auto:etech"], ["ETECH"]]) {
            const root = makeThread(ROOT_THREAD_ID, { tags: parentTags });
            const child = childOf({ tags: [...parentTags] });
            const { threadMap } = yield* runWithHarness({
              threads: [root, child],
              rules: RULES,
              events: [makeThreadEvent("thread.created", child)],
            });
            expect(threadMap.get(SUB_THREAD_ID)?.tags).toEqual(["cn:company"]);
            expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(parentTags);
          }
        }),
    );

    it.effect("T3 child of a cn:company-only parent keeps cn:company without ETECH", () =>
      Effect.gen(function* () {
        const root = makeThread(ROOT_THREAD_ID, { tags: ["cn:company"] });
        const child = childOf({ tags: ["cn:company"] });
        const { dispatches, threadMap } = yield* runWithHarness({
          threads: [root, child],
          rules: RULES,
          events: [makeThreadEvent("thread.created", child)],
        });
        expect(threadMap.get(SUB_THREAD_ID)?.tags).toEqual(["cn:company"]);
        expect(dispatches).toHaveLength(0);
      }),
    );

    it.effect(
      "T4 child reads company paths: itself shows ETECH, the root keeps only cn:company",
      () =>
        Effect.gen(function* () {
          const root = makeThread(ROOT_THREAD_ID, { tags: ["cn:untag:etech"] });
          const child = childOf({ tags: ["cn:untag:etech"] });
          const { threadMap } = yield* runWithHarness({
            threads: [root, child],
            rules: RULES,
            events: [
              makeThreadEvent("thread.created", child),
              makeItemEvent(SUB_THREAD_ID, {
                ...baseTurnItem(SUB_THREAD_ID, "item-gwh"),
                type: "dynamic_tool",
                toolName: "Read",
                input: { file_path: "work/gwh/AGENTS.md" },
              }),
            ],
          });
          expect(threadMap.get(SUB_THREAD_ID)?.tags).toEqual([
            "cn:company",
            "cn:auto-visible:etech",
            "ETECH",
          ]);
          expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["cn:untag:etech", "cn:company"]);
        }),
    );

    it.effect("T5 child drops auto tags with their markers but keeps manual tags", () =>
      Effect.gen(function* () {
        const inherited = ["总仓", "cn:auto:总仓", "bug"];
        const root = makeThread(ROOT_THREAD_ID, { tags: inherited });
        const child = childOf({ tags: [...inherited] });
        const { threadMap } = yield* runWithHarness({
          threads: [root, child],
          rules: RULES,
          events: [makeThreadEvent("thread.created", child)],
        });
        expect(threadMap.get(SUB_THREAD_ID)?.tags).toEqual(["bug"]);
      }),
    );

    it.effect("T6 child title rules still apply after the inherited ETECH is removed", () =>
      Effect.gen(function* () {
        const root = makeThread(ROOT_THREAD_ID, { tags: ["ETECH", "cn:auto:etech"] });
        const child = childOf({ title: "1211_gwh 修复", tags: ["ETECH", "cn:auto:etech"] });
        const { threadMap } = yield* runWithHarness({
          threads: [root, child],
          rules: RULES,
          events: [makeThreadEvent("thread.created", child)],
        });
        expect(threadMap.get(SUB_THREAD_ID)?.tags).toEqual(["cn:company"]);
      }),
    );

    it.effect("T7 adds cn:company before removing the inherited ETECH", () =>
      Effect.gen(function* () {
        const root = makeThread(ROOT_THREAD_ID, { tags: ["ETECH", "cn:auto:etech"] });
        const child = childOf({ tags: ["ETECH", "cn:auto:etech", "cn:untag:work"] });
        const { dispatches } = yield* runWithHarness({
          threads: [root, child],
          rules: RULES,
          events: [makeThreadEvent("thread.created", child)],
        });
        const commands = tagCommands(dispatches).map(([, tag, tagged]) => [tag, tagged]);
        expect(commands[0]).toEqual(["cn:company", true]);
        expect(commands.slice(1)).toEqual([
          ["ETECH", false],
          ["cn:auto:etech", false],
          ["cn:untag:work", false],
        ]);
      }),
    );

    it.effect("T8 new forks inherit hidden company protection and keep unrelated tags", () =>
      Effect.gen(function* () {
        const tags = ["ETECH", "cn:auto:etech", "cn:untag:work", "总仓", "cn:auto:总仓"];
        const root = makeThread(ROOT_THREAD_ID, { tags: [...tags] });
        const fork = makeThread(FORK_THREAD_ID, {
          tags: [...tags],
          lineage: {
            parentThreadId: ROOT_THREAD_ID,
            relationshipToParent: "fork",
            rootThreadId: ROOT_THREAD_ID,
          },
        });
        const { dispatches, threadMap } = yield* runWithHarness({
          threads: [root, fork],
          rules: RULES,
          events: [
            makeThreadEvent("thread.created", root),
            makeThreadEvent("thread.created", fork),
          ],
        });
        expect(tagCommands(dispatches)[0]).toEqual([FORK_THREAD_ID, "cn:company", true]);
        expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(tags);
        expect(threadMap.get(FORK_THREAD_ID)?.tags).toEqual([
          "cn:untag:work",
          "总仓",
          "cn:auto:总仓",
          "cn:company",
        ]);
      }),
    );

    const userMessage = (
      threadId: ThreadId,
      text: string,
      n = 1,
      over: Partial<OrchestrationV2ConversationMessage> = {},
    ) => {
      const runId = RunId.make(`run-${threadId}-${n}`);
      const messageId = MessageId.make(`msg-${threadId}-${n}`);
      const message: OrchestrationV2DomainEvent = {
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
      return {
        run: { id: runId, ordinal: n, userMessageId: messageId },
        message,
        events: [
          message,
          makeItemEvent(threadId, {
            ...baseTurnItem(threadId, `item-${threadId}-${n}`),
            runId,
            type: "user_message",
            messageId,
            inputIntent: "turn_start",
            text,
            attachments: [],
            createdBy: message.payload.createdBy,
            creationSource: message.payload.creationSource,
          }),
        ],
      };
    };

    it.effect("T9 #ETECH or #etech in the first message tags ETECH without an auto marker", () =>
      Effect.gen(function* () {
        for (const text of [
          "处理一下 #ETECH 的事",
          "#etech 开工",
          "> 引用 #etech 不算\n\n#etech",
          "```text\n例子 #etech\n```\n#EtEcH",
          "示例 `写 #etech 即可`，实际需要 #etech 开工",
        ]) {
          const root = makeThread(ROOT_THREAD_ID);
          const message = userMessage(ROOT_THREAD_ID, text);
          const { dispatches, threadMap } = yield* runWithHarness({
            threads: [root],
            rules: RULES,
            runs: [message.run],
            events: message.events,
          });
          expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["cn:company", "ETECH"]);
          expect(dispatches).toHaveLength(2);
        }
      }),
    );

    it.effect("T10 ignores non-standalone or quoted #etech examples", () =>
      Effect.gen(function* () {
        for (const text of [
          "#ETECHX",
          "abc#ETECH",
          "#ETECH-2 的事",
          "-#etech etech#",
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
          const message = userMessage(ROOT_THREAD_ID, text);
          const { dispatches } = yield* runWithHarness({
            threads: [makeThread(ROOT_THREAD_ID)],
            rules: RULES,
            runs: [message.run],
            events: message.events,
          });
          expect(dispatches, text).toHaveLength(0);
        }
      }),
    );

    it.effect("T11 #-ETECH never adds or removes ETECH", () =>
      Effect.gen(function* () {
        const tagged = makeThread(ROOT_THREAD_ID, { tags: ["ETECH"] });
        const taggedMessage = userMessage(ROOT_THREAD_ID, "#-ETECH");
        const withTag = yield* runWithHarness({
          threads: [tagged],
          rules: RULES,
          runs: [taggedMessage.run],
          events: taggedMessage.events,
        });
        expect(withTag.dispatches).toHaveLength(0);
        expect(withTag.threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["ETECH"]);

        const plain = makeThread(ROOT_THREAD_ID);
        const plainMessage = userMessage(ROOT_THREAD_ID, "#-ETECH");
        const withoutTag = yield* runWithHarness({
          threads: [plain],
          rules: RULES,
          runs: [plainMessage.run],
          events: plainMessage.events,
        });
        expect(withoutTag.dispatches).toHaveLength(0);
      }),
    );

    it.effect("T12 tags later web and mobile input with no rules or dispatched turn item", () =>
      Effect.gen(function* () {
        const first = userMessage(ROOT_THREAD_ID, "普通任务");
        for (const creationSource of ["web", "mobile"] as const) {
          const second = userMessage(ROOT_THREAD_ID, "后来说\n#eTeCh\n", 2, { creationSource });
          const { threadMap } = yield* runWithHarness({
            threads: [makeThread(ROOT_THREAD_ID)],
            rules: [],
            events: [first.message, second.message],
          });
          expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["cn:company", "ETECH"]);
        }
      }),
    );

    it.effect("T13 promotes legacy automatic ETECH and permits explicit re-add after removal", () =>
      Effect.gen(function* () {
        for (const tags of [
          ["ETECH", "cn:auto:etech"],
          ["cn:untag:etech", "cn:company"],
        ]) {
          const root = makeThread(ROOT_THREAD_ID, { tags });
          const message = userMessage(ROOT_THREAD_ID, "#ETECH");
          const { threadMap, dispatches } = yield* runWithHarness({
            threads: [root],
            rules: RULES,
            runs: [message.run],
            events: message.events,
          });
          expect(threadMap.get(ROOT_THREAD_ID)?.tags).toHaveLength(2);
          expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(
            expect.arrayContaining(["ETECH", "cn:company"]),
          );
          if (tags.includes("cn:auto:etech")) {
            expect(tagCommands(dispatches)[0]).toEqual([ROOT_THREAD_ID, "cn:company", true]);
          }
        }
      }),
    );

    it.effect("an update of the same message does not re-add a removed ETECH", () =>
      Effect.gen(function* () {
        const first = userMessage(ROOT_THREAD_ID, "#ETECH");
        const second = userMessage(ROOT_THREAD_ID, "#etech", 2);
        const root = makeThread(ROOT_THREAD_ID);
        const removal: OrchestrationV2DomainEvent = {
          id: EventId.make("evt-explicit-tag-removal"),
          threadId: ROOT_THREAD_ID,
          occurredAt: NOW,
          type: "thread.tags-updated",
          payload: { ...root, tags: ["cn:company"] },
        };
        const { dispatches, threadMap } = yield* runWithHarness({
          threads: [root],
          rules: [],
          events: [...first.events, removal, first.message, second.message],
        });
        expect(tagCommands(dispatches)).toEqual([
          [ROOT_THREAD_ID, "cn:company", true],
          [ROOT_THREAD_ID, "ETECH", true],
          [ROOT_THREAD_ID, "ETECH", true],
        ]);
        expect(dispatches.at(-1)?.commandId).toContain(second.message.payload.id);
        expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["cn:company", "ETECH"]);
      }),
    );

    it.effect("T14 only direct user input can tag a delegated child, and only itself", () =>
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
          const message = userMessage(SUB_THREAD_ID, "任务书 #ETECH", 1, over);
          const { dispatches } = yield* runWithHarness({
            threads: [root, child],
            rules: RULES,
            runs: [message.run],
            events: [makeThreadEvent("thread.created", child), ...message.events],
          });
          expect(dispatches, JSON.stringify(over)).toHaveLength(0);
        }

        const direct = userMessage(SUB_THREAD_ID, "#ETECH", 2);
        const { threadMap } = yield* runWithHarness({
          threads: [root, child],
          rules: RULES,
          runs: [direct.run],
          events: direct.events,
        });
        expect(threadMap.get(SUB_THREAD_ID)?.tags).toEqual(["cn:company", "ETECH"]);
        expect(threadMap.get(ROOT_THREAD_ID)?.tags).toBeUndefined();
      }),
    );

    it.effect("company title and project rules set only hidden protection", () =>
      Effect.gen(function* () {
        const root = makeThread(ROOT_THREAD_ID);
        const titledChild = childOf({ title: "1211_gwh 修复" });
        const projectThread = makeThread(FORK_THREAD_ID, { projectId: DEMO_WORK_PROJECT_ID });
        const { threadMap } = yield* runWithHarness({
          threads: [root, titledChild, projectThread],
          rules: RULES,
          events: [
            makeThreadEvent("thread.metadata-updated", titledChild),
            makeThreadEvent("thread.created", projectThread),
          ],
        });
        for (const id of [ROOT_THREAD_ID, SUB_THREAD_ID, FORK_THREAD_ID]) {
          expect(threadMap.get(id)?.tags).toEqual(["cn:company"]);
        }
      }),
    );

    describe("automatic visible ETECH", () => {
      const VISIBLE_RULE: AutoTagRule = {
        ...ETECH_RULE,
        commandPatterns: ["ssh etech-141-win"],
        visibleTitlePatterns: ["(?<![a-z0-9])ACME-\\d+(?![a-z0-9])"],
      };
      const AUTO_VISIBLE = ["cn:company", "cn:auto-visible:etech", "ETECH"];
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

      it.effect("a visibleTitlePatterns title shows ETECH with the auto marker", () =>
        Effect.gen(function* () {
          const root = makeThread(ROOT_THREAD_ID, { title: "1218_ACME-123 修复" });
          const { threadMap } = yield* runWithHarness({
            threads: [root],
            rules: [VISIBLE_RULE],
            events: [makeThreadEvent("thread.created", root)],
          });
          expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(AUTO_VISIBLE);
          expect(threadMap.get(ROOT_THREAD_ID)?.group).toEqual({ id: "etech", name: "ETECH" });
        }),
      );

      it.effect("joins the current ETECH location only on the first automatic tag", () =>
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
          const existing = makeThread(ThreadId.make("grouped"), {
            title: root.title,
            group: { id: "own", name: "Own group" },
          });
          const { threadMap, dispatches } = yield* runWithHarness({
            threads: [root, other, existing],
            rules: [VISIBLE_RULE],
            events: [
              makeThreadEvent("thread.created", root),
              makeThreadEvent("thread.created", existing),
              makeThreadEvent("thread.metadata-updated", root, "later"),
            ],
            removeGroupAfterEvent: 0,
          });
          expect(dispatches.filter((command) => command.type === "thread.group.set")).toEqual([
            expect.objectContaining({ threadId: root.id, group: target, expectedGroup: null }),
          ]);
          expect(threadMap.get(existing.id)?.group).toEqual(existing.group);
          const moved = threadMap.get(root.id)!;
          expect(moved.group).toBeNull();
          const restarted = yield* runWithHarness({
            threads: [moved, other],
            rules: [VISIBLE_RULE],
            events: [makeThreadEvent("thread.metadata-updated", moved, "after-restart")],
          });
          expect(restarted.dispatches).toEqual([]);
          expect(restarted.threadMap.get(root.id)?.group).toBeNull();
        }),
      );

      it.effect("keeps automatic tags when grouping fails and skips linked children", () =>
        Effect.gen(function* () {
          const root = makeThread(ROOT_THREAD_ID, { title: "ACME-123" });
          const child = makeThread(SUB_THREAD_ID, {
            title: root.title,
            tags: ["cn:research:fixture"],
          });
          const result = yield* runWithHarness({
            threads: [root, child],
            rules: [VISIBLE_RULE],
            failGrouping: true,
            events: [
              makeThreadEvent("thread.created", root),
              makeThreadEvent("thread.created", child),
            ],
          });
          expect(result.threadMap.get(root.id)?.tags).toEqual(AUTO_VISIBLE);
          expect(result.threadMap.get(child.id)?.tags).toEqual(
            expect.arrayContaining(AUTO_VISIBLE),
          );
          expect(
            result.dispatches.filter((command) => command.type === "thread.group.set"),
          ).toEqual([expect.objectContaining({ threadId: root.id })]);
        }),
      );

      it.effect(
        "broad titlePatterns or an old config without visibleTitlePatterns stay hidden",
        () =>
          Effect.gen(function* () {
            const root = makeThread(ROOT_THREAD_ID, { title: "1211_gwh 修复" });
            const ticket = makeThread(FORK_THREAD_ID, { title: "1218_ACME-123 修复" });
            const { threadMap } = yield* runWithHarness({
              threads: [root, ticket],
              rules: [VISIBLE_RULE],
              events: [makeThreadEvent("thread.created", root)],
            });
            expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["cn:company"]);

            const old = yield* runWithHarness({
              threads: [ticket],
              rules: [ETECH_RULE],
              events: [makeThreadEvent("thread.created", ticket)],
            });
            expect(old.threadMap.get(FORK_THREAD_ID)?.tags).toBeUndefined();
          }),
      );

      it.effect("existing cn:company protection does not block a later visible tag", () =>
        Effect.gen(function* () {
          const root = makeThread(ROOT_THREAD_ID, { title: "1211_gwh 修复", tags: ["cn:company"] });
          const renamed = { ...root, title: "1211_gwh ACME-9" };
          const { threadMap } = yield* runWithHarness({
            threads: [root],
            rules: [VISIBLE_RULE],
            events: [
              makeThreadEvent("thread.created", root),
              makeThreadEvent("thread.metadata-updated", renamed, "rename"),
              readItem(ROOT_THREAD_ID, "item-after", "work/gwh/AGENTS.md"),
            ],
          });
          expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(AUTO_VISIBLE);
        }),
      );

      it.effect("real company path, command and tool access show ETECH", () =>
        Effect.gen(function* () {
          const { threadMap } = yield* runWithHarness({
            threads: [makeThread(ROOT_THREAD_ID), makeThread(FORK_THREAD_ID)],
            rules: [VISIBLE_RULE],
            events: [
              readItem(ROOT_THREAD_ID, "item-path", "work/gwh/AGENTS.md"),
              commandItem(FORK_THREAD_ID, "item-ssh", "ssh etech-141-win hostname"),
            ],
          });
          expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(AUTO_VISIBLE);
          expect(threadMap.get(FORK_THREAD_ID)?.tags).toEqual(AUTO_VISIBLE);
        }),
      );

      it.effect("工具说明、搜索词和打印命令只保留保护，访问业务文件后才打标", () =>
        Effect.gen(function* () {
          const { threadMap } = yield* runWithHarness({
            threads: [makeThread(ROOT_THREAD_ID), makeThread(FORK_THREAD_ID)],
            rules: [VISIBLE_RULE],
            events: [
              readItem(ROOT_THREAD_ID, "doc", "work/AGENTS.md"),
              commandItem(ROOT_THREAD_ID, "literal", "echo ssh etech-141-win"),
              commandItem(ROOT_THREAD_ID, "search", "rg -n 'work/gwh/config' README.md"),
              commandItem(ROOT_THREAD_ID, "glob", "rg -g '*.md' 'work/gwh/config' ."),
              commandItem(ROOT_THREAD_ID, "git", "git grep 'work/gwh/config'"),
              commandItem(ROOT_THREAD_ID, "commit", "git commit -m 'work/gwh/config'"),
              commandItem(FORK_THREAD_ID, "query", "rg -n query 'work/gwh/config'"),
            ],
          });
          expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["cn:company"]);
          expect(threadMap.get(FORK_THREAD_ID)?.tags).toEqual(AUTO_VISIBLE);
        }),
      );

      it.effect("quoted or searched command literals and personal paths never show ETECH", () =>
        Effect.gen(function* () {
          const { dispatches } = yield* runWithHarness({
            threads: [makeThread(ROOT_THREAD_ID)],
            rules: [VISIBLE_RULE],
            events: [
              commandItem(ROOT_THREAD_ID, "item-commit", 'git commit -m "ssh etech-141-win"'),
              commandItem(ROOT_THREAD_ID, "item-grep", "rg 'ssh etech-141-win' notes.md"),
              commandItem(ROOT_THREAD_ID, "item-comment", "ls # ssh etech-141-win"),
              commandItem(ROOT_THREAD_ID, "item-heredoc", "cat <<'EOF'\nssh etech-141-win\nEOF"),
              readItem(ROOT_THREAD_ID, "item-personal", "wiki/个人/notes.md"),
            ],
          });
          expect(dispatches).toHaveLength(0);
        }),
      );

      it.effect("cn:untag:etech wins over title and access hits but keeps cn:company", () =>
        Effect.gen(function* () {
          const root = makeThread(ROOT_THREAD_ID, {
            title: "1218_ACME-123 修复",
            tags: ["cn:untag:etech"],
          });
          const { threadMap } = yield* runWithHarness({
            threads: [root],
            rules: [VISIBLE_RULE],
            events: [
              makeThreadEvent("thread.created", root),
              readItem(ROOT_THREAD_ID, "item-path", "work/gwh/AGENTS.md"),
            ],
          });
          expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["cn:untag:etech", "cn:company"]);
        }),
      );

      it.effect("a manual or legacy ETECH is left alone and never gets the auto marker", () =>
        Effect.gen(function* () {
          for (const tags of [["ETECH"], ["ETECH", "cn:auto:etech"]]) {
            const { threadMap, dispatches } = yield* runWithHarness({
              threads: [makeThread(ROOT_THREAD_ID, { tags: [...tags, "cn:company"] })],
              rules: [VISIBLE_RULE],
              events: [readItem(ROOT_THREAD_ID, "item-path", "work/gwh/AGENTS.md")],
            });
            expect(dispatches).toHaveLength(0);
            expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual([...tags, "cn:company"]);
          }
        }),
      );

      it.effect("delegated child evidence or title shows ETECH on the child, not the root", () =>
        Effect.gen(function* () {
          const root = makeThread(ROOT_THREAD_ID);
          const child = childOf({ title: "1218_ACME-123 修复" });
          const { threadMap } = yield* runWithHarness({
            threads: [root, child],
            rules: [VISIBLE_RULE],
            events: [
              makeThreadEvent("thread.created", child),
              readItem(SUB_THREAD_ID, "item-path", "work/gwh/AGENTS.md"),
            ],
          });
          expect(threadMap.get(SUB_THREAD_ID)?.tags).toEqual(AUTO_VISIBLE);
          expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["cn:company"]);
        }),
      );

      it.effect("a fork and a delegated child drop the auto-visible tag with its marker", () =>
        Effect.gen(function* () {
          const inherited = ["ETECH", "cn:auto-visible:etech", "cn:company"];
          const fork = makeThread(FORK_THREAD_ID, {
            title: "1218_ACME-123 修复 fork",
            tags: inherited,
            lineage: {
              parentThreadId: ROOT_THREAD_ID,
              relationshipToParent: "fork",
              rootThreadId: FORK_THREAD_ID,
            },
          });
          const child = childOf({ tags: inherited });
          const { threadMap } = yield* runWithHarness({
            threads: [fork, child],
            rules: [VISIBLE_RULE],
            events: [
              makeThreadEvent("thread.created", fork),
              makeThreadEvent("thread.created", child),
            ],
          });
          expect(threadMap.get(FORK_THREAD_ID)?.tags).toEqual(["cn:company"]);
          expect(threadMap.get(SUB_THREAD_ID)?.tags).toEqual(["cn:company"]);
        }),
      );

      it.effect("已撤标的父标题不让分叉重新打标，分叉自己改名后可打标", () =>
        Effect.gen(function* () {
          const fork = makeThread(FORK_THREAD_ID, {
            title: "1218_ACME-123 排查 fork",
            tags: ["cn:company", "cn:untag:etech"],
            lineage: {
              parentThreadId: ROOT_THREAD_ID,
              relationshipToParent: "fork",
              rootThreadId: FORK_THREAD_ID,
            },
          });
          const events = [
            makeThreadEvent("thread.created", fork),
            makeThreadEvent("thread.metadata-updated", fork, "same"),
          ];
          const initial = yield* runWithHarness({ threads: [fork], rules: [VISIBLE_RULE], events });
          expect(initial.threadMap.get(FORK_THREAD_ID)?.tags).toEqual(["cn:company"]);
          const renamed = yield* runWithHarness({
            threads: [fork],
            rules: [VISIBLE_RULE],
            events: [
              ...events,
              makeThreadEvent(
                "thread.metadata-updated",
                { ...fork, title: "1218_ACME-456 核对" },
                "rename",
              ),
            ],
          });
          expect(renamed.threadMap.get(FORK_THREAD_ID)?.tags).toEqual(AUTO_VISIBLE);
        }),
      );

      it.effect("an explicit #etech promotes the auto tag to a manual one", () =>
        Effect.gen(function* () {
          const message = userMessage(ROOT_THREAD_ID, "#etech");
          const { threadMap } = yield* runWithHarness({
            threads: [makeThread(ROOT_THREAD_ID, { tags: AUTO_VISIBLE })],
            rules: [VISIBLE_RULE],
            events: [message.message],
          });
          expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["cn:company", "ETECH"]);
        }),
      );

      it.effect("clearing the removal record lets a later hit show ETECH again", () =>
        Effect.gen(function* () {
          const root = makeThread(ROOT_THREAD_ID, { tags: ["cn:untag:etech", "cn:company"] });
          const cleared = { ...root, tags: ["cn:company"] };
          const { threadMap } = yield* runWithHarness({
            threads: [root],
            rules: [VISIBLE_RULE],
            events: [
              readItem(ROOT_THREAD_ID, "item-1", "work/gwh/AGENTS.md"),
              {
                id: EventId.make("evt-clear-untag"),
                threadId: ROOT_THREAD_ID,
                occurredAt: NOW,
                type: "thread.tags-updated",
                payload: cleared,
              },
              readItem(ROOT_THREAD_ID, "item-2", "work/gwh/AGENTS.md"),
            ],
          });
          expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(AUTO_VISIBLE);
        }),
      );
    });

    it.effect("T15 #总仓 tags the thread and an unknown #tag is ignored", () =>
      Effect.gen(function* () {
        const root = makeThread(ROOT_THREAD_ID);
        const message = userMessage(ROOT_THREAD_ID, "#不存在 和 #总仓");
        const hit = yield* runWithHarness({
          threads: [root],
          rules: RULES,
          runs: [message.run],
          events: message.events,
        });
        expect(hit.threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["总仓"]);

        const other = userMessage(ROOT_THREAD_ID, "只有 #不存在");
        const miss = yield* runWithHarness({
          threads: [makeThread(ROOT_THREAD_ID)],
          rules: RULES,
          runs: [other.run],
          events: other.events,
        });
        expect(miss.dispatches).toHaveLength(0);
      }),
    );
  });
});
