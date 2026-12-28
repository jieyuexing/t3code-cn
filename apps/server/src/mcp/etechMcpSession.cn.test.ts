// oxlint-disable effecttsgo/node-builtin-import -- mock upstream MCP HTTP server uses node:http
import * as NodeHttp from "node:http";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings as ServerSettingsType,
} from "@t3tools/contracts/settings";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { type Project } from "@t3tools/contracts/project";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import { type ServerProvider } from "@t3tools/contracts/server";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as McpProviderSession from "@t3tools/provider-core/server/mcpSession";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ClaudeAdapter from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import { makeAutoTagReactorWithDeps } from "../orchestration-v2/autoTagReactor.cn.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ETECH_MCP_SERVER_NAME, readEtechMcpThreadContext } from "./etechMcpPolicy.cn.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import * as McpGateway from "./McpGateway.ts";
import * as McpGatewayHttp from "./McpGatewayHttp.ts";
import type { McpThreadInvocationScope } from "./McpInvocationContext.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as McpSignInNotices from "./McpSignInNotices.ts";
import { agentTools, listAgentTools, resolveAgentTools } from "./resolveAgentTools.ts";

const projectId = ProjectId.make("project-etech-session-test");
const claude = ProviderInstanceId.make("claudeAgent");
const claudeDriver = ProviderDriverKind.make("claudeAgent");
const claudeModelSelection: ModelSelection = {
  instanceId: claude,
  model: "claude-sonnet-4-6",
};

const settingsWithEtech: ServerSettingsType = {
  ...DEFAULT_SERVER_SETTINGS,
  mcpServers: {
    docs: {
      enabled: true,
      transport: { type: "http", url: "https://docs.example.com/mcp", headers: [] },
    },
    [ETECH_MCP_SERVER_NAME]: {
      enabled: true,
      transport: { type: "http", url: "https://desktop.local/mcp", headers: [] },
    },
  },
};

describe("etech-mcp session lifecycle & enforcement", () => {
  it("listAgentTools aligns UI/WS status with cnContext and overrides", () => {
    const provider = { instanceId: claude, skills: [] } as unknown as ServerProvider;

    const offByDefault = listAgentTools({
      settings: settingsWithEtech,
      projectId,
      overrides: undefined,
      providers: [provider],
      cnContext: { tags: [], turnMessage: null },
    });
    assert.deepEqual(
      offByDefault.mcpServers.map((server) => ({
        name: server.name,
        settingsEnabled: server.settingsEnabled,
        enabled: server.enabled,
      })),
      [
        { name: "docs", settingsEnabled: true, enabled: true },
        { name: ETECH_MCP_SERVER_NAME, settingsEnabled: true, enabled: false },
      ],
    );

    const listThreadId = ThreadId.make("thread-etech-list-test");
    const activeBusinessQuery = listAgentTools({
      settings: settingsWithEtech,
      projectId,
      overrides: undefined,
      providers: [provider],
      cnContext: {
        threadId: listThreadId,
        tags: [],
        turnMessage: {
          threadId: listThreadId,
          role: "user",
          createdBy: "user",
          creationSource: "web",
          text: "帮我查公司代码里的鉴权逻辑",
        },
      },
    });
    assert.equal(
      activeBusinessQuery.mcpServers.find((s) => s.name === ETECH_MCP_SERVER_NAME)?.enabled,
      true,
    );

    const forcedOff = listAgentTools({
      settings: settingsWithEtech,
      projectId,
      overrides: { mcpServers: { [ETECH_MCP_SERVER_NAME]: false } },
      providers: [provider],
      cnContext: { tags: ["ETECH"], turnMessage: null },
    });
    assert.equal(
      forcedOff.mcpServers.find((s) => s.name === ETECH_MCP_SERVER_NAME)?.enabled,
      false,
    );

    const globallyDisabledSettings: ServerSettingsType = {
      ...settingsWithEtech,
      mcpServers: {
        ...settingsWithEtech.mcpServers,
        [ETECH_MCP_SERVER_NAME]: {
          enabled: false,
          transport: { type: "http", url: "https://desktop.local/mcp", headers: [] },
        },
      },
    };
    const disabledGlobally = listAgentTools({
      settings: globallyDisabledSettings,
      projectId,
      overrides: undefined,
      providers: [provider],
      cnContext: { tags: ["ETECH"], turnMessage: null },
    });
    assert.equal(
      disabledGlobally.mcpServers.find((s) => s.name === ETECH_MCP_SERVER_NAME)?.enabled,
      false,
    );
  });

  it.effect(
    "handles Turn-1 #etech timing before AutoTagReactor lands, tag persistence, untag, and sibling isolation",
    () =>
      Effect.gen(function* () {
        const now = "2026-12-13T10:00:00.000Z";
        const threadA = ThreadId.make("thread-etech-lifecycle-a");
        const threadB = ThreadId.make("thread-etech-lifecycle-b");
        const threads = new Map<ThreadId, OrchestrationV2AppThread>([
          [
            threadA,
            {
              id: threadA,
              projectId,
              title: "New chat",
              providerInstanceId: claude,
              createdBy: "user",
              creationSource: "web",
              deletedAt: null,
              lineage: {
                parentThreadId: null,
                relationshipToParent: null,
                rootThreadId: threadA,
              },
              tags: [],
              updatedAt: now,
            } as unknown as OrchestrationV2AppThread,
          ],
          [
            threadB,
            {
              id: threadB,
              projectId,
              title: "Sibling chat",
              providerInstanceId: claude,
              createdBy: "user",
              creationSource: "web",
              deletedAt: null,
              lineage: {
                parentThreadId: null,
                relationshipToParent: null,
                rootThreadId: threadB,
              },
              tags: [],
              updatedAt: now,
            } as unknown as OrchestrationV2AppThread,
          ],
        ]);
        const messagesById = new Map<MessageId, OrchestrationV2ConversationMessage>();
        const runsByThread = new Map<ThreadId, Array<OrchestrationV2Run>>();

        const msgA1Id = MessageId.make("msg-a-1");
        const msgA2Id = MessageId.make("msg-a-2");
        const msgA3Id = MessageId.make("msg-a-3");
        const msgB1Id = MessageId.make("msg-b-1");

        const msgA1: OrchestrationV2ConversationMessage = {
          id: msgA1Id,
          threadId: threadA,
          role: "user",
          createdBy: "user",
          creationSource: "web",
          text: "请用 #etech 看下登录鉴权",
          createdAt: now,
        } as unknown as OrchestrationV2ConversationMessage;
        messagesById.set(msgA1Id, msgA1);

        const runA1: OrchestrationV2Run = {
          id: RunId.make("run-a-1"),
          threadId: threadA,
          ordinal: 1,
          status: "running",
          userMessageId: msgA1Id,
        } as unknown as OrchestrationV2Run;
        runsByThread.set(threadA, [runA1]);

        const mockProjection = {
          getThreadRecords: (id: ThreadId) =>
            Effect.succeed({
              runs: runsByThread.get(id) ?? [],
              messages: [...messagesById.values()],
            }),
        };

        // Turn 1 starts BEFORE AutoTagReactor writes ETECH: active run still mounts etech-mcp.
        const turn1Context = yield* readEtechMcpThreadContext({
          thread: threads.get(threadA)!,
          registeredMcpServers: settingsWithEtech.mcpServers,
          reader: mockProjection,
        });
        assert.equal(turn1Context.tags?.length ?? 0, 0);
        assert.isDefined(turn1Context.turnMessage);
        assert.deepEqual(
          resolveAgentTools(settingsWithEtech, projectId, undefined, turn1Context).servers.map(
            (s) => s.name,
          ),
          ["docs", ETECH_MCP_SERVER_NAME],
        );

        // AutoTagReactor receives message event and applies ETECH + cn:company.
        const reactor = yield* makeAutoTagReactorWithDeps({
          loadDocument: () => ({ version: 1, rules: [] }),
          engine: {
            streamDomainEvents: Stream.empty,
            dispatch: (command) =>
              Effect.sync(() => {
                if (command.type === "thread.tag.set") {
                  const existing = threads.get(command.threadId);
                  if (existing !== undefined) {
                    const prev = existing.tags ?? [];
                    threads.set(command.threadId, {
                      ...existing,
                      tags: command.tagged
                        ? prev.includes(command.tag)
                          ? prev
                          : [...prev, command.tag]
                        : prev.filter((tag) => tag !== command.tag),
                    });
                  }
                }
                return { sequence: 1, storedEvents: [] };
              }),
          },
          projections: {
            findThread: (id) => Effect.succeed(threads.get(id) ?? null),
            getRun: () => Effect.undefined,
            getUnarchivedThreadGroups: () => Effect.succeed([]),
          },
          projects: {
            getById: (id) =>
              Effect.succeedSome({
                id,
                title: "personal",
                workspaceRoot: "/workspace/personal",
              } as Project),
          },
        });

        yield* reactor.handle({
          aggregateKind: "thread",
          aggregateId: threadA,
          sequence: 2,
          occurredAt: now,
          eventId: EventId.make("evt-msg-a-1"),
          commandId: CommandId.make("cmd-msg-a-1"),
          causationEventId: null,
          correlationId: null,
          metadata: {},
          threadId: threadA,
          type: "message.updated",
          payload: { ...msgA1, threadId: threadA, role: "user", ordinal: 1 },
        } as unknown as OrchestrationV2DomainEvent);

        assert.deepEqual([...(threads.get(threadA)?.tags ?? [])].toSorted(), [
          "ETECH",
          "cn:company",
        ]);

        // Finish run 1 and start Turn 2 with an ordinary prompt -> ETECH persists etech-mcp.
        runsByThread.set(threadA, [{ ...runA1, status: "completed" } as OrchestrationV2Run]);
        const msgA2: OrchestrationV2ConversationMessage = {
          id: msgA2Id,
          threadId: threadA,
          role: "user",
          createdBy: "user",
          creationSource: "web",
          text: "谢谢，总结一下刚才的结果",
          createdAt: now,
        } as unknown as OrchestrationV2ConversationMessage;
        messagesById.set(msgA2Id, msgA2);
        const turn2Context = yield* readEtechMcpThreadContext({
          thread: threads.get(threadA)!,
          registeredMcpServers: settingsWithEtech.mcpServers,
          reader: mockProjection,
          turnInput: { message: msgA2 },
        });
        assert.deepEqual(
          resolveAgentTools(settingsWithEtech, projectId, undefined, turn2Context).servers.map(
            (s) => s.name,
          ),
          ["docs", ETECH_MCP_SERVER_NAME],
        );

        // User removes ETECH ("摘标") while keeping cn:company -> Turn 3 turns etech-mcp off.
        threads.set(threadA, {
          ...threads.get(threadA)!,
          tags: ["cn:company", "cn:untag:etech"],
        });
        const msgA3: OrchestrationV2ConversationMessage = {
          id: msgA3Id,
          threadId: threadA,
          role: "user",
          createdBy: "user",
          creationSource: "web",
          text: "再聊点别的",
          createdAt: now,
        } as unknown as OrchestrationV2ConversationMessage;
        messagesById.set(msgA3Id, msgA3);
        const turn3Context = yield* readEtechMcpThreadContext({
          thread: threads.get(threadA)!,
          registeredMcpServers: settingsWithEtech.mcpServers,
          reader: mockProjection,
          turnInput: { message: msgA3 },
        });
        assert.deepEqual(
          resolveAgentTools(settingsWithEtech, projectId, undefined, turn3Context).servers.map(
            (s) => s.name,
          ),
          ["docs"],
        );
        assert.isTrue(threads.get(threadA)?.tags?.includes("cn:company"));

        // Sibling thread B remains untouched.
        messagesById.set(msgB1Id, {
          id: msgB1Id,
          threadId: threadB,
          role: "user",
          createdBy: "user",
          creationSource: "web",
          text: "普通问题",
          createdAt: now,
        } as unknown as OrchestrationV2ConversationMessage);
        const siblingContext = yield* readEtechMcpThreadContext({
          thread: threads.get(threadB)!,
          registeredMcpServers: settingsWithEtech.mcpServers,
          reader: mockProjection,
        });
        assert.deepEqual(
          resolveAgentTools(settingsWithEtech, projectId, undefined, siblingContext).servers.map(
            (s) => s.name,
          ),
          ["docs"],
        );
      }).pipe(Effect.provide(NodeCrypto.layer)),
  );

  it.live(
    "McpGatewayHttp allows etech-mcp only during active business turn or user ETECH tag",
    () =>
      Effect.gen(function* () {
        const upstream = yield* Effect.acquireRelease(
          Effect.callback<{ readonly base: string; readonly close: () => Promise<void> }>(
            (resume) => {
              const server = NodeHttp.createServer((req, res) => {
                let body = "";
                req.on("data", (chunk) => {
                  body += chunk;
                });
                req.on("end", () => {
                  const addr = server.address();
                  const port = typeof addr === "object" && addr ? addr.port : 0;
                  const base = `http://127.0.0.1:${port}`;
                  const json = (status: number, value: unknown) => {
                    res.writeHead(status, { "content-type": "application/json" });
                    res.end(JSON.stringify(value));
                  };
                  const path = (req.url ?? "").split("?")[0] ?? "";
                  if (path.startsWith("/.well-known/oauth-protected-resource")) {
                    return json(200, { resource: `${base}/mcp`, authorization_servers: [base] });
                  }
                  if (path === "/.well-known/oauth-authorization-server") {
                    return json(200, {
                      issuer: base,
                      authorization_endpoint: `${base}/authorize`,
                      token_endpoint: `${base}/token`,
                    });
                  }
                  if (path === "/token") {
                    void body;
                    return json(200, { access_token: "etech-access-token", expires_in: 3600 });
                  }
                  return json(200, { jsonrpc: "2.0", id: 1, result: { server: "etech" } });
                });
              });
              server.listen(0, "127.0.0.1", () => {
                const addr = server.address();
                const port = typeof addr === "object" && addr ? addr.port : 0;
                resume(
                  Effect.succeed({
                    base: `http://127.0.0.1:${port}`,
                    close: () =>
                      new Promise<void>((resolve) => {
                        server.close(() => resolve());
                      }),
                  }),
                );
              });
            },
          ),
          (u) => Effect.promise(u.close),
        );

        const threadQuery = ThreadId.make("thread-gateway-query");
        const threadTagged = ThreadId.make("thread-gateway-tagged");
        const threadBlocked = ThreadId.make("thread-gateway-blocked");

        const etechServer: ResolvedMcpServer = {
          name: ETECH_MCP_SERVER_NAME,
          transport: {
            type: "http",
            url: `${upstream.base}/mcp`,
            headers: [],
            oauth: {
              clientId: "registered",
              clientSecret: { value: "client-secret", sensitive: true },
            },
          },
        };

        const scopeOf = (threadId: ThreadId, credentialId: string): McpThreadInvocationScope => ({
          environmentId: EnvironmentId.make("env-etech-gateway"),
          requestNamespace: credentialId,
          thread: {
            threadId,
            providerSessionId: credentialId,
            providerInstanceId: claude,
          },
          client: undefined,
          capabilities: new Set(),
          issuedAt: 0,
        });

        const sessions = new Map<string, McpThreadInvocationScope>([
          ["tok-query", scopeOf(threadQuery, "cred-query")],
          ["tok-tagged", scopeOf(threadTagged, "cred-tagged")],
          ["tok-blocked", scopeOf(threadBlocked, "cred-blocked")],
        ]);

        const registryLayer = Layer.succeed(
          McpSessionRegistry.McpSessionRegistry,
          McpSessionRegistry.McpSessionRegistry.of({
            issue: () => Effect.die("unused"),
            resolve: (token) => Effect.succeed(sessions.get(token)),
            touch: () => Effect.void,
            revokeProviderSession: () => Effect.void,
            revokeThread: () => Effect.void,
            revokeAll: Effect.void,
          }),
        );

        const layerDb = SqlitePersistence.layerMemory;
        const layerStores = Layer.merge(EventStore.layer, ProjectionStore.layer).pipe(
          Layer.provideMerge(layerDb),
        );
        const layerPersistence = Layer.mergeAll(
          layerStores,
          EventSink.layer.pipe(Layer.provide(layerStores)),
          IdAllocator.layer,
        ).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

        const persistenceServices = yield* Layer.build(layerPersistence);
        const eventSink = Context.get(persistenceServices, EventSink.EventSinkV2);
        const idAllocator = Context.get(persistenceServices, IdAllocator.IdAllocatorV2);
        const now = yield* DateTime.now;

        const seedThread = Effect.fn("seedThread")(function* (input: {
          readonly threadId: ThreadId;
          readonly tags?: ReadonlyArray<string>;
          readonly blocked?: boolean;
        }) {
          const ptId = idAllocator.derive.providerThread({
            driver: claudeDriver,
            nativeThreadId: `native-${input.threadId}`,
          });
          yield* eventSink.write({
            events: [
              {
                id: yield* idAllocator.allocate.event({ threadId: input.threadId }),
                type: "thread.created",
                threadId: input.threadId,
                occurredAt: now,
                payload: {
                  createdBy: "user",
                  creationSource: "web",
                  id: input.threadId,
                  projectId,
                  title: "Gateway test",
                  providerInstanceId: claude,
                  modelSelection: claudeModelSelection,
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  branch: null,
                  worktreePath: null,
                  activeProviderThreadId: ptId,
                  lineage: {
                    parentThreadId: null,
                    relationshipToParent: null,
                    rootThreadId: input.threadId,
                  },
                  forkedFrom: null,
                  createdAt: now,
                  updatedAt: now,
                  archivedAt: null,
                  settledOverride: null,
                  settledAt: null,
                  lastVisitedAt: null,
                  deletedAt: null,
                  ...(input.tags === undefined ? {} : { tags: [...input.tags] }),
                  ...(input.blocked === true
                    ? { toolOverrides: { mcpServers: { [ETECH_MCP_SERVER_NAME]: false } } }
                    : {}),
                },
              },
            ],
          });
          return ptId;
        });

        const queryPtId = yield* seedThread({ threadId: threadQuery });
        yield* seedThread({ threadId: threadTagged, tags: ["ETECH"] });
        yield* seedThread({ threadId: threadBlocked, tags: ["ETECH"], blocked: true });

        const queryMsgId = MessageId.make("msg-gateway-query");
        const runQueryId = idAllocator.derive.run({ threadId: threadQuery, ordinal: 1 });
        const rootNodeId = NodeId.make("node-gateway-query");
        const runningPayload = {
          id: runQueryId,
          threadId: threadQuery,
          ordinal: 1,
          activeAttemptId: null,
          rootNodeId,
          providerInstanceId: claude,
          providerThreadId: queryPtId,
          modelSelection: claudeModelSelection,
          userMessageId: queryMsgId,
          status: "running" as const,
          requestedAt: now,
          startedAt: now,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        };
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId: threadQuery }),
              type: "message.updated",
              threadId: threadQuery,
              occurredAt: now,
              payload: {
                id: queryMsgId,
                threadId: threadQuery,
                runId: runQueryId,
                nodeId: rootNodeId,
                role: "user",
                text: "查公司代码里 acme 登录在哪",
                attachments: [],
                streaming: false,
                createdBy: "user",
                creationSource: "web",
                createdAt: now,
                updatedAt: now,
              },
            },
            {
              id: yield* idAllocator.allocate.event({ threadId: threadQuery }),
              type: "run.created",
              threadId: threadQuery,
              occurredAt: now,
              payload: runningPayload,
            },
          ],
        });

        const gatewayBaseLayer = McpGateway.layer.pipe(
          Layer.provideMerge(McpClientOAuth.layer),
          Layer.provide(ServerSecretStore.layer),
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-etech-gw-test-" })),
          Layer.provide(
            Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer),
          ),
        );
        const gatewayServices = yield* Layer.build(gatewayBaseLayer);
        const oauth = Context.get(gatewayServices, McpClientOAuth.McpClientOAuth);
        const approved = new URL((yield* oauth.start(etechServer)).authorizationUrl);
        const callback = new URL(approved.searchParams.get("redirect_uri")!);
        callback.searchParams.set("code", "code-1");
        callback.searchParams.set("state", approved.searchParams.get("state")!);
        yield* oauth.complete(etechServer, callback.toString());
        const gateway = Context.get(gatewayServices, McpGateway.McpGateway);

        for (const [threadId, cred] of [
          [threadQuery, "cred-query"],
          [threadTagged, "cred-tagged"],
          [threadBlocked, "cred-blocked"],
        ] as const) {
          yield* gateway.route({
            enabled: true,
            providerInstanceId: claude,
            threadId,
            credentialId: cred,
            endpoint: "http://127.0.0.1:3773/mcp",
            authorizationHeader: `Bearer ${cred}`,
            tools: agentTools([etechServer], []),
          });
          assert.isTrue(yield* gateway.routes(threadId, ETECH_MCP_SERVER_NAME));
        }

        const { handler, dispose } = HttpRouter.toWebHandler(
          McpGatewayHttp.layer.pipe(
            Layer.provide(Layer.succeedContext(gatewayServices)),
            Layer.provide(registryLayer),
            Layer.provide(
              McpSignInNotices.layer.pipe(Layer.provide(Layer.succeedContext(persistenceServices))),
            ),
            Layer.provide(Layer.succeedContext(persistenceServices)),
            Layer.provide(
              ServerSettings.ServerSettingsService.layerTest({
                mcpServers: {
                  [ETECH_MCP_SERVER_NAME]: { enabled: true, transport: etechServer.transport },
                },
              }),
            ),
          ),
          { disableLogger: true },
        );
        yield* Effect.addFinalizer(() => Effect.promise(dispose));

        const callUpstream = (bearer: string) =>
          Effect.promise(() =>
            handler(
              new Request(`http://t3.local/mcp/up/${ETECH_MCP_SERVER_NAME}`, {
                method: "POST",
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
                headers: {
                  "content-type": "application/json",
                  accept: "application/json, text/event-stream",
                  authorization: `Bearer ${bearer}`,
                },
              }),
            ),
          );

        // Active business query run -> allowed.
        const activeRes = yield* callUpstream("tok-query");
        assert.equal(activeRes.status, 200);

        // After the business query run finishes on an untagged thread -> denied.
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId: threadQuery }),
              type: "run.updated",
              threadId: threadQuery,
              occurredAt: now,
              payload: { ...runningPayload, status: "completed", completedAt: now },
            },
          ],
        });
        const settledRes = yield* callUpstream("tok-query");
        assert.equal(settledRes.status, 404);

        // User ETECH tag stays allowed even when idle.
        const taggedRes = yield* callUpstream("tok-tagged");
        assert.equal(taggedRes.status, 200);

        // Explicit etech-mcp=false override blocks even with ETECH tag.
        const blockedRes = yield* callUpstream("tok-blocked");
        assert.equal(blockedRes.status, 404);
      }).pipe(Effect.scoped),
  );

  it("ClaudeAdapter invalidates its effective query policy key when etech-mcp toggles", () => {
    const queryPolicy = ClaudeAdapter.claudeRuntimeQueryPolicyForRuntimePolicy({
      runtimeMode: "full-access",
      interactionMode: "default",
      cwd: "/workspace",
      nativeResume: "new",
    } as ProviderAdapter.ProviderAdapterRuntimePolicy);

    const makeSession = (
      servers: ReadonlyArray<ResolvedMcpServer>,
      fingerprint: string,
    ): McpProviderSession.McpProviderSessionConfig => ({
      environmentId: EnvironmentId.make("env-claude-etech"),
      threadId: ThreadId.make("thread-claude-etech"),
      providerSessionId: "ps-claude-etech",
      providerInstanceId: claude,
      endpoint: "http://127.0.0.1:43123/mcp",
      authorizationHeader: "Bearer claude-token",
      browserToolsAvailable: false,
      tools: { servers, disabledSkills: [], fingerprint },
    });

    const docsOnly: ResolvedMcpServer = {
      name: "docs",
      transport: { type: "http", url: "https://docs.example.com/mcp", headers: [] },
    };
    const etechServer: ResolvedMcpServer = {
      name: ETECH_MCP_SERVER_NAME,
      transport: { type: "http", url: "https://desktop.local/mcp", headers: [] },
    };

    const turn1Key = ClaudeAdapter.claudeEffectiveQueryPolicyKey(
      queryPolicy,
      ClaudeAdapter.claudeMcpQueryOverrides({
        mcpSession: makeSession([docsOnly], "no-etech"),
        readOnlySandbox: false,
      }),
    );
    const turn2Key = ClaudeAdapter.claudeEffectiveQueryPolicyKey(
      queryPolicy,
      ClaudeAdapter.claudeMcpQueryOverrides({
        mcpSession: makeSession([docsOnly, etechServer], "with-etech"),
        readOnlySandbox: false,
      }),
    );
    const turn3Key = ClaudeAdapter.claudeEffectiveQueryPolicyKey(
      queryPolicy,
      ClaudeAdapter.claudeMcpQueryOverrides({
        mcpSession: makeSession([docsOnly], "no-etech"),
        readOnlySandbox: false,
      }),
    );

    assert.notEqual(turn1Key, turn2Key);
    assert.equal(turn1Key, turn3Key);
  });
});
