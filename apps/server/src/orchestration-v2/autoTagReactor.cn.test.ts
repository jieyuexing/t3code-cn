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
  extractTurnItemSignals,
  makeAutoTagReactorWithDeps,
  makeAutoTagsLoader,
  matchAutoTagRule,
  normalizeDynamicToolMcp,
  parseAutoTagsDocument,
} from "./autoTagReactor.cn.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const UNIVERSE_ROOT = "/workspace/universe";
const WORKTREE_ROOT = "/workspace/worktrees/universe-wt-1";
const PROJECT_ID = ProjectId.make("project-universe");
const OTHER_PROJECT_ID = ProjectId.make("project-personal");
const ROOT_THREAD_ID = ThreadId.make("thread-root");
const SUB_THREAD_ID = ThreadId.make("thread-sub");
const FORK_THREAD_ID = ThreadId.make("thread-fork");
const NOW = DateTime.makeUnsafe("2026-12-08T10:00:00.000Z");

const ETECH_RULE: AutoTagRule = {
  tag: "ETECH",
  projectRoots: [UNIVERSE_ROOT],
  relativePathPrefixes: ["work", ".state/work", "host/packages/jira", ".local/tmp/gwh"],
  mcpTools: [{ server: "haken", toolPattern: "etech__*" }],
  commandPatterns: ["ssh etech-141-win", "t3ctl 141win"],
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
  it("matches relative command paths in the background SIR intake case", () => {
    const signals = extractTurnItemSignals(
      {
        ...baseTurnItem(ROOT_THREAD_ID, "item-sir"),
        type: "command_execution",
        input: "python3 -B work/gwh/tools/sir_intake.py status",
      },
      UNIVERSE_ROOT,
    );
    expect(signals.paths).toContain(`${UNIVERSE_ROOT}/work/gwh/tools/sir_intake.py`);
    expect(
      matchAutoTagRule(ETECH_RULE, signals, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: null,
      }),
    ).toBe(true);
  });

  it("tracks cd, pushd, popd, and git -C directory changes across shell wrappers", () => {
    const wrapped = '/bin/zsh -lc "cd work && python3 x.py"';
    const signals = extractTurnItemSignals(
      {
        ...baseTurnItem(ROOT_THREAD_ID, "item-cd"),
        type: "command_execution",
        input: wrapped,
      },
      UNIVERSE_ROOT,
    );
    expect(signals.paths).toContain(`${UNIVERSE_ROOT}/work`);
    expect(
      matchAutoTagRule(ETECH_RULE, signals, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: null,
      }),
    ).toBe(true);

    const gitC = extractCommandPathCandidates("git -C work/gwh status", UNIVERSE_ROOT);
    expect(gitC.paths).toContain(`${UNIVERSE_ROOT}/work/gwh`);

    const pushPop = extractCommandPathCandidates(
      "pushd .local/tmp/gwh && popd && python3 README.md",
      UNIVERSE_ROOT,
    );
    expect(pushPop.paths).toContain(`${UNIVERSE_ROOT}/.local/tmp/gwh`);
  });

  it("ignores bare words like work in git commit and echo, comments, heredoc bodies, and non-matching prefixes", () => {
    for (const input of [
      'git commit -m "work"',
      "echo work",
      "cat work-notes/a.md",
      "cat <<'EOF'\nwork/gwh/secret.py\nssh etech-141-win\nEOF\n# work/gwh/comment.py\necho ok",
      'echo "ssh etech-141-win"',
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
        matchAutoTagRule(ETECH_RULE, signals, {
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
        input: "python3 -B work/gwh/tools/sir_intake.py",
      },
      WORKTREE_ROOT,
    );
    expect(
      matchAutoTagRule(ETECH_RULE, signals, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: WORKTREE_ROOT,
      }),
    ).toBe(true);
    expect(
      matchAutoTagRule(ETECH_RULE, signals, {
        workspaceRoot: "/workspace/personal-app",
        worktreePath: WORKTREE_ROOT,
      }),
    ).toBe(false);
  });

  it("matches dynamic_tool Read paths including .state/work and ignores non-path body fields", () => {
    const claudeRead = extractTurnItemSignals(
      {
        ...baseTurnItem(ROOT_THREAD_ID, "item-read"),
        type: "dynamic_tool",
        toolName: "Read",
        input: { file_path: ".state/work/sir-intake/ledger.json" },
      },
      UNIVERSE_ROOT,
    );
    expect(
      matchAutoTagRule(ETECH_RULE, claudeRead, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: null,
      }),
    ).toBe(true);

    const bodyMentionOnly = extractTurnItemSignals(
      {
        ...baseTurnItem(ROOT_THREAD_ID, "item-body"),
        type: "dynamic_tool",
        toolName: "custom_note",
        input: { content: `${UNIVERSE_ROOT}/work/gwh/a.py` },
      },
      UNIVERSE_ROOT,
    );
    expect(
      matchAutoTagRule(ETECH_RULE, bodyMentionOnly, {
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
        changes: [{ operation: "move", path: "README.md", oldPath: "work/old.md" }],
      },
      UNIVERSE_ROOT,
    );
    expect(
      matchAutoTagRule(ETECH_RULE, fileChange, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: null,
      }),
    ).toBe(true);

    const searchPreviewOnly = extractTurnItemSignals(
      {
        ...baseTurnItem(ROOT_THREAD_ID, "item-fs-miss"),
        type: "file_search",
        pattern: "work/gwh/*",
        results: [{ fileName: "host/README.md", preview: "work/gwh/tools/sir_intake.py" }],
      },
      UNIVERSE_ROOT,
    );
    expect(
      matchAutoTagRule(ETECH_RULE, searchPreviewOnly, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: null,
      }),
    ).toBe(false);

    const searchResultHit = extractTurnItemSignals(
      {
        ...baseTurnItem(ROOT_THREAD_ID, "item-fs-hit"),
        type: "file_search",
        results: [{ fileName: ".state/work/sir-intake/ledger.json" }],
      },
      UNIVERSE_ROOT,
    );
    expect(
      matchAutoTagRule(ETECH_RULE, searchResultHit, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: null,
      }),
    ).toBe(true);
  });

  it("normalizes MCP tool names across providers and distinguishes etech vs personal haken tools", () => {
    expect(normalizeDynamicToolMcp({ toolName: "mcp__haken__etech__jira_read" })).toEqual({
      server: "haken",
      tool: "etech__jira_read",
    });
    expect(
      normalizeDynamicToolMcp({
        toolName: "haken.etech__jira_read",
        toolSource: { key: "mcp:haken" },
      }),
    ).toEqual({
      server: "haken",
      tool: "etech__jira_read",
    });

    const etechMcp = extractTurnItemSignals(
      {
        ...baseTurnItem(ROOT_THREAD_ID, "item-mcp-hit"),
        type: "dynamic_tool",
        toolName: "mcp__haken__etech__jira_read",
        input: {},
      },
      UNIVERSE_ROOT,
    );
    expect(
      matchAutoTagRule(ETECH_RULE, etechMcp, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: null,
      }),
    ).toBe(true);

    const chatMcp = extractTurnItemSignals(
      {
        ...baseTurnItem(ROOT_THREAD_ID, "item-mcp-miss"),
        type: "dynamic_tool",
        toolName: "mcp__haken__chat_read",
        input: {},
      },
      UNIVERSE_ROOT,
    );
    expect(
      matchAutoTagRule(ETECH_RULE, chatMcp, {
        workspaceRoot: UNIVERSE_ROOT,
        worktreePath: null,
      }),
    ).toBe(false);
  });

  it("matches commandPatterns like ssh etech-141-win and t3ctl 141win", () => {
    for (const cmd of ["ssh etech-141-win hostname", "t3ctl 141win status"]) {
      const signals = extractTurnItemSignals(
        {
          ...baseTurnItem(ROOT_THREAD_ID, "item-cmd-pat"),
          type: "command_execution",
          input: cmd,
        },
        "/workspace/personal-app",
      );
      expect(
        matchAutoTagRule(ETECH_RULE, signals, {
          workspaceRoot: "/workspace/personal-app",
          worktreePath: null,
        }),
      ).toBe(true);
    }
  });

  it("handles missing or malformed config files silently and hot-reloads by mtime", () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cn-auto-tag-cfg-"));
    try {
      const configPath = NodePath.join(tmpDir, "cn-auto-tags.json");
      const load = makeAutoTagsLoader(configPath);
      expect(load()).toEqual({ version: 1, rules: [] });

      NodeFS.writeFileSync(configPath, "{broken-json", "utf8");
      expect(load()).toEqual({ version: 1, rules: [] });

      NodeFS.writeFileSync(configPath, JSON.stringify({ version: 2, rules: [] }), "utf8");
      expect(load()).toEqual({ version: 1, rules: [] });

      const validPayload = JSON.stringify({ version: 1, rules: [ETECH_RULE] });
      NodeFS.writeFileSync(configPath, validPayload, "utf8");
      const nextTime = DateTime.toDate(DateTime.makeUnsafe("2026-12-08T12:00:00.000Z"));
      NodeFS.utimesSync(configPath, nextTime, nextTime);
      expect(load().rules).toHaveLength(1);
      expect(load().rules[0]?.tag).toBe("ETECH");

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
      const realWork = NodePath.join(realRoot, "work", "gwh");
      const linkDir = NodePath.join(tmpDir, "shortcut");
      NodeFS.mkdirSync(realWork, { recursive: true });
      NodeFS.symlinkSync(realWork, linkDir);

      const rule: AutoTagRule = {
        tag: "ETECH",
        projectRoots: [realRoot],
        relativePathPrefixes: ["work"],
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
        loadDocument: () => ({ version: 1, rules: options.rules ?? [ETECH_RULE] }),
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
                  ? Effect.succeedSome({ id, workspaceRoot: UNIVERSE_ROOT } as Project)
                  : Effect.succeedSome({
                      id: OTHER_PROJECT_ID,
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
          input: { file_path: ".state/work/sir-intake/ledger.json" },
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

  it.effect("skips tagging when cn:untag:etech or case-insensitive ETECH is already present", () =>
    Effect.gen(function* () {
      const untagged = makeThread(ROOT_THREAD_ID, { tags: ["cn:untag:etech"] });
      const alreadyTagged = makeThread(ThreadId.make("thread-manual"), { tags: ["etech"] });
      const { dispatches } = yield* runWithHarness({
        threads: [untagged, alreadyTagged],
        events: [
          makeItemEvent(untagged.id, {
            ...baseTurnItem(untagged.id, "item-1"),
            type: "dynamic_tool",
            toolName: "mcp__haken__etech__jira_read",
            input: {},
          }),
          makeItemEvent(alreadyTagged.id, {
            ...baseTurnItem(alreadyTagged.id, "item-2"),
            type: "dynamic_tool",
            toolName: "mcp__haken__etech__jira_read",
            input: {},
          }),
        ],
      });
      expect(dispatches).toHaveLength(0);
    }),
  );

  it.effect(
    "propagates delegated child matches to rootThreadId while respecting root untag, and does not propagate normal forks",
    () =>
      Effect.gen(function* () {
        const root = makeThread(ROOT_THREAD_ID);
        const subagent = makeThread(SUB_THREAD_ID, {
          lineage: {
            parentThreadId: ROOT_THREAD_ID,
            relationshipToParent: "subagent",
            rootThreadId: ROOT_THREAD_ID,
          },
        });
        const forkThread = makeThread(FORK_THREAD_ID, {
          lineage: {
            parentThreadId: ROOT_THREAD_ID,
            relationshipToParent: "fork",
            rootThreadId: ROOT_THREAD_ID,
          },
        });

        const subResult = yield* runWithHarness({
          threads: [root, subagent],
          events: [
            makeItemEvent(SUB_THREAD_ID, {
              ...baseTurnItem(SUB_THREAD_ID, "item-sub"),
              type: "dynamic_tool",
              toolName: "mcp__haken__etech__jira_read",
              input: {},
            }),
          ],
        });
        expect(subResult.threadMap.get(SUB_THREAD_ID)?.tags).toEqual(["ETECH", "cn:auto:etech"]);
        expect(subResult.threadMap.get(ROOT_THREAD_ID)?.tags).toEqual(["ETECH", "cn:auto:etech"]);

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
              toolName: "mcp__haken__etech__jira_read",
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
          events: [
            makeItemEvent(FORK_THREAD_ID, {
              ...baseTurnItem(FORK_THREAD_ID, "item-fork"),
              type: "dynamic_tool",
              toolName: "mcp__haken__etech__jira_read",
              input: {},
            }),
          ],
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
          loadDocument: () => ({ version: 1, rules: [ETECH_RULE] }),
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
                  Effect.succeedSome({ id, workspaceRoot: UNIVERSE_ROOT } as Project),
              }),
            ),
          ),
        );

        const hitItem: OrchestrationV2TurnItem = {
          ...baseTurnItem(ROOT_THREAD_ID, "item-retag"),
          type: "command_execution",
          input: "python3 -B work/gwh/tools/sir_intake.py",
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
