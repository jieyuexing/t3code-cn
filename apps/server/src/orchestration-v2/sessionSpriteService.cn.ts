import { CommandId, MessageId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type ServerProvider } from "@t3tools/contracts/server";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import { decodePromptAdvisorItems } from "../textGeneration/promptAdvisor.cn.ts";
import {
  getPromptAdvisorConfig,
  type PromptAdvisorConfig,
} from "../textGeneration/promptAdvisorConfig.cn.ts";
import { resolvePromptAdvisor } from "../textGeneration/promptAdvisorRegistry.cn.ts";
import {
  appendSessionSpriteLedgerEntry,
  buildSessionSpriteTriagePrompt,
  countRecentWouldAdvance,
  evaluateThreadEligibility,
  formatSpriteDraftMessage,
  isContextTooLarge,
  isProviderLowQuota,
  isWithinQuietHours,
  parseSessionSpriteTriage,
  readSessionSpriteLedger,
  type SessionSpriteLedgerEntry,
  type SessionSpriteLedgerSummary,
  type SessionSpriteThreadBlockReason,
  type SessionSpriteThreadCandidate,
} from "../textGeneration/sessionSprite.cn.ts";
import {
  listAdvisorSnapshots,
  type SessionSpriteAdvisorSnapshot,
} from "../textGeneration/sessionSpriteRegistry.cn.ts";
import type { AutoTagsDocument } from "./autoTagReactor.cn.ts";
import type { ProjectionStoreV2Shape } from "./ProjectionStore.ts";
import type { ThreadManagementSendInput } from "./ThreadManagementService.ts";

const DEFAULT_LEDGER_LIMIT = 30;
const MANUAL_SCAN_LIMIT = 5;
const BACKGROUND_POLL_INTERVAL = Duration.seconds(60);
const TRANSIENT_BLOCK_REASONS = new Set<SessionSpriteThreadBlockReason>([
  "already_evaluated_run",
  "not_idle_enough",
  "running",
  "pending_request",
  "snoozed",
]);

export interface SessionSpriteServiceDeps {
  readonly projectionStore: Pick<ProjectionStoreV2Shape, "findThread" | "getThreadShell"> &
    Partial<Pick<ProjectionStoreV2Shape, "getThreadProviderContext">>;
  readonly ledgerPath: string;
  readonly sendToThread?: (input: ThreadManagementSendInput) => Effect.Effect<unknown, Error>;
  readonly resolveAdvisor?: typeof resolvePromptAdvisor;
  readonly readConfig?: () => PromptAdvisorConfig;
  readonly readSnapshots?: () => ReadonlyArray<SessionSpriteAdvisorSnapshot>;
  readonly getProjectRoot?: (projectId: ProjectId) => Effect.Effect<string | undefined>;
  readonly getProjectInfo?: (projectId: ProjectId) => Effect.Effect<
    | {
        readonly workspaceRoot?: string | undefined;
        readonly title?: string | undefined;
      }
    | undefined
  >;
  readonly loadAutoTags?: () => AutoTagsDocument;
  readonly listScheduledTaskThreadIds?: () => Effect.Effect<ReadonlySet<string>>;
  readonly listProviders?: () => Effect.Effect<ReadonlyArray<ServerProvider>>;
  readonly now?: Effect.Effect<number>;
}

export interface SessionSpriteScanOptions {
  readonly trigger?: "periodic" | "manual";
  readonly bypassQuietHours?: boolean | undefined;
  readonly bypassIdle?: boolean | undefined;
}

export type SessionSpriteScanSkipReason = "quiet_hours" | "hourly_cap" | "no_snapshots";

export interface SessionSpriteScanResult {
  readonly scanned: number;
  readonly advanced: number;
  readonly wouldAdvance: number;
  readonly blocked: number;
  readonly errors: number;
  readonly snapshotCount: number;
  readonly skipReason: SessionSpriteScanSkipReason | null;
  readonly summary: SessionSpriteLedgerSummary;
  readonly entries: ReadonlyArray<SessionSpriteLedgerEntry>;
}

const toIso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

/**
 * Runs one session-sprite scan across captured advisor snapshots.
 * Manual scans and shadow mode only record to the JSONL ledger; periodic auto scans dispatch at most one message.
 */
export const runSessionSpriteScan = Effect.fn("SessionSprite.scan")(function* (
  deps: SessionSpriteServiceDeps,
  options: SessionSpriteScanOptions = {},
) {
  const trigger = options.trigger ?? "periodic";
  const config = (deps.readConfig ?? getPromptAdvisorConfig)();
  const spriteConfig = config.sprite;
  const mode = spriteConfig.mode;
  const readNow = deps.now ?? Clock.currentTimeMillis;
  const nowMs = yield* readNow;

  const existing = yield* readSessionSpriteLedger(deps.ledgerPath, Number.POSITIVE_INFINITY);
  const snapshots = (deps.readSnapshots ?? listAdvisorSnapshots)();
  const snapshotCount = snapshots.length;
  const ledgerEntries = [...existing.entries];
  let scanned = 0;
  let advanced = 0;
  let wouldAdvance = 0;
  let blockedThread = 0;
  let blockedItems = 0;
  let errors = 0;

  const buildResult = (
    skipReason: SessionSpriteScanSkipReason | null,
  ): SessionSpriteScanResult => ({
    scanned,
    advanced,
    wouldAdvance,
    blocked: blockedThread + blockedItems,
    errors,
    snapshotCount,
    skipReason,
    summary:
      scanned === 0
        ? existing.summary
        : {
            totalEvaluated: existing.summary.totalEvaluated + scanned,
            advanced: existing.summary.advanced + advanced,
            wouldAdvance: existing.summary.wouldAdvance + wouldAdvance,
            blockedThread: existing.summary.blockedThread + blockedThread,
            blockedItems: existing.summary.blockedItems + blockedItems,
            errors: existing.summary.errors + errors,
            lastScanAt: ledgerEntries[0]?.ts ?? existing.summary.lastScanAt,
          },
    entries: ledgerEntries.slice(0, DEFAULT_LEDGER_LIMIT),
  });

  if (
    !options.bypassQuietHours &&
    spriteConfig.quietHoursEnabled &&
    isWithinQuietHours(
      DateTime.toDate(DateTime.makeUnsafe(nowMs)),
      spriteConfig.quietStartHour,
      spriteConfig.quietEndHour,
    )
  ) {
    return buildResult("quiet_hours");
  }

  let recentWouldAdvance = countRecentWouldAdvance(existing.entries, nowMs);
  if (recentWouldAdvance >= spriteConfig.maxGlobalPerHour) {
    return buildResult("hourly_cap");
  }

  if (snapshotCount === 0) {
    return buildResult("no_snapshots");
  }

  const scheduledTaskThreadIds =
    deps.listScheduledTaskThreadIds === undefined
      ? new Set<string>()
      : yield* deps
          .listScheduledTaskThreadIds()
          .pipe(Effect.catchCause(() => Effect.succeed(new Set<string>())));
  let cachedProviders: ReadonlyArray<ServerProvider> | null = null;

  const autoTagRules = deps.loadAutoTags?.().rules ?? [];
  const blockedCommandPatterns = autoTagRules.flatMap((rule) => rule.commandPatterns ?? []);

  const record = Effect.fn("SessionSprite.recordEntry")(function* (
    entry: SessionSpriteLedgerEntry,
  ) {
    yield* appendSessionSpriteLedgerEntry(deps.ledgerPath, entry);
    ledgerEntries.unshift(entry);
    scanned += 1;
  });

  for (const snapshot of snapshots) {
    if (trigger === "manual" && scanned >= MANUAL_SCAN_LIMIT) break;
    if (recentWouldAdvance >= spriteConfig.maxGlobalPerHour) break;

    const thread = yield* deps.projectionStore
      .findThread(snapshot.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    const shell = yield* deps.projectionStore
      .getThreadShell(snapshot.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (thread === null || shell === null) continue;
    if (shell.latestRunId != null && shell.latestRunId !== snapshot.runId) {
      continue;
    }

    const projectInfo =
      deps.getProjectInfo !== undefined
        ? yield* deps.getProjectInfo(thread.projectId).pipe(Effect.orElseSucceed(() => undefined))
        : deps.getProjectRoot !== undefined
          ? {
              workspaceRoot: yield* deps
                .getProjectRoot(thread.projectId)
                .pipe(Effect.orElseSucceed(() => undefined)),
            }
          : undefined;

    const candidate: SessionSpriteThreadCandidate = {
      threadId: snapshot.threadId,
      runId: snapshot.runId,
      threadTitle: thread.title,
      deletedAt:
        thread.deletedAt !== null
          ? DateTime.toEpochMillis(thread.deletedAt)
          : shell.deletedAt !== null
            ? DateTime.toEpochMillis(shell.deletedAt)
            : null,
      archivedAt: thread.archivedAt !== null ? DateTime.toEpochMillis(thread.archivedAt) : null,
      settledOverride: thread.settledOverride,
      settledAt: thread.settledAt !== null ? DateTime.toEpochMillis(thread.settledAt) : null,
      snoozedUntil:
        thread.snoozedUntil != null ? DateTime.toEpochMillis(thread.snoozedUntil) : null,
      activeRunId: shell.activeRunId,
      interactionMode: thread.interactionMode,
      relationshipToParent: thread.lineage.relationshipToParent,
      delegatedFrom: thread.delegatedFrom,
      createdBy: thread.createdBy,
      creationSource: thread.creationSource,
      scheduledTaskId: snapshot.scheduledTaskId,
      isBoundScheduledTask: scheduledTaskThreadIds.has(snapshot.threadId),
      pendingRequestCount: shell.pendingRuntimeRequest !== null ? 1 : 0,
      hasExplicitChoices: snapshot.hasExplicitChoices,
      worktreePath: thread.worktreePath,
      workspaceRoot: projectInfo?.workspaceRoot,
      projectTitle: projectInfo?.title,
      tags: thread.tags,
      sampledAt: snapshot.sampledAt,
      // Never fall back to latestUserMessageAt: agent/server sends advance it and would reset the turn cap.
      lastHumanMessageAt:
        shell.latestUserAuthoredMessageAt != null
          ? DateTime.toEpochMillis(shell.latestUserAuthoredMessageAt)
          : null,
    };

    const eligibility = evaluateThreadEligibility(candidate, spriteConfig, ledgerEntries, nowMs, {
      bypassIdle: options.bypassIdle,
      autoTagRules,
    });
    if (!eligibility.ok) {
      if (TRANSIENT_BLOCK_REASONS.has(eligibility.reason)) {
        continue;
      }
      const entryTs = toIso(yield* readNow);
      yield* record({
        ts: entryTs,
        mode,
        trigger,
        threadId: snapshot.threadId,
        threadTitle: thread.title,
        runId: snapshot.runId,
        decision: "blocked_thread",
        blockReason: eligibility.reason,
        keptItems: [],
        droppedItems: [],
        draftMessage: null,
        durationMs: 0,
      });
      blockedThread += 1;
      continue;
    }

    if (deps.projectionStore.getThreadProviderContext !== undefined) {
      const providerContext = yield* deps.projectionStore
        .getThreadProviderContext(snapshot.threadId, thread.providerInstanceId)
        .pipe(Effect.catchCause(() => Effect.succeed(null)));
      const activeProviderThread =
        providerContext !== null && thread.activeProviderThreadId != null
          ? providerContext.providerThreads.find((pt) => pt.id === thread.activeProviderThreadId)
          : undefined;
      if (isContextTooLarge(activeProviderThread?.contextUsage, spriteConfig)) {
        const entryTs = toIso(yield* readNow);
        yield* record({
          ts: entryTs,
          mode,
          trigger,
          threadId: snapshot.threadId,
          threadTitle: thread.title,
          runId: snapshot.runId,
          decision: "blocked_thread",
          blockReason: "context_too_large",
          keptItems: [],
          droppedItems: [],
          draftMessage: null,
          durationMs: 0,
        });
        blockedThread += 1;
        continue;
      }
    }

    if (deps.listProviders !== undefined) {
      if (cachedProviders === null) {
        cachedProviders = yield* deps
          .listProviders()
          .pipe(Effect.catchCause(() => Effect.succeed([] as ReadonlyArray<ServerProvider>)));
      }
      const provider =
        thread.providerInstanceId == null
          ? undefined
          : cachedProviders.find((entry) => entry.instanceId === thread.providerInstanceId);
      if (isProviderLowQuota(provider, spriteConfig)) {
        const alreadyLoggedLowQuota = ledgerEntries.some(
          (entry) =>
            entry.threadId === snapshot.threadId &&
            entry.runId === snapshot.runId &&
            entry.blockReason === "provider_low_quota",
        );
        if (alreadyLoggedLowQuota) {
          continue;
        }
        const entryTs = toIso(yield* readNow);
        yield* record({
          ts: entryTs,
          mode,
          trigger,
          threadId: snapshot.threadId,
          threadTitle: thread.title,
          runId: snapshot.runId,
          decision: "blocked_thread",
          blockReason: "provider_low_quota",
          keptItems: [],
          droppedItems: [],
          draftMessage: null,
          durationMs: 0,
        });
        blockedThread += 1;
        continue;
      }
    }

    const items = decodePromptAdvisorItems(snapshot.encoded);
    if (items.length === 0) {
      const entryTs = toIso(yield* readNow);
      yield* record({
        ts: entryTs,
        mode,
        trigger,
        threadId: snapshot.threadId,
        threadTitle: thread.title,
        runId: snapshot.runId,
        decision: "blocked_items",
        blockReason: "no_items",
        keptItems: [],
        droppedItems: [],
        draftMessage: null,
        durationMs: 0,
      });
      blockedItems += 1;
      continue;
    }

    const startedAt = yield* readNow;
    const runtime = yield* (deps.resolveAdvisor ?? resolvePromptAdvisor)(thread.modelSelection);
    if (Option.isNone(runtime)) {
      const finishedAt = yield* readNow;
      yield* record({
        ts: toIso(finishedAt),
        mode,
        trigger,
        threadId: snapshot.threadId,
        threadTitle: thread.title,
        runId: snapshot.runId,
        decision: "error",
        blockReason: "advisor_unavailable",
        keptItems: [],
        droppedItems: [],
        draftMessage: null,
        durationMs: Math.max(0, finishedAt - startedAt),
      });
      errors += 1;
      continue;
    }

    const prompt = buildSessionSpriteTriagePrompt({
      threadTitle: thread.title,
      lastReplyExcerpt: snapshot.lastReplyExcerpt,
      items,
      mode,
    });
    const outcome = yield* runtime.value.runAdvisorPrompt(prompt).pipe(Effect.result);
    const finishedAt = yield* readNow;
    const durationMs = Math.max(0, finishedAt - startedAt);
    if (outcome._tag === "Failure") {
      yield* record({
        ts: toIso(finishedAt),
        mode,
        trigger,
        threadId: snapshot.threadId,
        threadTitle: thread.title,
        runId: snapshot.runId,
        decision: "error",
        blockReason: outcome.failure.detail,
        keptItems: [],
        droppedItems: [],
        draftMessage: null,
        durationMs,
      });
      errors += 1;
      continue;
    }

    const triage = parseSessionSpriteTriage(outcome.success, items, mode, blockedCommandPatterns);
    if (triage._tag === "Unparseable") {
      yield* record({
        ts: toIso(finishedAt),
        mode,
        trigger,
        threadId: snapshot.threadId,
        threadTitle: thread.title,
        runId: snapshot.runId,
        decision: "error",
        blockReason: "unparseable_triage_output",
        keptItems: [],
        droppedItems: [],
        draftMessage: null,
        durationMs,
      });
      errors += 1;
      continue;
    }

    if (triage.keptItems.length === 0) {
      yield* record({
        ts: toIso(finishedAt),
        mode,
        trigger,
        threadId: snapshot.threadId,
        threadTitle: thread.title,
        runId: snapshot.runId,
        decision: "blocked_items",
        blockReason: "no_a_grade_items",
        keptItems: [],
        droppedItems: triage.droppedItems,
        draftMessage: null,
        durationMs,
      });
      blockedItems += 1;
      continue;
    }

    const draftMessage = formatSpriteDraftMessage(triage.keptItems, {
      mode,
      idleMinutes: spriteConfig.idleMinutes,
    });
    if (mode === "auto" && trigger === "periodic" && draftMessage !== null) {
      const freshThread = yield* deps.projectionStore
        .findThread(snapshot.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      const freshShell = yield* deps.projectionStore
        .getThreadShell(snapshot.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (
        freshThread === null ||
        freshShell === null ||
        freshShell.latestRunId !== snapshot.runId ||
        freshShell.activeRunId !== null ||
        freshShell.activityRunStatus != null ||
        freshThread.deletedAt !== null ||
        freshShell.deletedAt !== null ||
        freshThread.archivedAt !== null ||
        freshShell.pendingRuntimeRequest !== null ||
        (freshThread.interactionMode != null && freshThread.interactionMode !== "default")
      ) {
        continue;
      }
      if (deps.sendToThread === undefined) {
        yield* record({
          ts: toIso(finishedAt),
          mode,
          trigger,
          threadId: snapshot.threadId,
          threadTitle: freshThread.title,
          runId: snapshot.runId,
          decision: "error",
          blockReason: "send_unavailable",
          keptItems: [],
          droppedItems: triage.droppedItems,
          draftMessage,
          durationMs,
        });
        errors += 1;
        continue;
      }
      const sent = yield* deps
        .sendToThread({
          projectId: freshThread.projectId,
          commandId: CommandId.make(`sprite:${snapshot.threadId}:${snapshot.runId}`),
          threadId: snapshot.threadId,
          messageId: MessageId.make(`sprite-message:${snapshot.threadId}:${snapshot.runId}`),
          text: draftMessage,
          attachments: [],
          mode: "queue",
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(Effect.result);
      const sentAt = yield* readNow;
      const totalDurationMs = Math.max(0, sentAt - startedAt);
      if (sent._tag === "Failure") {
        const reason = sent.failure.message.length > 0 ? sent.failure.message : "send_failed";
        yield* record({
          ts: toIso(sentAt),
          mode,
          trigger,
          threadId: snapshot.threadId,
          threadTitle: freshThread.title,
          runId: snapshot.runId,
          decision: "error",
          blockReason: reason,
          keptItems: [],
          droppedItems: triage.droppedItems,
          draftMessage,
          durationMs: totalDurationMs,
        });
        errors += 1;
        continue;
      }
      yield* record({
        ts: toIso(sentAt),
        mode,
        trigger,
        threadId: snapshot.threadId,
        threadTitle: freshThread.title,
        runId: snapshot.runId,
        decision: "advanced",
        blockReason: null,
        keptItems: triage.keptItems,
        droppedItems: triage.droppedItems,
        draftMessage,
        durationMs: totalDurationMs,
      });
      advanced += 1;
      recentWouldAdvance += 1;
      break;
    }

    yield* record({
      ts: toIso(finishedAt),
      mode,
      trigger,
      threadId: snapshot.threadId,
      threadTitle: thread.title,
      runId: snapshot.runId,
      decision: "would_advance",
      blockReason: null,
      keptItems: triage.keptItems,
      droppedItems: triage.droppedItems,
      draftMessage,
      durationMs,
    });
    wouldAdvance += 1;
    recentWouldAdvance += 1;
    if (trigger === "periodic") break;
  }

  return buildResult(null);
});

/**
 * Lightweight scoped polling fiber: wakes every 60s to check `config.sprite.enabled` and
 * `scanIntervalMinutes` so config updates apply immediately without server restart.
 */
export function makeSessionSpriteBackgroundLayer(
  deps: SessionSpriteServiceDeps & { readonly scanLock?: Semaphore.Semaphore },
) {
  return Layer.effectDiscard(
    Effect.gen(function* () {
      let lastScanAt = 0;
      const runPeriodic = Effect.gen(function* () {
        const config = (deps.readConfig ?? getPromptAdvisorConfig)();
        if (!config.sprite.enabled) return;
        const nowMs = yield* deps.now ?? Clock.currentTimeMillis;
        if (nowMs - lastScanAt < config.sprite.scanIntervalMinutes * 60_000) return;
        lastScanAt = nowMs;
        const scan = runSessionSpriteScan(deps, { trigger: "periodic" });
        yield* deps.scanLock === undefined ? scan : deps.scanLock.withPermits(1)(scan);
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logDebug("session sprite periodic scan failed", { cause }),
        ),
      );
      yield* Effect.forkScoped(
        Effect.forever(Effect.sleep(BACKGROUND_POLL_INTERVAL).pipe(Effect.andThen(runPeriodic))),
      );
    }),
  );
}
