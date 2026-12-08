// @effect-diagnostics nodeBuiltinImport:off - test fixtures create temporary symlinks and mtime-stamped config files.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { it } from "@effect/vitest";
import {
  EventId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
  type Project,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { describe, expect } from "vite-plus/test";

import * as ProjectService from "../project/ProjectService.ts";
import {
  type AutoTagRule,
  extractCommandPathCandidates,
  extractTitleTagRules,
  extractTurnItemSignals,
  makeAutoTagReactorWithDeps,
  makeAutoTagsLoader,
  matchAutoTagMetadataRule,
  matchAutoTagRule,
  normalizeDynamicToolMcp,
  parseAutoTagsDocument,
} from "./autoTagReactor.cn.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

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

const NEUTRAL_ETECH_RULE: AutoTagRule = {
  tag: "ETECH",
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
    creationSource: "app",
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
      matchAutoTagRule(NEUTRAL_ETECH_RULE, signals, {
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
      matchAutoTagRule(NEUTRAL_ETECH_RULE, signals, {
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
        matchAutoTagRule(NEUTRAL_ETECH_RULE, signals, {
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
      matchAutoTagRule(NEUTRAL_ETECH_RULE, signals, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: WORKTREE_ROOT,
      }),
    ).toBe(true);
    expect(
      matchAutoTagRule(NEUTRAL_ETECH_RULE, signals, {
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
      matchAutoTagRule(NEUTRAL_ETECH_RULE, claudeRead, {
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
      matchAutoTagRule(NEUTRAL_ETECH_RULE, bodyMentionOnly, {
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
      matchAutoTagRule(NEUTRAL_ETECH_RULE, fileChange, {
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
      matchAutoTagRule(NEUTRAL_ETECH_RULE, searchPreviewOnly, {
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
      matchAutoTagRule(NEUTRAL_ETECH_RULE, searchResultHit, {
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
      matchAutoTagRule(NEUTRAL_ETECH_RULE, corpMcp, {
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
      matchAutoTagRule(NEUTRAL_ETECH_RULE, personalMcp, {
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
        matchAutoTagRule(NEUTRAL_ETECH_RULE, signals, {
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
        matchAutoTagMetadataRule(NEUTRAL_ETECH_RULE, { title, projectTitle: "universe" }),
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
        matchAutoTagMetadataRule(NEUTRAL_ETECH_RULE, { title, projectTitle: "universe" }),
        title,
      ).toBe(false);
    }

    expect(
      matchAutoTagMetadataRule(NEUTRAL_ETECH_RULE, {
        title: "日常排查",
        projectTitle: "demo-work",
      }),
    ).toBe(true);
    expect(
      matchAutoTagMetadataRule(NEUTRAL_ETECH_RULE, {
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
          rules: [{ tag: "ETECH", relativePathPrefixes: ["demo-ops"] }],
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
            ...NEUTRAL_ETECH_RULE,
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
            tag: "ETECH",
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
        tag: "ETECH",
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
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) =>
    Effect.gen(function* () {
      const threadMap = new Map(options.threads.map((t) => [t.id, { ...t }]));
      type DispatchedCommand = Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0];
      const dispatches: Array<DispatchedCommand> = [];

      const reactor = yield* makeAutoTagReactorWithDeps({
        loadDocument: () => ({ version: 1, rules: options.rules ?? [NEUTRAL_ETECH_RULE] }),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeCrypto.layer,
            Layer.mock(Orchestrator.OrchestratorV2)({
              streamDomainEvents: Stream.empty,
              dispatch: (command) =>
                Effect.sync(() => {
                  dispatches.push(command);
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
                  return { sequence: dispatches.length };
                }) as never,
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              findThread: (id) => Effect.succeed(threadMap.get(id) ?? null),
            }),
            Layer.mock(ProjectService.ProjectService)({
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
            }),
          ),
        ),
      );

      for (const event of options.events) {
        yield* reactor.handle(event);
      }
      return { dispatches, threadMap };
    });

  it.effect(
    "tags thread with ETECH and cn:auto:etech once across streaming updates, using unique commandIds",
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
          [ROOT_THREAD_ID, "ETECH", true],
          [ROOT_THREAD_ID, "cn:auto:etech", true],
        ]);
        expect(new Set(dispatches.map((d) => d.commandId)).size).toBe(2);
        expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["ETECH", "cn:auto:etech"]);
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

        expect(threadMap.get(createdBatch.id)?.tags).toEqual(["ETECH", "cn:auto:etech"]);
        expect(threadMap.get(createdBadSample1.id)?.tags).toBeUndefined();
        expect(threadMap.get(createdBadSample2.id)?.tags).toBeUndefined();
        expect(threadMap.get(renamedThread.id)?.tags).toEqual(["ETECH", "cn:auto:etech"]);
        expect(threadMap.get(projectNamedThread.id)?.tags).toEqual(["ETECH", "cn:auto:etech"]);
        expect(dispatches).toHaveLength(6);

        // Legacy rule without titlePatterns/projectNamePatterns skips silently
        const legacyResult = yield* runWithHarness({
          threads: [createdBatch],
          rules: [{ tag: "ETECH", relativePathPrefixes: ["demo-ops"] }],
          events: [makeThreadEvent("thread.created", createdBatch)],
        });
        expect(legacyResult.dispatches).toHaveLength(0);
      }),
  );

  it.effect("skips tagging when cn:untag:etech or case-insensitive ETECH is already present", () =>
    Effect.gen(function* () {
      const untagged = makeThread(ROOT_THREAD_ID, {
        title: "1208_batch 某事",
        tags: ["cn:untag:etech"],
      });
      const alreadyTagged = makeThread(ThreadId.make("thread-manual"), {
        title: "1208_ABC-12 work 某事",
        tags: ["etech"],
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
        expect(subTitleResult.threadMap.get(SUB_THREAD_ID)?.tags).toEqual([
          "ETECH",
          "cn:auto:etech",
        ]);
        expect(subTitleResult.threadMap.get(ROOT_THREAD_ID)?.tags).toEqual([
          "ETECH",
          "cn:auto:etech",
        ]);

        const untaggedRoot = makeThread(ROOT_THREAD_ID, { tags: ["cn:untag:etech"] });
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
        expect(sideChatResult.threadMap.get(SUB_THREAD_ID)?.tags).toEqual([
          "ETECH",
          "cn:auto:etech",
        ]);
        expect(sideChatResult.threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["cn:untag:etech"]);

        const forkResult = yield* runWithHarness({
          threads: [root, forkThread],
          events: [makeThreadEvent("thread.created", forkThread)],
        });
        expect(forkResult.threadMap.get(FORK_THREAD_ID)?.tags).toEqual(["ETECH", "cn:auto:etech"]);
        expect(forkResult.threadMap.get(ROOT_THREAD_ID)?.tags).toBeUndefined();
      }),
  );

  it.effect(
    "invalidates per-thread cache on thread.tags-updated so clearing untag lets tagging run again",
    () =>
      Effect.gen(function* () {
        const root = makeThread(ROOT_THREAD_ID, { tags: ["cn:untag:etech"] });
        const threadMap = new Map([[root.id, { ...root }]]);
        type DispatchedCommand = Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0];
        const dispatches: Array<DispatchedCommand> = [];

        const reactor = yield* makeAutoTagReactorWithDeps({
          loadDocument: () => ({ version: 1, rules: [NEUTRAL_ETECH_RULE] }),
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeCrypto.layer,
              Layer.mock(Orchestrator.OrchestratorV2)({
                streamDomainEvents: Stream.empty,
                dispatch: (command) =>
                  Effect.sync(() => {
                    dispatches.push(command);
                    if (command.type === "thread.tag.set") {
                      const current = threadMap.get(command.threadId)!;
                      const prevTags = current.tags ?? [];
                      threadMap.set(command.threadId, {
                        ...current,
                        tags: command.tagged
                          ? [...prevTags, command.tag]
                          : prevTags.filter((t) => t !== command.tag),
                      });
                    }
                    return { sequence: dispatches.length };
                  }) as never,
              }),
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                findThread: (id) => Effect.succeed(threadMap.get(id) ?? null),
              }),
              Layer.mock(ProjectService.ProjectService)({
                getById: (id) =>
                  Effect.succeedSome({
                    id,
                    title: "universe",
                    workspaceRoot: UNIVERSE_ROOT,
                  } as Project),
              }),
            ),
          ),
        );

        const hitItem: OrchestrationV2TurnItem = {
          ...baseTurnItem(ROOT_THREAD_ID, "item-retag"),
          type: "command_execution",
          input: "python3 -B demo-ops/acme/tools/intake_cli.py",
        };
        yield* reactor.handle(makeItemEvent(ROOT_THREAD_ID, hitItem));
        expect(dispatches).toHaveLength(0);

        // Simulate user clearing cn:untag:etech
        threadMap.set(ROOT_THREAD_ID, { ...root, tags: [] });
        yield* reactor.handle({
          id: EventId.make("evt-tags"),
          threadId: ROOT_THREAD_ID,
          occurredAt: NOW,
          type: "thread.tags-updated",
          payload: { ...root, tags: [] },
        });

        yield* reactor.handle(makeItemEvent(ROOT_THREAD_ID, hitItem));
        expect(dispatches).toHaveLength(2);
        expect(threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["ETECH", "cn:auto:etech"]);
      }),
  );
});
