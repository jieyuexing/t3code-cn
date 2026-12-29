// fork: 人工研究子会话的新建。沿用现有命令；服务端只在分叉时去掉来源的关联标签。
import { CommandId, type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type ThreadGroup,
} from "@t3tools/contracts/orchestrationV2";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  isRuntimeModeAbove,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@t3tools/contracts/providerPolicy";
import { type ThreadToolOverrides } from "@t3tools/contracts/agentTools";
import * as Effect from "effect/Effect";

import { request } from "../rpc/client.ts";
import {
  COMPANY_MARKER_TAG,
  carriesCompanyData,
  researchBrief,
  researchTagFor,
} from "../state/researchThreads.cn.ts";
import { resendAfterSocketLoss } from "./commands.ts";

export interface CreateResearchThreadInput {
  readonly commandId: CommandId;
  readonly creationSource?: "web" | "mobile";
  readonly targetThreadId: ThreadId;
  /** `inherit` 从主会话最近的稳定点分叉；`blank` 只沿用工作区和设置。 */
  readonly start: "inherit" | "blank";
  /** 发起端本地选的权限比服务器上的更严时才传。继承方式据此收紧新会话，不动主会话。 */
  readonly runtimeModeOverride?: RuntimeMode | undefined;
  readonly main: {
    readonly id: ThreadId;
    readonly projectId: ProjectId;
    readonly modelSelection: ModelSelection;
    /** 主会话此刻的有效权限，已经算上发起端本地更严的选择。 */
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: ProviderInteractionMode;
    readonly branch: string | null;
    readonly worktreePath: string | null;
    readonly toolOverrides?: ThreadToolOverrides | undefined;
    readonly group?: ThreadGroup | null | undefined;
    /** 主会话的全部标签，只用来判断要不要带上公司资料保护；业务标签不复制。 */
    readonly tags: readonly string[];
  };
}

const send = (command: OrchestrationV2Command) =>
  resendAfterSocketLoss(request(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, command));

const readProjection = (threadId: ThreadId) =>
  request(ORCHESTRATION_V2_WS_METHODS.getThreadProjection, {
    threadId,
    acceptPrunedOffWindowMessages: true,
  });

/** 分叉按服务器此刻的权限来。别的设备可能刚收得更紧，所以先看新会话实际拿到的，只往严里改。 */
const tighten = Effect.fnUntraced(function* (
  threadId: ThreadId,
  runtimeMode: RuntimeMode,
  commandId: CommandId,
) {
  const { thread } = yield* readProjection(threadId);
  if (!isRuntimeModeAbove(thread.runtimeMode, runtimeMode)) return;
  yield* send({ type: "thread.runtime-mode.set", commandId, threadId, runtimeMode });
});

export const createResearchThread = Effect.fn("EnvironmentCommands.createResearchThread")(
  function* (input: CreateResearchThreadInput) {
    const { main, targetThreadId } = input;
    const step = (name: string) => CommandId.make(`${input.commandId}:${name}`);
    yield* send(
      input.start === "inherit"
        ? {
            type: "thread.fork",
            commandId: input.commandId,
            createdBy: "user",
            creationSource: input.creationSource ?? "web",
            sourceThreadId: main.id,
            targetThreadId,
            sourcePoint: { type: "latest_stable" },
            keepSourceGrouping: true,
          }
        : {
            type: "thread.create",
            commandId: input.commandId,
            createdBy: "user",
            creationSource: input.creationSource ?? "web",
            threadId: targetThreadId,
            projectId: main.projectId,
            // oxlint-disable-next-line t3code/no-untranslated-copy -- 服务端按这个标题判断“还没起名”，首条消息会换成正式标题
            title: "New thread",
            modelSelection: main.modelSelection,
            runtimeMode: main.runtimeMode,
            interactionMode: main.interactionMode,
            branch: main.branch,
            worktreePath: main.worktreePath,
            ...(main.toolOverrides ? { toolOverrides: main.toolOverrides } : {}),
            ...(main.group ? { group: main.group } : {}),
          },
    );
    // 保护标记先写：写不上就撤掉新会话，不留下没有保护的副本。分叉由服务端按来源继承。
    const tags = [
      ...(input.start === "blank" && carriesCompanyData(main.tags) ? [COMPANY_MARKER_TAG] : []),
      researchTagFor(main.id),
    ];
    yield* Effect.gen(function* () {
      if (input.start === "inherit" && input.runtimeModeOverride !== undefined) {
        yield* tighten(targetThreadId, input.runtimeModeOverride, step("runtime-mode"));
      }
      yield* Effect.forEach(
        tags,
        (tag, index) =>
          send({
            type: "thread.tag.set",
            commandId: step(`tag-${index}`),
            threadId: targetThreadId,
            tag,
            tagged: true,
          }),
        { discard: true },
      );
    }).pipe(
      Effect.tapCause(() =>
        send({
          type: "thread.delete",
          commandId: step("discard"),
          threadId: targetThreadId,
          onlyIfUnused: true,
        }).pipe(Effect.ignore),
      ),
    );
  },
);

/** 只读主会话最近的消息，给“仅带摘要”用。 */
export const readResearchBrief = Effect.fn("EnvironmentCommands.readResearchBrief")(
  function* (input: { readonly threadId: ThreadId }) {
    const projection = yield* readProjection(input.threadId);
    return researchBrief(projection.messages);
  },
);
