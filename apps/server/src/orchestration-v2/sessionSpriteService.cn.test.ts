import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { TextGenerationError, type ProjectId, type RunId, type ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";

import { PROMPT_ADVISOR_PREFIX } from "../textGeneration/promptAdvisor.cn.ts";
import { stubPromptAdvisorRuntime } from "../textGeneration/promptAdvisor.testkit.cn.ts";
import {
  DEFAULT_PROMPT_ADVISOR_CONFIG,
  type PromptAdvisorConfig,
} from "../textGeneration/promptAdvisorConfig.cn.ts";
import {
  SESSION_SPRITE_NON_AUTH_HEADER,
  readSessionSpriteLedger,
} from "../textGeneration/sessionSprite.cn.ts";
import type { SessionSpriteAdvisorSnapshot } from "../textGeneration/sessionSpriteRegistry.cn.ts";
import {
  makeSessionSpriteBackgroundLayer,
  runSessionSpriteScan,
} from "./sessionSpriteService.cn.ts";

const NOW = Date.UTC(2026, 10, 26, 14, 0, 0);

const encoded = (
  ...items: ReadonlyArray<{ kind: "challenge" | "next" | "angle"; label: string; fill: string }>
) => `${PROMPT_ADVISOR_PREFIX}${JSON.stringify({ items })}`;

const snapshot = (
  threadId: string,
  runId: string,
  patch: Partial<SessionSpriteAdvisorSnapshot> = {},
): SessionSpriteAdvisorSnapshot => ({
  threadId: threadId as ThreadId,
  runId: runId as RunId,
  encoded: encoded({
    kind: "challenge",
    label: "核验影响面",
    fill: "请只读核验 diff 外还有哪些调用方受影响，不要改代码。",
  }),
  hasExplicitChoices: false,
  lastReplyExcerpt: "已完成修改。",
  sampledAt: NOW - 10 * 60_000,
  ...patch,
});

const threadDoc = (threadId: string, patch: Record<string, unknown> = {}) =>
  ({
    id: threadId as ThreadId,
    projectId: "proj-1" as ProjectId,
    title: "重构个人博客搜索",
    worktreePath: "/Users/jieyuexing/code/planet-blog",
    deletedAt: null,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    delegatedFrom: undefined,
    ...patch,
  }) as never;

const shellDoc = (patch: Record<string, unknown> = {}) =>
  ({
    activeRunId: null,
    deletedAt: null,
    pendingRuntimeRequest: null,
    latestUserAuthoredMessageAt: DateTime.makeUnsafe(NOW - 12 * 60_000),
    latestUserMessageAt: DateTime.makeUnsafe(NOW - 12 * 60_000),
    ...patch,
  }) as never;

const enabledConfig: PromptAdvisorConfig = {
  ...DEFAULT_PROMPT_ADVISOR_CONFIG,
  sprite: {
    ...DEFAULT_PROMPT_ADVISOR_CONFIG.sprite,
    enabled: true,
    quietHoursEnabled: false,
  },
};

describe("sessionSpriteService", () => {
  it.layer(NodeServices.layer)("影子扫描全流程", (it) => {
    it.effect("安全线程命中 would_advance 且带非授权头，公司线硬拦不调模型", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sprite-svc-" });
        const ledgerPath = path.join(dir, "cn-session-sprite.jsonl");
        let modelCalls = 0;

        const snapshots = [snapshot("t-company", "r-1"), snapshot("t-safe", "r-2")];
        const threads = new Map<string, ReturnType<typeof threadDoc>>([
          [
            "t-company",
            threadDoc("t-company", { title: "GWH-101 联调", worktreePath: "/Users/me/work/gwh" }),
          ],
          ["t-safe", threadDoc("t-safe")],
        ]);

        const result = yield* runSessionSpriteScan(
          {
            projectionStore: {
              findThread: (id) => Effect.succeed(threads.get(id) ?? null),
              getThreadShell: (id) => Effect.succeed(threads.has(id) ? shellDoc() : null),
            },
            ledgerPath,
            readConfig: () => enabledConfig,
            readSnapshots: () => snapshots,
            now: Effect.succeed(NOW),
            resolveAdvisor: Effect.succeedSome(
              stubPromptAdvisorRuntime({
                runPrompt: () => {
                  modelCalls += 1;
                  return Effect.succeed(
                    JSON.stringify({
                      decisions: [{ index: 0, grade: "A", reason: "纯只读核验" }],
                    }),
                  );
                },
              }),
            ),
          },
          { trigger: "periodic" },
        );

        expect(modelCalls).toBe(1);
        expect(result.scanned).toBe(2);
        expect(result.blocked).toBe(1);
        expect(result.wouldAdvance).toBe(1);
        expect(result.errors).toBe(0);
        expect(result.entries[0]?.decision).toBe("would_advance");
        expect(result.entries[0]?.draftMessage?.startsWith(SESSION_SPRITE_NON_AUTH_HEADER)).toBe(
          true,
        );
        expect(result.entries[1]).toMatchObject({
          threadId: "t-company",
          decision: "blocked_thread",
          blockReason: "company_or_blocked_scope",
        });
      }).pipe(Effect.scoped),
    );

    it.effect("模型不可用或失败记 error，且下一次扫描仍可重新评估同一 run", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sprite-err-" });
        const ledgerPath = path.join(dir, "cn-session-sprite.jsonl");
        const snaps = [snapshot("t-safe", "r-1")];
        const projectionStore = {
          findThread: () => Effect.succeed(threadDoc("t-safe")),
          getThreadShell: () => Effect.succeed(shellDoc()),
        };

        const unavailable = yield* runSessionSpriteScan(
          {
            projectionStore,
            ledgerPath,
            readConfig: () => enabledConfig,
            readSnapshots: () => snaps,
            now: Effect.succeed(NOW),
            resolveAdvisor: Effect.succeedNone,
          },
          { trigger: "periodic" },
        );
        expect(unavailable).toMatchObject({ scanned: 1, errors: 1, wouldAdvance: 0 });
        expect(unavailable.entries[0]?.blockReason).toBe("advisor_unavailable");

        const failedRun = yield* runSessionSpriteScan(
          {
            projectionStore,
            ledgerPath,
            readConfig: () => enabledConfig,
            readSnapshots: () => snaps,
            now: Effect.succeed(NOW + 1_000),
            resolveAdvisor: Effect.succeedSome(
              stubPromptAdvisorRuntime({
                runPrompt: () =>
                  Effect.fail(
                    new TextGenerationError({ operation: "samplePromptAdvisor", detail: "boom" }),
                  ),
              }),
            ),
          },
          { trigger: "periodic" },
        );
        expect(failedRun.errors).toBe(1);
        expect(failedRun.entries[0]?.blockReason).toBe("boom");

        const recovered = yield* runSessionSpriteScan(
          {
            projectionStore,
            ledgerPath,
            readConfig: () => enabledConfig,
            readSnapshots: () => snaps,
            now: Effect.succeed(NOW + 2_000),
            resolveAdvisor: Effect.succeedSome(
              stubPromptAdvisorRuntime({
                runPrompt: () =>
                  Effect.succeed(
                    JSON.stringify({ decisions: [{ index: 0, grade: "A", reason: "只读" }] }),
                  ),
              }),
            ),
          },
          { trigger: "periodic" },
        );
        expect(recovered.wouldAdvance).toBe(1);
        expect((yield* readSessionSpriteLedger(ledgerPath)).summary.totalEvaluated).toBe(3);
      }).pipe(Effect.scoped),
    );

    it.effect("单次定期扫描最多命中 1 条 would_advance；确定性护栏阻止伪装成 A 的授权项", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sprite-cap-" });
        const ledgerPath = path.join(dir, "cn-session-sprite.jsonl");
        let calls = 0;

        const snaps = [
          snapshot("t-auth", "r-0", {
            encoded: encoded({ kind: "next", label: "立项", fill: "正式立项并推送部署。" }),
          }),
          snapshot("t-1", "r-1"),
          snapshot("t-2", "r-2"),
        ];
        const projectionStore = {
          findThread: (id: string) => Effect.succeed(threadDoc(id)),
          getThreadShell: () => Effect.succeed(shellDoc()),
        };

        const result = yield* runSessionSpriteScan(
          {
            projectionStore,
            ledgerPath,
            readConfig: () => enabledConfig,
            readSnapshots: () => snaps,
            now: Effect.succeed(NOW),
            resolveAdvisor: Effect.succeedSome(
              stubPromptAdvisorRuntime({
                runPrompt: () => {
                  calls += 1;
                  return Effect.succeed(
                    JSON.stringify({ decisions: [{ index: 0, grade: "A", reason: "ok" }] }),
                  );
                },
              }),
            ),
          },
          { trigger: "periodic" },
        );

        expect(calls).toBe(2);
        expect(result.scanned).toBe(2);
        expect(result.blocked).toBe(1);
        expect(result.wouldAdvance).toBe(1);
        expect(result.entries[1]).toMatchObject({
          threadId: "t-auth",
          decision: "blocked_items",
          draftMessage: null,
        });
        expect(result.entries[0]?.threadId).toBe("t-1");
      }).pipe(Effect.scoped),
    );

    it.effect("后台轮询层可正常建立与销毁，不泄漏定时 fiber", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sprite-bg-" });
        yield* Layer.build(
          makeSessionSpriteBackgroundLayer({
            projectionStore: {
              findThread: () => Effect.succeed(null),
              getThreadShell: () => Effect.succeed(null),
            },
            ledgerPath: path.join(dir, "cn-session-sprite.jsonl"),
          }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("被拦截的公司线程连续扫描两次，第二次零新增且不阻塞后面个人线程的手动扫描", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sprite-dup-" });
        const ledgerPath = path.join(dir, "cn-session-sprite.jsonl");
        let advisorCalls = 0;
        let refinerCalls = 0;

        const snaps = [
          ...Array.from({ length: 5 }, (_, index) => snapshot(`t-work-${index}`, `r-${index}`)),
          snapshot("t-personal", "r-personal"),
        ];
        const projectionStore = {
          findThread: (id: string) =>
            Effect.succeed(
              id.startsWith("t-work-")
                ? threadDoc(id, { title: `GWH-${id}`, worktreePath: `/Users/me/work/${id}` })
                : threadDoc(id),
            ),
          getThreadShell: () => Effect.succeed(shellDoc()),
        };
        const deps = {
          projectionStore,
          ledgerPath,
          readConfig: () => enabledConfig,
          readSnapshots: () => snaps,
          now: Effect.succeed(NOW),
          resolveAdvisor: Effect.succeedSome(
            stubPromptAdvisorRuntime({
              runPrompt: () => {
                refinerCalls += 1;
                return Effect.fail(
                  new TextGenerationError({
                    operation: "samplePromptAdvisor",
                    detail: "wrong-slot",
                  }),
                );
              },
              runAdvisorPrompt: () => {
                advisorCalls += 1;
                return Effect.succeed(
                  JSON.stringify({ decisions: [{ index: 0, grade: "A", reason: "只读" }] }),
                );
              },
            }),
          ),
        };

        const first = yield* runSessionSpriteScan(deps, { trigger: "manual" });
        expect(first.scanned).toBe(5);
        expect(first.blocked).toBe(5);
        expect(first.wouldAdvance).toBe(0);
        expect(first.snapshotCount).toBe(6);
        expect(first.skipReason).toBeNull();
        expect(advisorCalls).toBe(0);

        const second = yield* runSessionSpriteScan(deps, { trigger: "manual" });
        expect(second.scanned).toBe(1);
        expect(second.wouldAdvance).toBe(1);
        expect(second.blocked).toBe(0);
        expect(second.entries[0]?.threadId).toBe("t-personal");
        expect(second.summary).toMatchObject({
          totalEvaluated: 6,
          blockedThread: 5,
          wouldAdvance: 1,
        });
        expect(advisorCalls).toBe(1);
        expect(refinerCalls).toBe(0);

        const third = yield* runSessionSpriteScan(deps, { trigger: "manual" });
        expect(third.scanned).toBe(0);
        expect(third.summary.totalEvaluated).toBe(6);
        expect((yield* readSessionSpriteLedger(ledgerPath)).summary.totalEvaluated).toBe(6);
      }).pipe(Effect.scoped),
    );

    it.effect("暂态 running/snoozed 与过期 latestRunId 快照跳过，不写账本也不调模型", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sprite-transient-" });
        const ledgerPath = path.join(dir, "cn-session-sprite.jsonl");
        let calls = 0;

        const snaps = [
          snapshot("t-running", "r-1"),
          snapshot("t-snoozed", "r-2"),
          snapshot("t-stale", "r-old"),
        ];
        const result = yield* runSessionSpriteScan(
          {
            projectionStore: {
              findThread: (id) =>
                Effect.succeed(
                  id === "t-snoozed"
                    ? threadDoc(id, { snoozedUntil: DateTime.makeUnsafe(NOW + 60_000) })
                    : threadDoc(id),
                ),
              getThreadShell: (id) =>
                Effect.succeed(
                  id === "t-running"
                    ? shellDoc({ activeRunId: "r-active", latestRunId: "r-1" })
                    : id === "t-stale"
                      ? shellDoc({ latestRunId: "r-new" })
                      : shellDoc({ latestRunId: "r-2" }),
                ),
            },
            ledgerPath,
            readConfig: () => enabledConfig,
            readSnapshots: () => snaps,
            now: Effect.succeed(NOW),
            resolveAdvisor: Effect.succeedSome(
              stubPromptAdvisorRuntime({
                runAdvisorPrompt: () => {
                  calls += 1;
                  return Effect.succeed("{}");
                },
              }),
            ),
          },
          { trigger: "manual" },
        );

        expect(calls).toBe(0);
        expect(result.scanned).toBe(0);
        expect(result.snapshotCount).toBe(3);
        expect(result.skipReason).toBeNull();
        expect(yield* fs.exists(ledgerPath)).toBe(false);
      }).pipe(Effect.scoped),
    );

    it.effect(
      "正确返回 snapshotCount 与 skipReason（quiet_hours / hourly_cap / no_snapshots）",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sprite-skip-" });
          const ledgerPath = path.join(dir, "cn-session-sprite.jsonl");
          const projectionStore = {
            findThread: () => Effect.succeed(threadDoc("t-1")),
            getThreadShell: () => Effect.succeed(shellDoc()),
          };

          const noSnaps = yield* runSessionSpriteScan(
            {
              projectionStore,
              ledgerPath,
              readConfig: () => enabledConfig,
              readSnapshots: () => [],
              now: Effect.succeed(NOW),
            },
            { trigger: "manual" },
          );
          expect(noSnaps).toMatchObject({
            scanned: 0,
            snapshotCount: 0,
            skipReason: "no_snapshots",
          });

          const localHour = DateTime.toDate(DateTime.makeUnsafe(NOW)).getHours();
          const quiet = yield* runSessionSpriteScan(
            {
              projectionStore,
              ledgerPath,
              readConfig: () => ({
                ...enabledConfig,
                sprite: {
                  ...enabledConfig.sprite,
                  quietHoursEnabled: true,
                  quietStartHour: localHour,
                  quietEndHour: (localHour + 2) % 24,
                },
              }),
              readSnapshots: () => [snapshot("t-1", "r-1")],
              now: Effect.succeed(NOW),
            },
            { trigger: "periodic" },
          );
          expect(quiet).toMatchObject({
            scanned: 0,
            snapshotCount: 1,
            skipReason: "quiet_hours",
          });

          const capped = yield* runSessionSpriteScan(
            {
              projectionStore,
              ledgerPath,
              readConfig: () => ({
                ...enabledConfig,
                sprite: { ...enabledConfig.sprite, maxGlobalPerHour: 0 },
              }),
              readSnapshots: () => [snapshot("t-1", "r-1"), snapshot("t-2", "r-2")],
              now: Effect.succeed(NOW),
            },
            { trigger: "manual" },
          );
          expect(capped).toMatchObject({
            scanned: 0,
            snapshotCount: 2,
            skipReason: "hourly_cap",
          });
        }).pipe(Effect.scoped),
    );
  });
});
