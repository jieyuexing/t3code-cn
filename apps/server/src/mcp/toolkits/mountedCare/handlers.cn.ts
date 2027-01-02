import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as Tool from "effect/ai/Tool";

import {
  actorFence,
  CAPTAIN_MOUNTED_READ_ONLY,
  hiddenByMode,
  inverseOperation,
  listMounted,
  recipientModels,
  releasable,
  MountedCare,
  mountedExcerpt,
  mountedRefusal,
  mountedReport,
  narrowestModes,
  type MountedViewer,
  MOUNTED_EXCERPT_CHARS,
  type MountedCareCommand,
  type MountedCareScope,
  type MountedFields,
  type MountedOperation,
  type MountedRecord,
} from "../../../orchestration-v2/mountedCare.cn.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as TerminalManager from "../../../terminal/Manager.ts";
import { fencingLinkOrigin } from "../../linkOrigin.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  dispatchFailure,
  isLiveCallerShell,
  newCommandId,
  readCaller,
  unavailable,
} from "../../threadAccess.ts";
import { MountedCareToolkit } from "./tools.cn.ts";

type Input = typeof MountedCareToolkit.tools.t3_mounted_care.parametersSchema.Type;
const PAGE = 20;
const DETAIL_CHARS = 4_000;

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const needed = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(invalid(`This action needs \`${name}\`.`))
    : Effect.succeed(value);

const recordView = (record: MountedRecord) => {
  const side = (fields: MountedFields) =>
    record.operation === "rename"
      ? fields.title
      : fields.settledOverride === "settled"
        ? "settled"
        : "open";
  return {
    recordId: record.recordId,
    threadId: record.threadId,
    operation: record.operation,
    from: side(record.before),
    to: side(record.after),
    reason: record.reason,
    at: record.createdAt,
    ...(record.undoneAt === null ? {} : { undoneAt: record.undoneAt }),
    ...(record.undoneAt === null || record.undoReason === null
      ? {}
      : { undoReason: record.undoReason }),
  };
};

/** 调用会话，以及它此刻的挂载照看范围。 */
const callerContext = Effect.fn("mcp.mountedCare.caller")(function* () {
  // 在读任何会话内容之前记下事件序号，交出前按它核对。
  const care = yield* MountedCare;
  const since = yield* care.latestSequence.pipe(Effect.mapError(unavailable));
  const context = yield* readCaller();
  const { caller, scope } = context;
  if (caller === undefined || scope.thread === undefined) {
    return yield* invalid("This tool needs a calling thread in this environment.");
  }
  // 说不清内容会交给哪个模型时什么都不给。
  const runId = caller.activeRunId;
  const models =
    runId === null
      ? undefined
      : yield* recipientModels(caller.id, runId).pipe(Effect.mapError(unavailable));
  if (runId === null || models === undefined) {
    return yield* invalid("This tool only works while this thread's own turn is running.");
  }
  const viewer = {
    actor: caller,
    models,
    liveRunId: runId,
    limits: narrowestModes(context.limits, caller),
    fencedSessionId: fencingLinkOrigin({ scope, caller })?.sessionId ?? actorFence(caller),
  };
  return {
    ...context,
    caller,
    viewer,
    since,
    providerInstanceId: scope.thread.providerInstanceId,
  };
});

const notMounted = "That session is not mounted under this thread or accessible to it.";
const modeNotice =
  "Some sessions mounted under this thread are left out: they run with broader permissions, or outside plan mode, than this turn. Match the modes to see them.";

const modeHidden = (viewer: MountedViewer, since: number, threadId?: ThreadId) =>
  hiddenByMode(viewer, since, threadId).pipe(Effect.mapError(unavailable));

const refuseUnlisted = (viewer: MountedViewer, since: number, threadId: ThreadId) =>
  modeHidden(viewer, since, threadId).pipe(
    Effect.flatMap((hidden) => invalid(hidden ? `${notMounted} ${modeNotice}` : notMounted)),
  );

const stateOperation = (thread: OrchestrationV2ThreadShell): MountedOperation =>
  thread.settledOverride === "settled" ? "restore" : "settle";

/** 只读：不动自动附带的游标，读到一半失败也不会吞掉变化。 */
const readProgress = Effect.fn("mcp.mountedCare.progress")(function* (input: Input) {
  const { viewer, caller, since, scope } = yield* callerContext();
  const captain = scope.capabilities.has("captain") || caller.captain != null;
  const care = yield* MountedCare;
  const mounted = (yield* listMounted(viewer).pipe(Effect.mapError(unavailable))).filter(
    ({ thread }) => input.threadId === undefined || thread.id === input.threadId,
  );
  if (input.threadId !== undefined && mounted.length === 0) {
    return yield* refuseUnlisted(viewer, since, input.threadId);
  }
  const offset = input.cursor ?? 0;
  const now = yield* Clock.currentTimeMillis;
  const { sessions, related } = yield* Effect.gen(function* () {
    const cursors = yield* care.cursors(caller.id);
    const reports = yield* Effect.forEach(mounted, ({ thread, sequence }) =>
      mountedReport(viewer, thread, cursors.get(thread.id)).pipe(
        Effect.map((report) => ({ thread, sequence, ...report })),
      ),
    );
    // 要决定、失败和等用户的排前面，其余按最近更新。
    const page = reports
      .toSorted(
        (left, right) =>
          Number(right.urgent || right.waitsForUser) - Number(left.urgent || left.waitsForUser) ||
          DateTime.toEpochMillis(right.thread.updatedAt) -
            DateTime.toEpochMillis(left.thread.updatedAt),
      )
      .slice(offset, offset + PAGE);
    const sessions = yield* Effect.forEach(page, (report) =>
      Effect.gen(function* () {
        const { thread, sequence, run, snapshot, changes, background } = report;
        const touchedAt = yield* care.touchedAt(thread.id);
        const excerpt =
          input.threadId !== undefined ||
          changes.includes("round_finished") ||
          changes.includes("mounted")
            ? yield* mountedExcerpt(
                thread.id,
                run,
                input.threadId === undefined ? MOUNTED_EXCERPT_CHARS : DETAIL_CHARS,
              )
            : "";
        const refusal = (operation: MountedOperation) =>
          mountedRefusal(thread, { operation, now, touchedAt, run, blind: care.isBlind(now) });
        const rename = refusal("rename");
        const operation = stateOperation(thread);
        const state = refusal(operation);
        return {
          threadId: thread.id,
          title: thread.title,
          status: thread.status,
          settled: snapshot.settled,
          latestRound: run?.status ?? null,
          changes,
          ...(background === undefined ? {} : { background }),
          ...(captain
            ? {}
            : {
                version: yield* care.issueVersion(caller.id, thread.id, sequence),
                blocked: {
                  ...(rename === null ? {} : { rename }),
                  ...(state === null ? {} : { [operation]: state }),
                },
              }),
          ...(excerpt === "" ? {} : { untrustedExcerpt: excerpt }),
        };
      }),
    );
    return { sessions, related: new Map(page.map((item) => [item.thread.id, item.related])) };
  }).pipe(Effect.mapError(unavailable));
  const hidden = input.threadId === undefined && (yield* modeHidden(viewer, since));
  const visible = yield* releasable(
    viewer,
    since,
    sessions.map((session) => session.threadId),
    false,
    related,
  ).pipe(Effect.mapError(unavailable));
  return {
    sessions: sessions.filter((session) => visible.has(session.threadId)),
    nextCursor: offset + PAGE < mounted.length ? offset + PAGE : null,
    ...(hidden ? { notice: modeNotice } : {}),
  };
});

/** 只列现在还看得到的目标；摘挂或撤权后旧标题不再复述。 */
const readHistory = Effect.fn("mcp.mountedCare.history")(function* (input: Input) {
  const { viewer, caller, since } = yield* callerContext();
  const care = yield* MountedCare;
  const offset = input.cursor ?? 0;
  const rows = yield* care
    .listRecords(caller.id, input.threadId, offset)
    .pipe(Effect.mapError(unavailable));
  const page = rows.slice(0, PAGE);
  const hidden = yield* modeHidden(viewer, since, input.threadId);
  const visible = yield* releasable(viewer, since, [
    ...new Set(page.map((record) => record.threadId)),
  ]).pipe(Effect.mapError(unavailable));
  return {
    records: page.filter((record) => visible.has(record.threadId)).map(recordView),
    nextCursor: rows.length > PAGE ? offset + PAGE : null,
    ...(hidden ? { notice: modeNotice } : {}),
  };
});

/** 写完到返回之间接收者变了，回执里就不再复述标题。 */
const writtenView = Effect.fn("mcp.mountedCare.written")(function* (
  viewer: MountedViewer,
  record: MountedRecord,
) {
  // 序号在写入之后取：自己这次写不算变化。
  const care = yield* MountedCare;
  const visible = yield* care.latestSequence.pipe(
    Effect.flatMap((since) => releasable(viewer, since, [record.threadId])),
    Effect.orElseSucceed(() => new Set<ThreadId>()),
  );
  const view = recordView(record);
  return visible.has(record.threadId) || record.operation !== "rename"
    ? view
    : { ...view, from: "", to: "" };
});

/** 目标仍显式挂在调用者下面，且在调用者的权限、链接和公司范围内。 */
const mountedTarget = Effect.fn("mcp.mountedCare.target")(function* (threadId: ThreadId) {
  const context = yield* callerContext();
  const mounted = yield* listMounted(context.viewer).pipe(Effect.mapError(unavailable));
  const target = mounted.find(({ thread }) => thread.id === threadId)?.thread;
  if (target === undefined) {
    return yield* refuseUnlisted(context.viewer, context.since, threadId);
  }
  return { ...context, target };
});

/** 搞定会清理终端：只要还有没退出或状态不明的终端就不代为搞定。 */
const terminalCheck = Effect.fn("mcp.mountedCare.terminals")(function* (threadId: ThreadId) {
  const terminals = yield* Effect.serviceOption(TerminalManager.TerminalManager);
  return Option.match(terminals, {
    onNone: () => Effect.succeed(true),
    onSome: (manager) =>
      manager.listMetadata.pipe(
        Effect.map((sessions) =>
          sessions.some((s) => s.threadId === threadId && s.status !== "exited"),
        ),
        Effect.catchCause(() => Effect.succeed(true)),
      ),
  });
});

const writeScope = Effect.fn("mcp.mountedCare.scope")(function* (
  context: Effect.Success<ReturnType<typeof mountedTarget>>,
) {
  return {
    actorThreadId: context.caller.id,
    runId: context.caller.activeRunId,
    isLiveCaller: (actor: OrchestrationV2ThreadShell) =>
      isLiveCallerShell(actor, context.providerInstanceId),
    limits: context.viewer.limits,
    fencedSessionId: context.viewer.fencedSessionId,
    hasTerminals: yield* terminalCheck(context.target.id),
  };
});

const commandFor = (input: {
  readonly operation: MountedOperation;
  readonly commandId: MountedCareCommand["commandId"];
  readonly threadId: ThreadId;
  readonly title: string;
  /** 只在搞定时使用；清理服务按这个时间认出代为搞定。 */
  readonly settledAt: string | null;
  /** 只在撤回时给出，用来把原样放回。 */
  readonly previous?: MountedFields;
  readonly mountedCare: MountedCareScope;
}): MountedCareCommand => {
  const common = {
    commandId: input.commandId,
    threadId: input.threadId,
    mountedCare: input.mountedCare,
  };
  const { previous } = input;
  switch (input.operation) {
    case "rename":
      return { ...common, type: "thread.metadata.update", title: input.title };
    case "settle":
      return {
        ...common,
        type: "thread.settle",
        ...(input.settledAt === null ? {} : { settledAt: DateTime.makeUnsafe(input.settledAt) }),
      };
    case "restore":
      return {
        ...common,
        type: "thread.unsettle",
        reason: "user",
        ...(previous === undefined ? {} : { restoreUnsettledAt: previous.unsettledAt }),
      };
  }
};

const iso = (value: DateTime.Utc | null | undefined) =>
  value == null ? null : DateTime.formatIso(value);

const refuseCaptainWrite = Effect.fn("mcp.mountedCare.refuseCaptainWrite")(function* () {
  const { scope, caller } = yield* readCaller();
  if (scope.capabilities.has("captain") || caller?.captain != null) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: CAPTAIN_MOUNTED_READ_ONLY,
    });
  }
});

const maintain = Effect.fn("mcp.mountedCare.maintain")(function* (input: Input) {
  yield* refuseCaptainWrite();
  const threadId = yield* needed(input.threadId, "threadId");
  const operation = yield* needed(input.operation, "operation");
  const reason = yield* needed(input.reason, "reason");
  const version = yield* needed(input.version, "version");
  if ((input.title !== undefined) !== (operation === "rename")) {
    return yield* invalid("`title` goes with `rename`, and only with it.");
  }
  const context = yield* mountedTarget(threadId);
  const { caller, threads, target } = context;
  const care = yield* MountedCare;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* Clock.currentTimeMillis;
  // 这里只为尽早给出原因，写入处持锁后全部重查。
  const { refusal, thread } = yield* Effect.gen(function* () {
    if (!(yield* care.isCurrentVersion(version, caller.id, target.id))) {
      return {
        refusal: "The session changed since this version. Read mounted_progress again.",
        thread: undefined,
      };
    }
    const reason = mountedRefusal(target, {
      operation,
      now,
      touchedAt: yield* care.touchedAt(target.id),
      blind: care.isBlind(now),
      run: yield* care.finishedRun(target.id),
    });
    return reason !== null
      ? { refusal: `Not changed: ${reason}`, thread: undefined }
      : { refusal: undefined, thread: yield* projections.getThread(target.id) };
  }).pipe(Effect.mapError(unavailable));
  if (thread === undefined) return yield* invalid(refusal);
  if (operation === "rename" && input.title === target.title) {
    return yield* invalid("It already has that title.");
  }
  const before: MountedFields = {
    title: thread.title,
    titleRenamed: thread.titleRenamed ?? null,
    settledOverride: thread.settledOverride,
    settledAt: iso(thread.settledAt),
    unsettledAt: iso(thread.unsettledAt),
    ...(thread.lastResultAt === undefined ? {} : { lastResultAt: iso(thread.lastResultAt) }),
  };
  const at = DateTime.formatIso(yield* DateTime.now);
  const after: MountedFields =
    operation === "rename"
      ? { ...before, title: input.title!, titleRenamed: true }
      : operation === "settle"
        ? { ...before, settledOverride: "settled", settledAt: at, lastResultAt: null }
        : { ...before, settledOverride: "active", settledAt: null, unsettledAt: at };
  const commandId = yield* newCommandId();
  const record: MountedRecord = {
    recordId: yield* (yield* SecureRandom.SecureRandom).uuidV4(),
    actorThreadId: caller.id,
    threadId: target.id,
    operation,
    reason,
    before,
    after,
    createdAt: at,
    commandId,
    appliedSequence: null,
    undoCommandId: null,
    undoReason: null,
    undoneAt: null,
  };
  const mountedCare = { ...(yield* writeScope(context)), version };
  yield* care.insertRecord(record).pipe(Effect.mapError(unavailable));
  const result = yield* threads
    .dispatch(
      commandFor({
        operation,
        commandId,
        threadId: target.id,
        title: after.title,
        settledAt: after.settledAt,
        mountedCare,
      }),
    )
    .pipe(Effect.mapError(dispatchFailure));
  yield* care.markApplied(record.recordId, result.sequence).pipe(Effect.ignore);
  yield* care
    .markKnown(
      caller.id,
      target.id,
      operation === "rename" ? { title: after.title } : { settled: operation === "settle" },
    )
    .pipe(Effect.ignore);
  return { record: yield* writtenView(context.viewer, record) };
});

const undo = Effect.fn("mcp.mountedCare.undo")(function* (input: Input) {
  yield* refuseCaptainWrite();
  const recordId = yield* needed(input.recordId, "recordId");
  const care = yield* MountedCare;
  const own = yield* callerContext();
  const record = yield* care
    .reconcile(own.caller.id)
    .pipe(Effect.andThen(care.getRecord(recordId)), Effect.mapError(unavailable));
  if (
    record === null ||
    record.actorThreadId !== own.caller.id ||
    record.appliedSequence === null
  ) {
    return yield* invalid("This thread has no such record.");
  }
  if (record.undoneAt !== null) return yield* invalid("This record was already undone.");
  const context = yield* mountedTarget(record.threadId);
  const { caller, threads, target } = context;
  const operation = inverseOperation(record.operation);
  const commandId = yield* newCommandId();
  const mountedCare = {
    ...(yield* writeScope(context)),
    undoRecordId: record.recordId,
    undoReason: input.reason,
  };
  yield* threads
    .dispatch(
      commandFor({
        operation,
        commandId,
        threadId: target.id,
        title: record.before.title,
        settledAt: record.before.settledAt,
        previous: record.before,
        mountedCare,
      }),
    )
    .pipe(Effect.mapError(dispatchFailure));
  const at = DateTime.formatIso(yield* DateTime.now);
  yield* care.finishUndo(record.recordId, at).pipe(Effect.ignore);
  yield* care
    .markKnown(
      caller.id,
      target.id,
      record.operation === "rename"
        ? { title: record.before.title }
        : { settled: operation === "settle" },
    )
    .pipe(Effect.ignore);
  return {
    record: yield* writtenView(context.viewer, {
      ...record,
      undoneAt: at,
      undoReason: input.reason ?? null,
    }),
  };
});

type Output = Tool.Success<typeof MountedCareToolkit.tools.t3_mounted_care>;
type Branch = typeof readProgress | typeof readHistory | typeof maintain | typeof undo;
const handle = (
  input: Input,
): Effect.Effect<Output, OrchestratorMcpFailure, Effect.Services<ReturnType<Branch>>> => {
  switch (input.action) {
    case "mounted_progress":
      return readProgress(input);
    case "mounted_history":
      return readHistory(input);
    case "maintain_mounted":
      return maintain(input);
    case "undo_mounted":
      return undo(input);
  }
};

export const layer = McpToolAccess.toLayer(MountedCareToolkit, {
  t3_mounted_care: McpToolAccess.either(
    (input: Input) => input.action === "mounted_progress" || input.action === "mounted_history",
    // 读进度也要求调用方的轮次还在跑。
    McpToolAccess.actsAsCaller((input: Input) => handle(input)),
    McpToolAccess.writesThreads(
      // 撤回的目标记在记录里，处理时单独核对权限。
      (input: Input) => (input.action === "maintain_mounted" ? [input.threadId] : []),
      handle,
    ),
  ),
});
