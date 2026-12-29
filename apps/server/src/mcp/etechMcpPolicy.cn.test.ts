// oxlint-disable effecttsgo/node-builtin-import -- test fixtures write temporary cn-auto-tags.json files.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { it } from "@effect/vitest";
import {
  EnvironmentId,
  GuestMessageId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { type ServerSettings } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect } from "vite-plus/test";

import { AUTO_TAGS_FILE, type AutoTagsDocument } from "../orchestration-v2/autoTagReactor.cn.ts";
import {
  ETECH_MCP_SERVER_NAME,
  applyEtechMcpPolicyToEffectiveTools,
  detectTurnEtechMcpDemand,
  readEtechMcpThreadContext,
  resetEtechMcpPolicyStateForTests,
  shouldEnableEtechMcp,
} from "./etechMcpPolicy.cn.ts";

const THREAD_ID = ThreadId.make("thread-etech-policy");
const OTHER_THREAD_ID = ThreadId.make("thread-etech-other");
const PROJECT_ID = ProjectId.make("project-universe");
const UNIVERSE_ROOT = "/workspace/universe";
const NOW = DateTime.makeUnsafe("2026-12-13T10:00:00.000Z");

const NEUTRAL_AUTO_TAGS_DOC: AutoTagsDocument = {
  version: 1,
  rules: [
    {
      tag: "ETECH",
      projectRoots: [UNIVERSE_ROOT],
      relativePathPrefixes: ["work", "host/packages/tracker", ".local/tmp/alpha-portal"],
      commandPatterns: ["ssh demo-100-win", "t3ctl 100win", "plugin call etech"],
      titlePatterns: [
        "^\\d{4}_(?:[A-Za-z][A-Za-z0-9]*-\\d+\\s+)?(?:acme|alpha-portal|work)(?![A-Za-z0-9-])",
        "(?<![a-z0-9])(?:ACME|DEMO)-\\d+(?![a-z0-9])",
        "(?<![a-z0-9])(?:etech|acme|alpha-portal|ops-ticketing|jira)(?![a-z0-9])|工时|研发链路",
      ],
      projectNamePatterns: ["^work$"],
    },
    {
      tag: "总仓",
      titlePatterns: ["^\\d{4}_universe(?![A-Za-z0-9-])"],
    },
  ],
};

function makeMessage(
  text: string,
  over: Partial<OrchestrationV2ConversationMessage> = {},
): OrchestrationV2ConversationMessage {
  return {
    id: MessageId.make("msg-1"),
    threadId: THREAD_ID,
    runId: RunId.make("run-1"),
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
  };
}

function makeRun(
  id: string,
  status: OrchestrationV2Run["status"],
  userMessageId: MessageId,
  over: Partial<OrchestrationV2Run> = {},
): OrchestrationV2Run {
  return {
    id: RunId.make(id),
    threadId: THREAD_ID,
    ordinal: 1,
    activeAttemptId: null,
    rootNodeId: NodeId.make("node-1"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerThreadId: ProviderThreadId.make("pt-1"),
    modelSelection: {
      provider: "codex",
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    } as unknown as OrchestrationV2Run["modelSelection"],
    userMessageId,
    status,
    requestedAt: NOW,
    startedAt: NOW,
    completedAt: status === "completed" ? NOW : null,
    checkpointId: null,
    contextHandoffId: null,
    ...over,
  };
}

describe("etechMcpPolicy.cn", () => {
  afterEach(() => {
    resetEtechMcpPolicyStateForTests();
  });

  it.effect("历史公司标签不再常驻挂载，只有当轮直发请求临时挂载", () =>
    Effect.gen(function* () {
      for (const tags of [
        ["ETECH"],
        ["cn:company", "etech"],
        ["ETECH", "cn:auto:etech"],
        ["cn:company", "cn:auto-visible:etech", "ETECH"],
        ["cn:company"],
        ["cn:company", "cn:grouped:etech"],
      ]) {
        for (const [text, expected] of [
          ["谢谢，总结一下", false],
          ["#etech 继续", true],
        ] as const) {
          const messageId = MessageId.make("msg-history");
          const context = yield* readEtechMcpThreadContext({
            thread: {
              id: THREAD_ID,
              projectId: PROJECT_ID,
              tags,
              toolOverrides: undefined,
              worktreePath: null,
            } as Parameters<typeof readEtechMcpThreadContext>[0]["thread"],
            registeredMcpServers: { [ETECH_MCP_SERVER_NAME]: { enabled: true } },
            reader: {
              getThreadRecords: () =>
                Effect.succeed({
                  runs: [makeRun("run-history", "running", messageId)],
                  messages: [makeMessage(text, { id: messageId })],
                }),
            },
          });
          expect(
            shouldEnableEtechMcp({
              registeredEnabled: true,
              threadOverride: undefined,
              context,
            }),
            `${tags.join()} ${text}`,
          ).toBe(expected);
        }
      }
    }),
  );

  it("defaults etech-mcp to off, preserves explicit switches, and leaves other servers untouched", () => {
    const settings: Pick<ServerSettings, "disabledSkills" | "mcpServers"> = {
      disabledSkills: [],
      mcpServers: {
        [ETECH_MCP_SERVER_NAME]: {
          enabled: true,
          transport: { type: "http", url: "https://desktop.local/mcp", headers: [] },
        },
        "t3-mail": {
          enabled: true,
          transport: { type: "stdio", command: "t3-mail", args: [], env: [] },
        },
      },
    };

    // 默认不挂载
    const defaulted = applyEtechMcpPolicyToEffectiveTools(settings, undefined, {
      threadId: THREAD_ID,
    });
    expect(defaulted.mcpServers[ETECH_MCP_SERVER_NAME]?.enabled).toBe(false);
    expect(defaulted.mcpServers["t3-mail"]?.enabled).toBe(true);

    // 显式线程关覆盖当轮业务请求
    const explicitOff = applyEtechMcpPolicyToEffectiveTools(
      {
        ...settings,
        mcpServers: {
          ...settings.mcpServers,
          [ETECH_MCP_SERVER_NAME]: {
            ...settings.mcpServers[ETECH_MCP_SERVER_NAME]!,
            enabled: false,
          },
        },
      },
      { mcpServers: { [ETECH_MCP_SERVER_NAME]: false } },
      {
        threadId: THREAD_ID,
        turnMessage: makeMessage("帮我查一下 acme 登录逻辑"),
        autoTagsDoc: NEUTRAL_AUTO_TAGS_DOC,
      },
    );
    expect(explicitOff.mcpServers[ETECH_MCP_SERVER_NAME]?.enabled).toBe(false);

    // 显式线程开覆盖默认与全局关
    const explicitOn = applyEtechMcpPolicyToEffectiveTools(
      {
        ...settings,
        mcpServers: {
          ...settings.mcpServers,
          [ETECH_MCP_SERVER_NAME]: {
            ...settings.mcpServers[ETECH_MCP_SERVER_NAME]!,
            enabled: true,
          },
        },
      },
      { mcpServers: { [ETECH_MCP_SERVER_NAME]: true } },
      { threadId: THREAD_ID },
    );
    expect(explicitOn.mcpServers[ETECH_MCP_SERVER_NAME]?.enabled).toBe(true);

    // 全局开关关闭时不自动开启
    expect(
      shouldEnableEtechMcp({
        registeredEnabled: false,
        threadOverride: undefined,
        context: { threadId: THREAD_ID },
      }),
    ).toBe(false);

    // 未登记 etech-mcp 时绝不注入
    const withoutEtech = {
      disabledSkills: [],
      mcpServers: { "t3-mail": settings.mcpServers["t3-mail"]! },
    };
    expect(
      applyEtechMcpPolicyToEffectiveTools(
        withoutEtech,
        { mcpServers: { [ETECH_MCP_SERVER_NAME]: true } },
        { threadId: THREAD_ID },
      ),
    ).toBe(withoutEtech);

    // Settings 视图只读全局开关
    expect(
      shouldEnableEtechMcp({
        registeredEnabled: true,
        threadOverride: undefined,
        context: { includeGatedServers: true },
      }),
    ).toBe(true);
  });

  it("rejects bad samples: ordinary mentions, citations, code blocks, negations, meta discussions, and non-direct messages", () => {
    const badMessages: ReadonlyArray<OrchestrationV2ConversationMessage> = [
      makeMessage("用 etech-mcp 查一下 acme 登录逻辑", { role: "assistant" }),
      makeMessage("帮我查一下 work/acme/Foo.java 的代码", {
        createdBy: "agent",
        creationSource: "mcp",
      }),
      makeMessage("帮我查一下 acme 的登录逻辑", {
        createdBy: "system",
        creationSource: "server",
      }),
      makeMessage("帮我查一下 acme 的登录逻辑", {
        scheduledTaskId: ScheduledTaskId.make("task-1"),
      }),
      makeMessage("帮我查一下 acme 的登录逻辑", {
        senderThreadId: OTHER_THREAD_ID,
      }),
      makeMessage("帮我查一下 acme 的登录逻辑", {
        linkedSender: {
          environmentId: EnvironmentId.make("env-1"),
          threadId: OTHER_THREAD_ID,
          title: "peer",
        },
      }),
      makeMessage("帮我查一下 acme 的登录逻辑", {
        context: {
          version: 1,
          records: [],
          guest: {
            guestMessageId: GuestMessageId.make("guest-1"),
            name: "guest",
            text: "帮我查一下 acme 的登录逻辑",
          },
        },
      }),
      makeMessage("帮我查一下 acme 的登录逻辑", { workflowScript: true }),
      makeMessage("帮我查一下 acme 的登录逻辑", {
        notification: { kind: "info", title: "n", body: "b" } as never,
      }),
      makeMessage("帮我查一下 acme 的登录逻辑", {
        delegatedCompletion: { taskId: NodeId.make("n"), status: "completed" } as never,
      }),
      makeMessage("> 帮我查一下 acme 的登录逻辑\n\n这段引用写得对吗？"),
      makeMessage("```bash\n#etech\n帮我查一下 acme 的登录逻辑\n```"),
      makeMessage("    帮我查一下 acme 的登录逻辑"),
      makeMessage("<blockquote>帮我查一下 acme 的登录逻辑</blockquote>"),
      makeMessage("<!-- 帮我查一下 acme 的登录逻辑 -->"),
      makeMessage('文档里写了 "帮我查一下 etech 代码"，只是示例'),
      makeMessage("她说“请帮我查一下 acme 的代码”"),
      makeMessage("示例：`帮我查一下 acme 的登录逻辑`"),
      makeMessage("我刚开完 etech 周会，帮我把笔记整理成 markdown"),
      makeMessage("我刚开完 etech 周会，顺便帮我查一下 t3code-cn 怎么改"),
      makeMessage("顺便提一嘴昨天看过 acme，今天我们来写个个人小游戏"),
      makeMessage("今天开会主题：acme 登录逻辑"),
      makeMessage("今天开会主题：acme 接口报错"),
      makeMessage("how does this work? check why my personal script fails"),
      makeMessage("帮我查一下 jira-session 这个 skill 的源码"),
      makeMessage("不要挂载 etech-mcp，直接回答问题"),
      makeMessage("不要用 etech-mcp，帮我查一下 acme"),
      makeMessage("我不想用 etech-mcp 但是要查 acme 的代码"),
      makeMessage("不用查 etech 代码，只讨论通用架构"),
      makeMessage("别碰 work/ 下的文件，帮我改一下 apps/web"),
      makeMessage("在 t3code-cn 里 etech-mcp 默认不挂载，怎么用 resolveAgentTools 控制？"),
      makeMessage("测试一下提到 etech 会不会误触发"),
      makeMessage("公司代码不要查，帮我改下 README"),
      makeMessage("etech-mcp 是怎么挂载的？"),
      makeMessage("#-etech"),
    ];

    for (const msg of badMessages) {
      expect(
        detectTurnEtechMcpDemand({
          threadId: THREAD_ID,
          message: msg,
          autoTagsDoc: NEUTRAL_AUTO_TAGS_DOC,
          workspaceRoot: UNIVERSE_ROOT,
        }),
        msg.text,
      ).toBe("none");
    }
  });

  it("triggers on standalone #etech and explicit company code queries or business requests", () => {
    expect(
      detectTurnEtechMcpDemand({
        threadId: THREAD_ID,
        message: makeMessage("处理一下 #ETECH 的事"),
        autoTagsDoc: NEUTRAL_AUTO_TAGS_DOC,
      }),
    ).toBe("hashtag");

    const queryPrompts = [
      "用 etech-mcp 查一下 oaneas 的调用链",
      "帮我查一下公司代码里的登录校验逻辑",
      "在公司仓库里搜一下工时结算怎么算",
      "帮我查一下 acme 的登录逻辑在哪个文件",
      "关于 acme，帮我查一下登录逻辑",
      "我想查一下，alpha-portal 的接口在哪",
      "查一下 ACME-1234 这个单子的改动",
      "帮我修复 ACME-1234 的报错",
      "看一下 work/acme/Foo.java 的实现",
      "帮我查一下 `work/acme/Foo.java` 里的业务逻辑",
      `查一下 ${UNIVERSE_ROOT}/work/acme/Foo.java 的源码`,
      "ssh demo-100-win 看一下服务日志",
    ];

    for (const prompt of queryPrompts) {
      expect(
        detectTurnEtechMcpDemand({
          threadId: THREAD_ID,
          message: makeMessage(prompt),
          autoTagsDoc: NEUTRAL_AUTO_TAGS_DOC,
          workspaceRoot: UNIVERSE_ROOT,
        }),
        prompt,
      ).toBe("query");
    }
  });

  it.effect(
    "reads active turn context, ignores completed runs, and hot-reloads cn-auto-tags.json",
    () =>
      Effect.gen(function* () {
        const stateDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "etech-policy-"));
        try {
          NodeFS.writeFileSync(
            NodePath.join(stateDir, AUTO_TAGS_FILE),
            JSON.stringify(NEUTRAL_AUTO_TAGS_DOC),
            "utf8",
          );

          const msg1Id = MessageId.make("msg-1");
          const msg2Id = MessageId.make("msg-2");
          const msg3Id = MessageId.make("msg-3");
          const msg1 = makeMessage("帮我查一下 acme 的登录逻辑", { id: msg1Id });
          const msg2 = makeMessage("写一个通用快排", { id: msg2Id });
          const msg3 = makeMessage("Continue after restart", {
            id: msg3Id,
            creationSource: "server",
          });

          const registeredMcpServers = {
            [ETECH_MCP_SERVER_NAME]: { enabled: true },
          };
          const thread = {
            id: THREAD_ID,
            projectId: PROJECT_ID,
            toolOverrides: undefined,
            worktreePath: null,
          };

          // 已完成轮次不再触发临时挂载
          const afterCompleted = yield* readEtechMcpThreadContext({
            thread,
            registeredMcpServers,
            reader: {
              getThreadRecords: () =>
                Effect.succeed({
                  runs: [makeRun("run-1", "completed", msg1Id)],
                  messages: [msg1],
                }),
            },
            stateDir,
          });
          expect(
            shouldEnableEtechMcp({
              registeredEnabled: true,
              threadOverride: undefined,
              context: afterCompleted,
            }),
          ).toBe(false);

          // 新的一轮普通提问不会沿用上一轮临时挂载
          const turn2Context = yield* readEtechMcpThreadContext({
            thread,
            registeredMcpServers,
            reader: {
              getThreadRecords: () =>
                Effect.succeed({
                  runs: [
                    makeRun("run-1", "completed", msg1Id),
                    makeRun("run-2", "starting", msg2Id, { ordinal: 2 }),
                  ],
                  messages: [msg1, msg2],
                }),
            },
            stateDir,
          });
          expect(
            shouldEnableEtechMcp({
              registeredEnabled: true,
              threadOverride: undefined,
              context: turn2Context,
            }),
          ).toBe(false);

          // 重启续跑保留原业务轮次的临时挂载
          const restartContext = yield* readEtechMcpThreadContext({
            thread,
            registeredMcpServers,
            reader: {
              getThreadRecords: () =>
                Effect.succeed({
                  runs: [
                    makeRun("run-1", "interrupted", msg1Id),
                    makeRun("run-3", "starting", msg3Id, {
                      ordinal: 2,
                      restartContinuationOfRunId: RunId.make("run-1"),
                    }),
                  ],
                  messages: [msg1, msg3],
                }),
            },
            stateDir,
          });
          expect(
            shouldEnableEtechMcp({
              registeredEnabled: true,
              threadOverride: undefined,
              context: restartContext,
            }),
          ).toBe(true);

          // 进行中 run 的 resumeTurn（turnInput.resume=true）同样保留原 run 的临时挂载
          const resumeTurnContext = yield* readEtechMcpThreadContext({
            thread,
            registeredMcpServers,
            reader: {
              getThreadRecords: () =>
                Effect.succeed({
                  runs: [makeRun("run-1", "running", msg1Id)],
                  messages: [msg1],
                }),
            },
            turnInput: { runId: RunId.make("run-1"), resume: true },
            stateDir,
          });
          expect(
            shouldEnableEtechMcp({
              registeredEnabled: true,
              threadOverride: undefined,
              context: resumeTurnContext,
            }),
          ).toBe(true);
        } finally {
          NodeFS.rmSync(stateDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect("本轮内本人追加的请求临时挂载，续跑沿用，下一轮自动关", () =>
    Effect.gen(function* () {
      const greet = makeMessage("你好", { id: MessageId.make("msg-greet") });
      const demanded = (
        appended: ReadonlyArray<Partial<OrchestrationV2ConversationMessage> & { text: string }>,
        over: {
          readonly runs?: ReadonlyArray<OrchestrationV2Run>;
          readonly messages?: ReadonlyArray<OrchestrationV2ConversationMessage>;
          readonly threadOverride?: boolean;
        } = {},
      ) =>
        Effect.gen(function* () {
          const context = yield* readEtechMcpThreadContext({
            thread: {
              id: THREAD_ID,
              projectId: PROJECT_ID,
              toolOverrides: undefined,
              worktreePath: null,
            },
            registeredMcpServers: { [ETECH_MCP_SERVER_NAME]: { enabled: true } },
            reader: {
              getThreadRecords: () =>
                Effect.succeed({
                  runs: over.runs ?? [makeRun("run-1", "running", greet.id)],
                  messages: [
                    greet,
                    ...(over.messages ?? []),
                    ...appended.map((message, index) =>
                      makeMessage(message.text, {
                        id: MessageId.make(`msg-steer-${index}`),
                        ...message,
                      }),
                    ),
                  ],
                }),
            },
          });
          return shouldEnableEtechMcp({
            registeredEnabled: true,
            threadOverride: over.threadOverride,
            context,
          });
        });

      expect(yield* demanded([{ text: "#etech 继续" }])).toBe(true);
      expect(yield* demanded([{ text: "查一下公司代码里的登录校验" }])).toBe(true);
      expect(yield* demanded([{ text: "#etech 继续" }], { threadOverride: false })).toBe(false);
      expect(yield* demanded([{ text: "#etech 继续" }, { text: "不要用 etech-mcp 了" }])).toBe(
        false,
      );
      expect(
        yield* demanded([{ text: "不要用 etech-mcp" }, { text: "查一下公司代码里的登录校验" }]),
      ).toBe(false);
      expect(yield* demanded([{ text: "不要用 etech-mcp" }, { text: "#etech 现在用" }])).toBe(true);
      expect(yield* demanded([{ text: "#etech 只是做个标记，不要挂载 etech-mcp" }])).toBe(false);

      for (const rejected of [
        { text: "> #etech 继续" },
        { text: "他说“#etech 查公司代码”" },
        { text: "```\n#etech\n```" },
        { text: "#etech 继续", createdBy: "agent" as const, creationSource: "mcp" as const },
        { text: "#etech 继续", senderThreadId: OTHER_THREAD_ID },
        { text: "#etech 继续", creationSource: "server" as const },
        { text: "#etech 继续", runId: RunId.make("run-0") },
        { text: "#etech 继续", id: MessageId.make("async-answer:request-1") },
      ]) {
        expect(yield* demanded([rejected]), JSON.stringify(rejected)).toBe(false);
      }

      const earlier = makeMessage("#etech 继续", {
        id: MessageId.make("msg-earlier-steer"),
        runId: RunId.make("run-1"),
      });
      const resumed = makeMessage("Continue after restart", {
        id: MessageId.make("msg-resume"),
        runId: RunId.make("run-2"),
        creationSource: "server",
      });
      const interrupted = makeRun("run-1", "interrupted", greet.id);
      for (const continuation of [
        { restartContinuationOfRunId: interrupted.id },
        { usageLimitContinuationOfRunId: interrupted.id },
      ]) {
        expect(
          yield* demanded([], {
            runs: [
              interrupted,
              makeRun("run-2", "running", resumed.id, { ordinal: 2, ...continuation }),
            ],
            messages: [earlier, resumed],
          }),
        ).toBe(true);
      }
      const next = makeMessage("再看看天气", {
        id: MessageId.make("msg-next"),
        runId: RunId.make("run-2"),
      });
      expect(
        yield* demanded([], {
          runs: [
            makeRun("run-1", "completed", greet.id),
            makeRun("run-2", "running", next.id, { ordinal: 2 }),
          ],
          messages: [earlier, next],
        }),
      ).toBe(false);

      // 启动中的追加先排成单独的 run，等本轮开跑后并入。
      const parked = makeMessage("#etech 继续", {
        id: MessageId.make("msg-parked"),
        runId: RunId.make("run-parked"),
      });
      const duringStartup = (
        initial: OrchestrationV2ConversationMessage,
        addition: OrchestrationV2ConversationMessage,
        status: "queued" | "cancelled",
      ) =>
        demanded([], {
          runs: [
            makeRun("run-1", "starting", initial.id),
            makeRun("run-parked", status, addition.id, {
              ordinal: 2,
              steerWhenReadyRunId: RunId.make("run-1"),
            }),
          ],
          messages: initial === greet ? [addition] : [initial, addition],
        });
      expect(yield* duringStartup(greet, parked, "queued")).toBe(true);
      // 取消后仍保留关联 id，但这条消息不会投递，不能改变本轮工具状态。
      const disable = { ...parked, text: "不要用 etech-mcp" };
      expect([
        yield* duringStartup(greet, parked, "cancelled"),
        yield* duringStartup(earlier, disable, "cancelled"),
      ]).toEqual([false, true]);
    }),
  );
});
