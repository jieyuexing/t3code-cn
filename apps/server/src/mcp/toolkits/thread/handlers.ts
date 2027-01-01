// oxlint-disable effecttsgo/node-builtin-import -- Synchronous token generation for group previews.
import * as NodeCrypto from "node:crypto";

import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import { isThreadGroupLead } from "@t3tools/contracts/orchestrationV2";
import { carriesCompanyData, researchTagFor } from "@t3tools/contracts/threadTags";
import {
  canBeGroupMember,
  groupMemberBusy,
  groupMemberMatches,
  groupMemberProcessed,
} from "../../../orchestration-v2/threadGroups.ts";
import { assertSameLink, fencingLinkOrigin } from "../../linkOrigin.ts";
import { graphemePrefixByCodePoints } from "@t3tools/shared/graphemes";

import {
  type CommandId,
  MessageId,
  type RuntimeRequestId,
  type RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2Command,
} from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ProviderUserInputAnswers } from "@t3tools/contracts/providerPolicy";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { findProviderModel } from "@t3tools/shared/listedModels";
import { findProviderOptionConflict, modelSelectionCommandType } from "@t3tools/shared/model";
import { topOfPinnedRunOrderKey } from "@t3tools/shared/pinOrderKey";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  assertTargetWithinLimits,
  dispatchFailure,
  newCommandId,
  readCaller,
  readThread,
  unavailable,
} from "../../threadAccess.ts";
import { providerOptionDescriptors, refuseAgentModePick } from "../../delegatedTaskModes.ts";
import { firstLineTitle } from "../../firstLineTitle.ts";
import * as RemoteDelegation from "../../../peer/RemoteDelegation.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import { withVisibleDel } from "../../../orchestration-v2/ContextHandoffDelivery.ts";
import type * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../../../orchestration-v2/ThreadMessageIntake.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as ScheduledTasks from "../../../scheduledTasks/ScheduledTaskService.ts";
import { queuedRunsInDeliveryOrder } from "../../../orchestration-v2/QueuedRunOrder.ts";
import { rejectionText } from "../../../orchestration-v2/runOutput.ts";
import { ThreadToolkit } from "./tools.ts";

function cutQueuedText(text: string, limit: number) {
  const kept = graphemePrefixByCodePoints(text, limit);
  return { text: kept, truncated: kept.length < text.length };
}

export function queueEntry(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
  runId: RunId,
  limit: number,
) {
  const run = projection.runs.find((run) => run.id === runId && run.status === "queued");
  const message = projection.messages.find((message) => message.id === run?.userMessageId);
  if (run === undefined || message === undefined) return undefined;
  return { queuedRunId: run.id, ...cutQueuedText(withVisibleDel(message.text), limit) };
}
const dispatch = Effect.fn("mcp.dispatchThreadCommand")(function* (
  threadId: ThreadId | undefined,
  command: (common: { commandId: CommandId; threadId: ThreadId }) => OrchestrationV2Command,
) {
  const { threads, projection } = yield* readThread(threadId);
  const result = yield* threads
    .dispatch(command({ commandId: yield* newCommandId(), threadId: projection.thread.id }))
    .pipe(Effect.mapError(dispatchFailure));
  return { sequence: result.sequence };
});

/**
 * Places an agent pin at the top of the Pinned section, as a client pin is placed.
 * Without a key the sidebar sorts the pin below every keyed pin. Ordering is
 * best effort: if the index cannot be read, the pin still lands, keyless.
 */
const topOfPinnedRunKey = Effect.fn("mcp.topOfPinnedRunKey")(function* (
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "listActiveShellIndex">,
) {
  const index = yield* threads.listActiveShellIndex().pipe(Effect.orElseSucceed(() => null));
  if (index === null) return undefined;
  const pinnedKeys = index.flatMap((entry) => (entry.pinnedAt == null ? [] : [entry.pinOrderKey]));
  return topOfPinnedRunOrderKey(pinnedKeys) ?? undefined;
});

const decodeQuotedQuestionId = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String));

function unwrapQuotedQuestionId(key: string, questionIds: ReadonlySet<string>): string | undefined {
  if (key.length < 2 || !key.startsWith('"') || !key.endsWith('"')) return undefined;
  const parsed = decodeQuotedQuestionId(key);
  if (Option.isSome(parsed) && questionIds.has(parsed.value)) {
    return parsed.value;
  }
  const stripped = key.slice(1, -1);
  return questionIds.has(stripped) ? stripped : undefined;
}

/**
 * Some MCP tool-call harnesses (such as Antigravity/Gemini) wrap non-identifier object keys
 * like `"0"` or full-sentence question IDs in literal double quotes (`"\"0\""`).
 * When a key does not match a pending question ID directly, unwrap one pair of quotes if doing so
 * unambiguously matches a question ID not already answered directly.
 */
export function normalizeAnswerKeys(
  answers: ProviderUserInputAnswers,
  questionIds: ReadonlySet<string>,
): ProviderUserInputAnswers {
  const remapped = new Map<string, string>();
  const targetCounts = new Map<string, number>();

  for (const key of Object.keys(answers)) {
    if (questionIds.has(key)) continue;
    const unwrapped = unwrapQuotedQuestionId(key, questionIds);
    if (unwrapped === undefined || Object.hasOwn(answers, unwrapped)) continue;
    remapped.set(key, unwrapped);
    targetCounts.set(unwrapped, (targetCounts.get(unwrapped) ?? 0) + 1);
  }

  if (remapped.size === 0) return answers;

  let changed = false;
  const normalized = Object.fromEntries(
    Object.entries(answers).map(([key, value]) => {
      const target = remapped.get(key);
      if (target !== undefined && targetCounts.get(target) === 1) {
        changed = true;
        return [target, value] as const;
      }
      return [key, value] as const;
    }),
  );
  return changed ? normalized : answers;
}

const readQuestion = Effect.fn("mcp.readQuestion")(function* (input: {
  threadId?: ThreadId | undefined;
  requestId: RuntimeRequestId;
}) {
  const context = yield* readThread(input.threadId, ["runtimeRequests", "turnItems"], {
    turnItemRequestIds: [input.requestId],
  });
  const request = context.projection.runtimeRequests.find(
    (request) => request.id === input.requestId && request.kind === "user_input",
  );
  const item = context.projection.turnItems.find(
    (item) => item.type === "user_input_request" && item.requestId === input.requestId,
  );
  if (request === undefined || item?.type !== "user_input_request")
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "The pending user-input request was not found.",
    });
  if (request.status !== "pending")
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        request.status === "resolved"
          ? "The user-input request was already answered."
          : `The user-input request is no longer pending (${request.status}).`,
    });
  return { ...context, request, item };
});
/** A field the chosen action needs. `null` counts as given, as in `beforeRunId: null`. */
const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `This action needs \`${name}\`.`,
        }),
      )
    : Effect.succeed(value);
const writesThread = <P extends { readonly threadId?: ThreadId | undefined }, A, E, R>(
  handle: (params: P) => Effect.Effect<A, E, R>,
) => McpToolAccess.writesThreads((params: P) => [params.threadId], handle);

// The tool is hidden while the setting is off. A call that still arrives is refused here too.
const threadGroupsOn = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) =>
    scope.threadGroups === true
      ? Effect.void
      : Effect.fail(
          new OrchestratorMcpFailure({
            code: "capability_denied",
            message:
              "Thread groups is off on this machine. The user can turn it on in its Settings → Labs.",
          }),
        ),
  ),
);

type GroupInput = typeof ThreadToolkit.tools.t3_thread_group.parametersSchema.Type;
const groupPreviewLifetimeMs = 5 * 60_000;
const groupPreviewLimit = 512;
const groupPreviews = new Map<string, { readonly binding: string; readonly expiresAt: number }>();

function issueGroupPreview(binding: string, now: number): string {
  const digest = NodeCrypto.randomBytes(32).toString("hex");
  if (groupPreviews.size >= groupPreviewLimit) {
    const oldest = groupPreviews.keys().next();
    if (!oldest.done) groupPreviews.delete(oldest.value);
  }
  groupPreviews.set(digest, { binding, expiresAt: now + groupPreviewLifetimeMs });
  return digest;
}

function consumeGroupPreview(digest: string, binding: string, now: number): boolean {
  const preview = groupPreviews.get(digest);
  if (preview === undefined) return false;
  if (preview.expiresAt <= now) {
    groupPreviews.delete(digest);
    return false;
  }
  if (preview.binding !== binding) return false;
  return groupPreviews.delete(digest);
}

const groupReadAction = (input: GroupInput) =>
  input.action === "members" ||
  input.action === "summary" ||
  input.action === "preview_settle" ||
  input.action === "preview_restore";
const groupOperationError = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const groupLeadOperation = Effect.fn("mcp.groupLeadOperation")(function* (input: GroupInput) {
  yield* threadGroupsOn;
  const context = yield* readCaller();
  const { caller, scope, threads } = context;
  if (
    caller === undefined ||
    !canBeGroupMember(caller) ||
    !isThreadGroupLead(caller) ||
    caller.group == null
  ) {
    return yield* groupOperationError(
      "This action requires the current group lead in this environment.",
    );
  }
  const groupId = caller.group.id;
  const includeSubgroups = input.includeSubgroups === true;
  const base = { leadThreadId: caller.id, groupId };
  const company = carriesCompanyData(caller.tags ?? []);
  const allowedTarget = (target: NonNullable<typeof caller>) =>
    (!carriesCompanyData(target.tags ?? []) || company) && canBeGroupMember(target);
  const validateTarget = (target: NonNullable<typeof caller>) =>
    assertSameLink(context, target).pipe(
      Effect.andThen(assertTargetWithinLimits(context.limits, target, scope.client)),
    );
  const previewBinding = (
    mode: "settle" | "restore",
    members: readonly {
      readonly threadId: ThreadId;
      readonly groupId: string | null;
    }[],
  ) =>
    canonicalJsonDigest({
      environmentId: scope.environmentId,
      callerNamespace: scope.requestNamespace,
      ...base,
      includeSubgroups,
      mode,
      members,
    });
  const preview = input.action === "preview_settle" || input.action === "preview_restore";

  if (groupReadAction(input)) {
    const { threads: candidates } = yield* threads
      .getShellSnapshot({ location: "active" })
      .pipe(Effect.mapError(unavailable));
    const groups = candidates.flatMap(({ group }) => (group == null ? [] : [group]));
    const requested = input.threadIds === undefined ? null : new Set(input.threadIds);
    const seen = new Set<ThreadId>([caller.id]);
    const members = [];
    for (const target of candidates) {
      if (
        seen.has(target.id) ||
        (requested !== null && !requested.has(target.id)) ||
        !allowedTarget(target) ||
        !groupMemberMatches(target.group, groupId, includeSubgroups, groups) ||
        !(yield* Effect.isSuccess(validateTarget(target)))
      )
        continue;
      seen.add(target.id);
      members.push({
        threadId: target.id,
        groupId: target.group?.id ?? null,
        title: target.title,
        link: McpInvocationContext.threadLinkFor(scope, target.id, target.title),
        processed: groupMemberProcessed(target),
        busy: groupMemberBusy(target),
        groupLead: isThreadGroupLead(target),
      });
    }
    if (!preview) return { ...base, members };
    const restore = input.action === "preview_restore";
    const selected = members.filter(
      (member) => !member.busy && !member.groupLead && member.processed === restore,
    );
    if (selected.length > 100) {
      return yield* groupOperationError(
        "More than 100 eligible members. Preview a subset with threadIds.",
      );
    }
    const approved = selected.map(({ threadId, groupId }) => ({ threadId, groupId }));
    return {
      ...base,
      members: selected,
      approval: {
        members: approved,
        digest: issueGroupPreview(
          previewBinding(restore ? "restore" : "settle", approved),
          yield* Clock.currentTimeMillis,
        ),
      },
    };
  }

  const fencedSessionId = fencingLinkOrigin(context)?.sessionId;
  const targetScope = (memberGroupId: string | null) => ({
    threadId: caller.id,
    groupId,
    includeSubgroups,
    memberGroupId,
    ...(fencedSessionId === undefined ? {} : { fencedSessionId }),
  });
  if (input.action === "settle_members" || input.action === "restore_members") {
    const restore = input.action === "restore_members";
    const approval = input.approval;
    if (
      approval === undefined ||
      !consumeGroupPreview(
        approval.digest,
        previewBinding(restore ? "restore" : "settle", approval.members),
        yield* Clock.currentTimeMillis,
      )
    ) {
      return yield* groupOperationError(
        "Use a fresh, unused approval from a matching preview of this group and environment.",
      );
    }
    const changed: ThreadId[] = [];
    const skipped: { threadId: ThreadId; reason: string }[] = [];
    const seen = new Set<ThreadId>();
    for (const member of approval.members) {
      if (seen.has(member.threadId)) continue;
      seen.add(member.threadId);
      const lookup = yield* threads.getThreadShell(member.threadId).pipe(Effect.result);
      const target = lookup._tag === "Success" ? lookup.success : null;
      if (
        target === null ||
        !allowedTarget(target) ||
        !(yield* Effect.isSuccess(validateTarget(target)))
      ) {
        skipped.push({
          threadId: member.threadId,
          reason: "Unavailable or outside your permissions.",
        });
        continue;
      }
      const common = {
        commandId: yield* newCommandId(),
        threadId: member.threadId,
        groupLeadScope: targetScope(member.groupId),
      };
      const outcome = yield* threads
        .dispatch(
          restore
            ? { ...common, type: "thread.unsettle", reason: "user" }
            : { ...common, type: "thread.settle" },
        )
        .pipe(Effect.mapError(dispatchFailure), Effect.result);
      if (outcome._tag === "Success") changed.push(member.threadId);
      else skipped.push({ threadId: member.threadId, reason: outcome.failure.message });
    }
    return { ...base, changed, skipped };
  }

  const id = yield* required(input.threadId, "threadId");
  const target = yield* threads.getThreadShell(id).pipe(Effect.mapError(unavailable));
  if (target === null || !allowedTarget(target)) {
    return yield* groupOperationError("The member is unavailable or outside your permissions.");
  }
  yield* validateTarget(target);
  const common = { threadId: target.id, commandId: yield* newCommandId() };
  const result = yield* threads
    .dispatch(
      input.action === "join_member"
        ? {
            ...common,
            type: "thread.group.set",
            group: caller.group,
            expectedGroup: null,
            groupLeadScope: targetScope(null),
          }
        : {
            ...common,
            type: "thread.tag.set",
            tag: researchTagFor(caller.id),
            tagged: input.action === "associate_member",
            groupLeadScope: targetScope(target.group?.id ?? null),
          },
    )
    .pipe(Effect.mapError(dispatchFailure));
  return { sequence: result.sequence };
});

export const layer = McpToolAccess.toLayer(ThreadToolkit, {
  run_scheduled_task_now: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const scheduler = yield* ScheduledTasks.ScheduledTaskService;
      const { tasks } = yield* scheduler.list().pipe(Effect.mapError(unavailable));
      if (!tasks.some((task) => task.id === input.taskId))
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "The scheduled task was not found.",
        });
      const { task, threadId } = yield* scheduler
        .runNow({ id: input.taskId })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
          ),
        );
      const scope = yield* McpInvocationContext.McpInvocationContext;
      return {
        taskId: task.id,
        threadId,
        ...(threadId === null
          ? {}
          : {
              link: McpInvocationContext.threadLinkFor(scope, threadId),
            }),
        lastRunStatus:
          task.lastRunStatus === "succeeded" && (task.lastRunQueued || task.lastRunInProgress)
            ? "running"
            : task.lastRunStatus,
        ...(task.lastRunQueued ? { lastRunQueued: true } : {}),
        lastRunError: task.lastRunError,
        runCount: task.runCount,
        nextRunAt: task.nextRunAt,
      };
    }),
  ),
  t3_thread_search: McpToolAccess.readsHistory((input) =>
    Effect.gen(function* () {
      const { caller } = yield* readCaller();
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threadSearch = yield* ThreadSearch.ThreadSearch;
      const { matches } = yield* threadSearch
        .searchThreads({ ...input, projectId: input.projectId ?? caller?.projectId })
        .pipe(Effect.mapError(unavailable));
      return {
        currentThreadId: scope.thread?.threadId ?? null,
        matches: matches.map((match) => {
          const title = withVisibleDel(match.title);
          return {
            ...match,
            title,
            link: McpInvocationContext.threadLinkFor(scope, match.threadId, title),
            ...(match.snippet === undefined ? {} : { snippet: withVisibleDel(match.snippet) }),
          };
        }),
      };
    }),
  ),
  t3_thread_transfer: McpToolAccess.either(
    (input) => input.action === "status",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const { projection } = yield* readThread(input.threadId, ["contextTransfers"]);
        return {
          transfers: projection.contextTransfers.map(
            ({ id, sourceThreadId, targetThreadId, status }) => ({
              id,
              sourceThreadId,
              targetThreadId,
              status,
            }),
          ),
        };
      }),
    ),
    McpToolAccess.writesThreads(
      (input) => [input.threadId, input.targetThreadId],
      (input) =>
        Effect.gen(function* () {
          const sourcePoint = input.sourcePoint ?? { type: "latest_stable" as const };
          const { threads, projection } = yield* readThread(input.threadId);
          const commandId = yield* newCommandId();
          if (input.action === "merge_back") {
            const targetThreadId = yield* required(input.targetThreadId, "targetThreadId");
            yield* readThread(targetThreadId);
            const result = yield* threads
              .dispatch({
                type: "thread.merge_back",
                commandId,
                sourceThreadId: projection.thread.id,
                targetThreadId,
                sourcePoint,
                createdBy: "agent",
                creationSource: "mcp",
              })
              .pipe(Effect.mapError(dispatchFailure));
            return { sequence: result.sequence, targetThreadId };
          }
          const targetThreadId = ThreadId.make(`${commandId}:fork`);
          const title = firstLineTitle(input.title);
          const result = yield* threads
            .dispatch({
              type: "thread.fork",
              commandId,
              sourceThreadId: projection.thread.id,
              targetThreadId,
              sourcePoint,
              ...(title === undefined ? {} : { title }),
              createdBy: "agent",
              creationSource: "mcp",
            })
            .pipe(Effect.mapError(dispatchFailure));
          return { sequence: result.sequence, targetThreadId };
        }),
    ),
  ),
  t3_thread_configure: McpToolAccess.either(
    (input) => input.modelSelection === undefined,
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const {
          projection: { thread },
        } = yield* readThread(input.threadId);
        return {
          threadId: thread.id,
          modelSelection: thread.modelSelection,
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
        };
      }),
    ),
    writesThread((input) =>
      Effect.gen(function* () {
        const modelSelection = yield* required(input.modelSelection, "modelSelection");
        const {
          threads,
          projection: { thread },
        } = yield* readThread(input.threadId);
        const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
        const provider = providers.find(
          (candidate) => candidate.instanceId === modelSelection.instanceId,
        );
        const conflict =
          provider &&
          findProviderOptionConflict(
            findProviderModel(provider, modelSelection.model)?.capabilities?.optionDescriptors ??
              [],
            modelSelection.options ?? [],
          );
        if (conflict) {
          const [left, right] = conflict;
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Model ${modelSelection.model} rejected options: ${left.id}=${left.value} cannot run with ${right.id}=${right.value}.`,
          });
        }
        yield* refuseAgentModePick({
          callerRuntimeMode: (yield* readCaller()).limits.runtimeMode,
          picked: modelSelection.options,
          descriptors: providerOptionDescriptors(provider),
          held:
            thread.modelSelection.instanceId === modelSelection.instanceId
              ? thread.modelSelection.options
              : undefined,
        });
        const type = modelSelectionCommandType(thread.providerInstanceId, modelSelection);
        const result = yield* threads
          .dispatch({ type, threadId: thread.id, commandId: yield* newCommandId(), modelSelection })
          .pipe(Effect.mapError(dispatchFailure));
        return { sequence: result.sequence };
      }),
    ),
  ),
  t3_pending_request: McpToolAccess.afterForwarding(
    McpToolAccess.either(
      (input) => input.action !== "respond",
      McpToolAccess.reads((input) =>
        Effect.gen(function* () {
          if (input.action === "list") {
            const { projection } = yield* readThread(input.threadId, ["runtimeRequests"], {
              runtimeRequestStatuses: ["pending"],
            });
            return {
              requestIds: projection.runtimeRequests
                .filter((request) => request.kind === "user_input" && request.status === "pending")
                .map((request) => request.id),
            };
          }
          const requestId = yield* required(input.requestId, "requestId");
          const { item } = yield* readQuestion({ threadId: input.threadId, requestId });
          return { requestId, questions: item.questions };
        }),
      ),
      writesThread((input) =>
        Effect.gen(function* () {
          const requestId = yield* required(input.requestId, "requestId");
          const answers = yield* required(input.answers, "answers");
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const answeredBy = McpInvocationContext.callerThread(scope);
          const { threads, projection, item } = yield* readQuestion({
            threadId: input.threadId,
            requestId,
          });
          const questionIds = new Set(item.questions.map((question) => question.id));
          const { sequence, storedEvents } = yield* threads
            .dispatch({
              type: "runtime-request.respond",
              threadId: projection.thread.id,
              commandId: yield* newCommandId(),
              requestId,
              answers: normalizeAnswerKeys(answers, questionIds),
              createdBy: "agent",
              creationSource: "mcp",
              ...(answeredBy === undefined ? {} : { answeredBy }),
            })
            .pipe(Effect.mapError(dispatchFailure));
          if (scope.client?.linked !== true) return { sequence };
          const events = storedEvents.map(({ event }) => event);
          const run = events.find((event) => event.type === "run.created")?.payload;
          const message = events
            .filter((event) => event.type === "message.updated")
            .find(({ payload }) => payload.id === run?.userMessageId)?.payload;
          if (run === undefined || message === undefined) return { sequence };
          return {
            sequence,
            started: { runId: run.id, status: run.status, message: message.text },
          };
        }),
      ),
    ),
    // The answer started its run on the other machine. Only this side can record it as a task.
    ({ threadId, requestId }, environmentId, answered) =>
      Effect.gen(function* () {
        if (
          !("started" in answered) ||
          answered.started === undefined ||
          threadId === undefined ||
          requestId === undefined
        )
          return answered;
        const { runId, status, message } = answered.started;
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const remote = yield* RemoteDelegation.RemoteDelegation;
        const { taskId } = yield* remote.followUp(
          scope,
          environmentId,
          { message, answeredRequestId: requestId },
          {
            threadId,
            messageId: MessageId.make(`async-answer:${requestId}`),
            runId,
            status,
            delivery: status === "queued" ? "queued" : "started",
          },
        );
        return { sequence: answered.sequence, ...(taskId === undefined ? {} : { taskId }) };
      }),
  ),
  t3_submit_output: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, threads } = yield* readCaller();
      if (scope.thread === undefined) return yield* unavailable();
      return yield* threads
        .submitRunOutput({
          threadId: scope.thread.threadId,
          commandId: yield* newCommandId(),
          json: input.json,
        })
        .pipe(
          Effect.mapError((error) =>
            error._tag === "ThreadManagementRunOutputRejectedError"
              ? new OrchestratorMcpFailure({
                  code: "invalid_request",
                  // The agent wrote the value, so it is told what in it did not fit.
                  message: rejectionText(error),
                })
              : unavailable(),
          ),
        );
    }),
  ),
  t3_thread_delegation_claims: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        if (scope.client?.linked !== true)
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: "Only a linked environment can review the threads that claim its parents.",
          });
        const remote = yield* RemoteDelegation.RemoteDelegation;
        return yield* remote.delegationClaims(scope, input);
      }),
    // The service keeps a fenced link to the threads it started.
    { linkedCallers: "allowed" },
  ),
  t3_queue: McpToolAccess.either(
    (input) => input.action === "list" || input.action === "read",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const { threads, projection: queued } = yield* readThread(input.threadId, ["runs"], {
          runStatuses: input.action === "list" ? ["queued", "running"] : ["queued"],
        });
        const messages = yield* threads
          .getMessagesById(
            queued.thread.id,
            queued.runs.filter((run) => run.status === "queued").map((run) => run.userMessageId),
          )
          .pipe(Effect.mapError(unavailable));
        const projection = { runs: queued.runs, messages: [...messages.values()] };
        if (input.action === "list") {
          const active = queued.runs.find((run) => run.status === "running");
          const runs = queuedRunsInDeliveryOrder(projection);
          const cursor = input.cursor ?? 0;
          const end = cursor + (input.limit ?? 20);
          return {
            ...(active?.activeAttemptId
              ? { targetRunId: active.id, restartForSkillAttemptId: active.activeAttemptId }
              : {}),
            items: runs.slice(cursor, end).flatMap((run) => {
              const entry = queueEntry(projection, run.id, 1000);
              return entry === undefined ? [] : [entry];
            }),
            nextCursor: end < runs.length ? end : null,
          };
        }
        const queuedRunId = yield* required(input.queuedRunId, "queuedRunId");
        return (
          queueEntry(projection, queuedRunId, 16000) ??
          (yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "The queued message was not found.",
          }))
        );
      }),
    ),
    writesThread((input) =>
      Effect.gen(function* () {
        const runId = yield* required(input.queuedRunId, "queuedRunId");
        switch (input.action) {
          case "edit": {
            const text = yield* required(input.text, "text");
            const { threads, projection } = yield* readThread(input.threadId);
            // An agent must not turn a person's queued message into a provider sign-out.
            const command = yield* ThreadMessageIntake.withQueuedAttachmentsOnSignOutText({
              type: "queued-run.edit",
              commandId: yield* newCommandId(),
              threadId: projection.thread.id,
              runId,
              text,
            }).pipe(
              Effect.mapError((error) =>
                error._tag === "EnvironmentAuthorizationError"
                  ? new OrchestratorMcpFailure({
                      code: "invalid_request",
                      message: "A queued message cannot be edited into a provider sign-out.",
                    })
                  : dispatchFailure(error),
              ),
            );
            const result = yield* threads
              .dispatch({ ...command, keepContextLinks: true })
              .pipe(Effect.mapError(dispatchFailure));
            return { sequence: result.sequence };
          }
          case "reorder": {
            const beforeRunId = yield* required(input.beforeRunId, "beforeRunId");
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-run.reorder",
              runId,
              beforeRunId,
            }));
          }
          case "promote_to_steer": {
            const { restartForSkillAttemptId } = input;
            const targetRunId =
              restartForSkillAttemptId === undefined
                ? input.targetRunId
                : yield* required(input.targetRunId, "targetRunId");
            if (targetRunId === undefined) {
              const { threads, projection } = yield* readThread(input.threadId);
              const steered = yield* threads
                .steerQueuedRun({
                  threadId: projection.thread.id,
                  commandId: yield* newCommandId(),
                  queuedRunId: runId,
                })
                .pipe(Effect.mapError(dispatchFailure));
              if (steered) return { delivery: "steered" as const };
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message:
                  "The thread has no running turn that can take this message now, so it stays queued.",
              });
            }
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-message.promote-to-steer",
              queuedRunId: runId,
              targetRunId,
              ...(restartForSkillAttemptId === undefined ? {} : { restartForSkillAttemptId }),
            }));
          }
          default:
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-run.cancel",
              runId,
            }));
        }
      }),
    ),
  ),
  t3_thread_organize: writesThread((input) =>
    Effect.gen(function* () {
      const { threads, projection, caller } = yield* readThread(input.threadId);
      const common = { commandId: yield* newCommandId(), threadId: projection.thread.id };
      const byOwnAgent = caller?.id === projection.thread.id;
      if (input.action === "settle" || (input.action === "archive" && byOwnAgent)) {
        return yield* threads
          .closeThread({
            ...common,
            action: input.action,
            byOwnAgent,
            groupLeadActorThreadId: caller?.id ?? null,
          })
          .pipe(Effect.mapError(dispatchFailure));
      }
      let command: OrchestrationV2Command;
      switch (input.action) {
        case "archive":
          command = {
            ...common,
            type: "thread.archive",
            groupLeadActorThreadId: caller?.id ?? null,
          };
          break;
        case "snooze":
          command = {
            ...common,
            type: "thread.snooze",
            snoozedUntil: input.snoozedUntil ?? INDEFINITE_SNOOZE_UNTIL,
          };
          break;
        case "unsnooze":
        case "unsettle":
          command = { ...common, type: `thread.${input.action}`, reason: "user" };
          break;
        case "mark_unread":
          command = { ...common, type: "thread.mark-unread" };
          break;
        case "pin": {
          // Always send a key, as the client does: the reducer ignores it for a
          // thread that is already pinned, and a projection read before this
          // command can be stale if an unpin commits in between.
          const orderKey = yield* topOfPinnedRunKey(threads);
          command = { ...common, type: "thread.pin", ...(orderKey ? { orderKey } : {}) };
          break;
        }
        default:
          command = { ...common, type: `thread.${input.action}` };
      }
      const result = yield* threads.dispatch(command).pipe(Effect.mapError(dispatchFailure));
      return { sequence: result.sequence };
    }),
  ),
  t3_captain_thread: writesThread((input) =>
    Effect.gen(function* () {
      const { threads, projection, caller } = yield* readThread(input.threadId);
      const { id, lineage } = projection.thread;
      if (caller === undefined || caller.captain == null) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only a captain can take over or give back threads.",
        });
      }
      if (input.action === "give_back" && lineage.parentThreadId !== caller.id) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "You do not run this thread, so you cannot give it back.",
        });
      }
      const result = yield* threads
        .dispatch({
          type: "thread.captain.assign",
          commandId: yield* newCommandId(),
          threadId: id,
          byCaptain: true,
          ...(input.action === "take_over"
            ? { captainThreadId: caller.id }
            : { captainThreadId: null, expectedCaptainThreadId: caller.id }),
        })
        .pipe(Effect.mapError(dispatchFailure));
      return { sequence: result.sequence };
    }),
  ),
  t3_thread_group: McpToolAccess.either(
    groupReadAction,
    McpToolAccess.readsAsCaller(groupLeadOperation),
    McpToolAccess.localWhen(
      (input) => input.action !== "group" && input.action !== "ungroup",
      McpToolAccess.writesThreads(
        (input) =>
          input.action === "settle_members" || input.action === "restore_members"
            ? [] // 校验预览后逐个核对批准的成员，可跳过失效项。
            : [input.threadId],
        (input) =>
          Effect.gen(function* () {
            if (
              input.action !== "group" &&
              input.action !== "ungroup" &&
              input.action !== "set_lead" &&
              input.action !== "clear_lead"
            )
              return yield* groupLeadOperation(input);
            yield* threadGroupsOn;
            const { threads, projection, caller } = yield* readThread(input.threadId);
            const common = {
              commandId: yield* newCommandId(),
              threadId: projection.thread.id,
              groupLeadActorThreadId: caller?.id ?? null,
            };
            const current = projection.thread.group ?? null;
            if (input.action === "group" && !input.group) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "group requires `group` with an id and name.",
              });
            }
            // Repeating a call, or renaming the thread's own group, is safe. Moving is the user's call.
            if (input.action === "group" && current !== null && current.id !== input.group?.id) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `Thread is already in the group "${current.name}" (${current.id}). Use ungroup first to move it.`,
              });
            }
            if (input.action === "set_lead" || input.action === "clear_lead") {
              if (current === null)
                return yield* groupOperationError("The thread is not in a group.");
              const context = yield* readCaller();
              let expectedGroupLeadThreadId: ThreadId | null = null;
              if (input.action === "set_lead") {
                const { threads: shells } = yield* threads
                  .getShellSnapshot({ location: "active" })
                  .pipe(Effect.mapError(unavailable));
                const previous = shells.find(
                  (shell) => shell.group?.id === current.id && isThreadGroupLead(shell),
                );
                if (previous !== undefined) {
                  yield* assertSameLink(context, previous);
                  yield* assertTargetWithinLimits(context.limits, previous, context.scope.client);
                  expectedGroupLeadThreadId = previous.id;
                }
              }
              const result = yield* threads
                .dispatch({
                  ...common,
                  type: "thread.group.set",
                  group: current,
                  expectedGroup: current,
                  groupLead: input.action === "set_lead",
                  ...(input.action === "set_lead" ? { expectedGroupLeadThreadId } : {}),
                })
                .pipe(Effect.mapError(dispatchFailure));
              return { sequence: result.sequence };
            }
            const icon =
              input.group?.icon ?? (current?.id === input.group?.id ? current?.icon : undefined);
            const result = yield* threads
              .dispatch(
                input.action === "group" && input.group
                  ? {
                      ...common,
                      type: "thread.group.set",
                      group: { ...input.group, ...(icon ? { icon } : {}) },
                      expectedGroup: current,
                    }
                  : { ...common, type: "thread.group.set", group: null },
              )
              .pipe(Effect.mapError(dispatchFailure));
            return { sequence: result.sequence };
          }),
      ),
    ),
  ),
});
