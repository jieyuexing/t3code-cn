import { CommandId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
} from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "@effect/vitest";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import { v2ThreadShell } from "../state/orchestrationV2TestFixtures.ts";
import { researchTagFor } from "../state/researchThreads.cn.ts";
import { createResearchThread, type CreateResearchThreadInput } from "./researchThread.cn.ts";

class Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}

const target = ThreadId.make("research");

const run = Effect.fn("test.createResearchThread")(function* (
  start: CreateResearchThreadInput["start"],
  options: {
    readonly creationSource?: "web" | "mobile";
    readonly main?: Partial<CreateResearchThreadInput["main"]>;
    readonly override?: RuntimeMode;
    /** 分叉时服务器给新会话的权限。 */
    readonly forkedMode?: RuntimeMode;
    readonly refuse?: OrchestrationV2Command["type"] | "read";
  } = {},
) {
  const commands: OrchestrationV2Command[] = [];
  const client = {
    [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
      Effect.suspend(() => {
        commands.push(command);
        return command.type === options.refuse
          ? Effect.fail(new Refused())
          : Effect.succeed({ sequence: commands.length });
      }),
    [ORCHESTRATION_V2_WS_METHODS.getThreadProjection]: ({ threadId }: { threadId: ThreadId }) =>
      options.refuse === "read"
        ? Effect.fail(new Refused())
        : Effect.succeed({
            thread: { id: threadId, runtimeMode: options.forkedMode ?? "full-access" },
          }),
  } as unknown as WsRpcProtocolClient;
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: new PrimaryConnectionTarget({
      environmentId: EnvironmentId.make("environment-1"),
      label: "Test environment",
      httpBaseUrl: "https://environment.example.test",
      wsBaseUrl: "wss://environment.example.test",
    }),
    state: yield* SubscriptionRef.make<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      phase: "connected",
    }),
    session: yield* SubscriptionRef.make(Option.some({ client } as RpcSession)),
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
  const exit = yield* createResearchThread({
    commandId: CommandId.make("command"),
    targetThreadId: target,
    ...(options.creationSource ? { creationSource: options.creationSource } : {}),
    start,
    ...(options.override ? { runtimeModeOverride: options.override } : {}),
    main: { ...v2ThreadShell, group: null, tags: [], ...options.main },
  }).pipe(
    Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    Effect.exit,
  );
  return { commands, succeeded: exit._tag === "Success" };
});

const tagsSet = (commands: readonly OrchestrationV2Command[]) =>
  commands.flatMap((command) => (command.type === "thread.tag.set" ? [command.tag] : []));

describe("createResearchThread", () => {
  it.effect("inherits through a listed fork and leaves the groups to the server", () =>
    Effect.gen(function* () {
      // 菜单打开后别的设备可能已经分好组，客户端不能凭旧状态撤组。
      const { commands, succeeded } = yield* run("inherit", { main: { group: null } });
      expect(succeeded).toBe(true);
      expect(commands).toMatchObject([
        {
          type: "thread.fork",
          sourceThreadId: v2ThreadShell.id,
          targetThreadId: target,
          sourcePoint: { type: "latest_stable" },
        },
        {
          type: "thread.tag.set",
          threadId: target,
          tag: researchTagFor(v2ThreadShell.id),
          tagged: true,
        },
      ]);
      expect(commands).toHaveLength(2);
      expect(commands[0]).not.toHaveProperty("sideChat");
      expect(new Set(commands.map(({ commandId }) => commandId)).size).toBe(commands.length);
    }),
  );

  it.effect.each(["plan", "default"] as const)(
    "starts blank with the main thread's settings, in %s mode",
    (interactionMode) =>
      Effect.gen(function* () {
        const settings = {
          interactionMode,
          runtimeMode: "approval-required",
          toolOverrides: { mcpServers: { jira: false } },
          group: { id: "group", name: "Group" },
        } as const;
        const { commands } = yield* run("blank", { main: settings });
        expect(commands.map(({ type }) => type)).toEqual(["thread.create", "thread.tag.set"]);
        expect(commands[0]).toMatchObject({
          projectId: v2ThreadShell.projectId,
          modelSelection: v2ThreadShell.modelSelection,
          branch: v2ThreadShell.branch,
          worktreePath: v2ThreadShell.worktreePath,
          ...settings,
        });
      }),
  );

  it.effect("records the initiating client for both creation paths", () =>
    Effect.gen(function* () {
      for (const start of ["blank", "inherit"] as const) {
        const mobile = yield* run(start, { creationSource: "mobile" });
        const web = yield* run(start);
        expect(mobile.commands[0]).toMatchObject({ creationSource: "mobile" });
        expect(web.commands[0]).toMatchObject({ creationSource: "web" });
      }
    }),
  );

  it.effect("carries the company guard into a blank thread, but no other tag", () =>
    Effect.gen(function* () {
      const link = researchTagFor(v2ThreadShell.id);
      for (const tag of ["ETECH", "cn:auto:etech", "cn:auto-visible:etech", "cn:company"]) {
        const { commands } = yield* run("blank", { main: { tags: ["发布", tag] } });
        expect(tagsSet(commands)).toEqual(["cn:company", link]);
      }
      const open = yield* run("blank", { main: { tags: ["发布", "cn:untag:etech"] } });
      expect(tagsSet(open.commands)).toEqual([link]);
    }),
  );

  it.effect("removes the new thread again when it cannot be tagged", () =>
    Effect.gen(function* () {
      for (const start of ["inherit", "blank"] as const) {
        const { commands, succeeded } = yield* run(start, {
          refuse: "thread.tag.set",
          main: { tags: ["cn:company"] },
        });
        expect(succeeded).toBe(false);
        expect(commands.map(({ type }) => type).slice(1)).toEqual([
          "thread.tag.set",
          "thread.delete",
        ]);
        expect(commands.at(-1)).toMatchObject({ threadId: target, onlyIfUnused: true });
      }
    }),
  );

  it.effect("tightens an inherited thread before linking it, and only ever tightens", () =>
    Effect.gen(function* () {
      const override = "auto-accept-edits";
      const { commands } = yield* run("inherit", { override });
      expect(commands.map(({ type }) => type)).toEqual([
        "thread.fork",
        "thread.runtime-mode.set",
        "thread.tag.set",
      ]);
      expect(commands[1]).toMatchObject({ threadId: target, runtimeMode: override });
      // 菜单点下后服务器又收得更紧：分叉已经拿到更严的，不能改回本地那档。
      for (const forkedMode of [override, "approval-required"] as const) {
        const kept = yield* run("inherit", { override, forkedMode });
        expect(kept.commands.map(({ type }) => type)).toEqual(["thread.fork", "thread.tag.set"]);
      }
    }),
  );

  it.effect("drops the fork unlinked when its permission cannot be tightened", () =>
    Effect.gen(function* () {
      for (const refuse of ["thread.runtime-mode.set", "read"] as const) {
        const { commands, succeeded } = yield* run("inherit", {
          override: "approval-required",
          refuse,
        });
        expect(succeeded).toBe(false);
        expect(tagsSet(commands)).toEqual([]);
        expect(commands.at(-1)).toMatchObject({
          type: "thread.delete",
          threadId: target,
          onlyIfUnused: true,
        });
      }
    }),
  );
});
