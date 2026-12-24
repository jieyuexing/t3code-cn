import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { TextGenerationError } from "@t3tools/contracts/git";
import {
  type ProjectId,
  type ProviderThreadId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";

import { PROMPT_ADVISOR_PREFIX } from "../textGeneration/promptAdvisor.cn.ts";
import { stubPromptAdvisorRuntime } from "../textGeneration/promptAdvisor.testkit.cn.ts";
import {
  DEFAULT_AUTO_SESSION_SPRITE_CONFIG,
  DEFAULT_PROMPT_ADVISOR_CONFIG,
  type PromptAdvisorConfig,
} from "../textGeneration/promptAdvisorConfig.cn.ts";
import {
  SESSION_SPRITE_NON_AUTH_HEADER,
  readSessionSpriteLedger,
} from "../textGeneration/sessionSprite.cn.ts";
import type { SessionSpriteAdvisorSnapshot } from "../textGeneration/sessionSpriteRegistry.cn.ts";
import type { ThreadManagementSendInput } from "./ThreadManagementService.ts";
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
            threadDoc("t-company", { title: "ACME-101 联调", worktreePath: "/Users/me/work/acme" }),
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
            resolveAdvisor: () =>
              Effect.succeedSome(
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

    it.effect("通过 loadAutoTags 规则拦截匹配标题/项目与危险命令，不依赖硬编码公司词", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sprite-autotag-" });
        const ledgerPath = path.join(dir, "cn-session-sprite.jsonl");
        const sentCalls: Array<ThreadManagementSendInput> = [];
        const autoConfig: PromptAdvisorConfig = {
          ...DEFAULT_PROMPT_ADVISOR_CONFIG,
          sprite: { ...DEFAULT_AUTO_SESSION_SPRITE_CONFIG, enabled: true },
        };
        const snaps = [
          snapshot("t-title-rule", "r-1", { sampledAt: NOW - 200 * 60_000 }),
          snapshot("t-cmd-rule", "r-2", {
            sampledAt: NOW - 200 * 60_000,
            encoded: encoded({
              kind: "next",
              label: "远程检查",
              fill: "执行 ssh demo-100-win status 检查进程。",
            }),
          }),
        ];
        const threads = new Map<string, ReturnType<typeof threadDoc>>([
          ["t-title-rule", threadDoc("t-title-rule", { title: "ACME-404 线上排查" })],
          ["t-cmd-rule", threadDoc("t-cmd-rule", { title: "个人工具排查" })],
        ]);

        const result = yield* runSessionSpriteScan(
          {
            projectionStore: {
              findThread: (id) => Effect.succeed(threads.get(id) ?? null),
              getThreadShell: (id) =>
                Effect.succeed(
                  threads.has(id)
                    ? shellDoc({
                        latestRunId: id === "t-title-rule" ? "r-1" : "r-2",
                        latestUserAuthoredMessageAt: DateTime.makeUnsafe(NOW - 200 * 60_000),
                      })
                    : null,
                ),
            },
            ledgerPath,
            loadAutoTags: () => ({
              version: 1,
              rules: [
                {
                  tag: "WORK",
                  titlePatterns: ["(?<![a-z0-9])ACME-\\d+(?![a-z0-9])"],
                  commandPatterns: ["ssh demo-100-win"],
                },
              ],
            }),
            getProjectInfo: () =>
              Effect.succeed({ workspaceRoot: "/Users/me/personal", title: "personal" }),
            sendToThread: (input) =>
              Effect.sync(() => {
                sentCalls.push(input);
                return {};
              }),
            readConfig: () => autoConfig,
            readSnapshots: () => snaps,
            now: Effect.succeed(NOW),
            resolveAdvisor: () =>
              Effect.succeedSome(
                stubPromptAdvisorRuntime({
                  runAdvisorPrompt: () =>
                    Effect.succeed(
                      JSON.stringify({ decisions: [{ index: 0, grade: "A", reason: "missed" }] }),
                    ),
                }),
              ),
          },
          { trigger: "periodic" },
        );

        expect(sentCalls).toHaveLength(0);
        expect(result.scanned).toBe(2);
        expect(result.blocked).toBe(2);
        expect(result.entries[0]).toMatchObject({
          threadId: "t-cmd-rule",
          decision: "blocked_items",
          blockReason: "no_a_grade_items",
        });
        expect(result.entries[1]).toMatchObject({
          threadId: "t-title-rule",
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
            resolveAdvisor: () => Effect.succeedNone,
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
            resolveAdvisor: () =>
              Effect.succeedSome(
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
            resolveAdvisor: () =>
              Effect.succeedSome(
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
            resolveAdvisor: () =>
              Effect.succeedSome(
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
                ? threadDoc(id, { title: `WORK-${id}`, worktreePath: `/Users/me/work/${id}` })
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
          resolveAdvisor: () =>
            Effect.succeedSome(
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
            resolveAdvisor: () =>
              Effect.succeedSome(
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

    it.effect(
      "auto 模式定期扫描真发一次且参数（createdBy/creationSource/commandId）与三合一协议头正确；手动扫描在 auto 下只写账本不真发",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sprite-auto-send-" });
          const ledgerPath = path.join(dir, "cn-session-sprite.jsonl");
          const sentCalls: Array<ThreadManagementSendInput> = [];

          const autoConfig: PromptAdvisorConfig = {
            ...DEFAULT_PROMPT_ADVISOR_CONFIG,
            sprite: { ...DEFAULT_AUTO_SESSION_SPRITE_CONFIG, enabled: true },
          };
          const snaps = [
            snapshot("t-auto", "r-auto-1", {
              sampledAt: NOW - 190 * 60_000,
              encoded: encoded(
                { kind: "challenge", label: "查边界", fill: "核验空输入分支。" },
                { kind: "next", label: "补单测", fill: "补一条单元测试并提交推送到个人仓。" },
                { kind: "angle", label: "强推", fill: "直接 git push --force origin main。" },
              ),
            }),
            snapshot("t-manual", "r-manual-1", {
              sampledAt: NOW - 10 * 60_000,
              encoded: encoded({ kind: "next", label: "小修", fill: "顺手修一下拼写错误。" }),
            }),
          ];
          const deps = {
            projectionStore: {
              findThread: (id: string) => Effect.succeed(threadDoc(id)),
              getThreadShell: (id: string) =>
                Effect.succeed(
                  shellDoc({
                    latestRunId: id === "t-auto" ? "r-auto-1" : "r-manual-1",
                    latestUserAuthoredMessageAt: DateTime.makeUnsafe(NOW - 200 * 60_000),
                  }),
                ),
            },
            ledgerPath,
            sendToThread: (input: ThreadManagementSendInput) =>
              Effect.sync(() => {
                sentCalls.push(input);
                return {};
              }),
            readConfig: () => autoConfig,
            readSnapshots: () => snaps,
            now: Effect.succeed(NOW),
            resolveAdvisor: () =>
              Effect.succeedSome(
                stubPromptAdvisorRuntime({
                  runAdvisorPrompt: () =>
                    Effect.succeed(
                      JSON.stringify({
                        decisions: [
                          { index: 0, grade: "A", reason: "safe" },
                          { index: 1, grade: "A", reason: "safe" },
                          { index: 2, grade: "A", reason: "missed force push" },
                        ],
                      }),
                    ),
                }),
              ),
          };

          const manual = yield* runSessionSpriteScan(
            { ...deps, readSnapshots: () => [snaps[1]!] },
            { trigger: "manual", bypassIdle: true },
          );
          expect(sentCalls).toHaveLength(0);
          expect(manual).toMatchObject({
            scanned: 1,
            advanced: 0,
            wouldAdvance: 1,
          });
          expect(manual.entries[0]).toMatchObject({
            mode: "auto",
            trigger: "manual",
            decision: "would_advance",
          });

          const periodic = yield* runSessionSpriteScan(deps, { trigger: "periodic" });
          expect(sentCalls).toHaveLength(1);
          expect(sentCalls[0]).toMatchObject({
            projectId: "proj-1",
            threadId: "t-auto",
            commandId: "sprite:t-auto:r-auto-1",
            messageId: "sprite-message:t-auto:r-auto-1",
            mode: "queue",
            createdBy: "agent",
            creationSource: "server",
          });
          expect(sentCalls[0]?.text).toContain("[自动推进｜非用户原话，闲置 1 小时后由小精灵发出]");
          expect(sentCalls[0]?.text).toContain(
            "请逐条回应以下几点：\n1. 核验空输入分支。\n2. 补一条单元测试并提交推送到个人仓。",
          );
          expect(sentCalls[0]?.text).not.toContain("--force");
          expect(periodic).toMatchObject({
            scanned: 1,
            advanced: 1,
            wouldAdvance: 0,
          });
          expect(periodic.entries[0]).toMatchObject({
            mode: "auto",
            trigger: "periodic",
            decision: "advanced",
          });
          expect(periodic.entries[0]?.droppedItems).toHaveLength(1);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "auto 模式下破坏性条目全剔光时不发消息并记 blocked_items；plan 模式线程直接拦截不调模型",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sprite-auto-drop-" });
          const ledgerPath = path.join(dir, "cn-session-sprite.jsonl");
          let sendCount = 0;
          let modelCalls = 0;

          const autoConfig: PromptAdvisorConfig = {
            ...DEFAULT_PROMPT_ADVISOR_CONFIG,
            sprite: { ...DEFAULT_AUTO_SESSION_SPRITE_CONFIG, enabled: true },
          };
          const snaps = [
            snapshot("t-plan", "r-plan", { sampledAt: NOW - 200 * 60_000 }),
            snapshot("t-destructive", "r-dest", {
              sampledAt: NOW - 200 * 60_000,
              encoded: encoded(
                { kind: "next", label: "重置", fill: "执行 git reset --hard HEAD~2" },
                { kind: "next", label: "提 PR", fill: "帮我提一个 PR 到上游" },
              ),
            }),
          ];

          const result = yield* runSessionSpriteScan(
            {
              projectionStore: {
                findThread: (id) =>
                  Effect.succeed(
                    id === "t-plan" ? threadDoc(id, { interactionMode: "plan" }) : threadDoc(id),
                  ),
                getThreadShell: (id) =>
                  Effect.succeed(
                    shellDoc({
                      latestRunId: id === "t-plan" ? "r-plan" : "r-dest",
                    }),
                  ),
              },
              ledgerPath,
              sendToThread: () =>
                Effect.sync(() => {
                  sendCount += 1;
                  return {};
                }),
              readConfig: () => autoConfig,
              readSnapshots: () => snaps,
              now: Effect.succeed(NOW),
              resolveAdvisor: () =>
                Effect.succeedSome(
                  stubPromptAdvisorRuntime({
                    runAdvisorPrompt: () => {
                      modelCalls += 1;
                      return Effect.succeed(
                        JSON.stringify({
                          decisions: [
                            { index: 0, grade: "A", reason: "missed" },
                            { index: 1, grade: "A", reason: "missed" },
                          ],
                        }),
                      );
                    },
                  }),
                ),
            },
            { trigger: "periodic" },
          );

          expect(sendCount).toBe(0);
          expect(modelCalls).toBe(1);
          expect(result.scanned).toBe(2);
          expect(result.blocked).toBe(2);
          expect(result.entries[0]).toMatchObject({
            threadId: "t-destructive",
            decision: "blocked_items",
            blockReason: "no_a_grade_items",
          });
          expect(result.entries[1]).toMatchObject({
            threadId: "t-plan",
            decision: "blocked_thread",
            blockReason: "non_default_interaction_mode",
          });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "小精灵发出的消息更新 latestUserMessageAt 但不重置计数（含 latestUserAuthoredMessageAt 为空场景），第 4 轮被 thread_turn_cap_reached 拦",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sprite-loop-cap-" });
          const ledgerPath = path.join(dir, "cn-session-sprite.jsonl");
          let sendCount = 0;

          const autoConfig: PromptAdvisorConfig = {
            ...DEFAULT_PROMPT_ADVISOR_CONFIG,
            sprite: {
              ...DEFAULT_AUTO_SESSION_SPRITE_CONFIG,
              enabled: true,
              maxGlobalPerHour: 12,
            },
          };

          for (const round of [1, 2, 3, 4]) {
            const roundNow = NOW + round * 190 * 60_000;
            const runId = `r-round-${round}`;
            const res = yield* runSessionSpriteScan(
              {
                projectionStore: {
                  findThread: () => Effect.succeed(threadDoc("t-loop")),
                  getThreadShell: () =>
                    Effect.succeed(
                      shellDoc({
                        latestRunId: runId,
                        latestUserAuthoredMessageAt: null,
                        latestUserMessageAt: DateTime.makeUnsafe(roundNow - 185 * 60_000),
                      }),
                    ),
                },
                ledgerPath,
                sendToThread: () =>
                  Effect.sync(() => {
                    sendCount += 1;
                    return {};
                  }),
                readConfig: () => autoConfig,
                readSnapshots: () => [
                  snapshot("t-loop", runId, { sampledAt: roundNow - 185 * 60_000 }),
                ],
                now: Effect.succeed(roundNow),
                resolveAdvisor: () =>
                  Effect.succeedSome(
                    stubPromptAdvisorRuntime({
                      runAdvisorPrompt: () =>
                        Effect.succeed(
                          JSON.stringify({ decisions: [{ index: 0, grade: "A", reason: "ok" }] }),
                        ),
                    }),
                  ),
              },
              { trigger: "periodic" },
            );

            if (round <= 3) {
              expect(res.advanced, `round ${round}`).toBe(1);
            } else {
              expect(res.advanced).toBe(0);
              expect(res.blocked).toBe(1);
              expect(res.entries[0]).toMatchObject({
                threadId: "t-loop",
                runId: "r-round-4",
                decision: "blocked_thread",
                blockReason: "thread_turn_cap_reached",
              });
            }
          }
          expect(sendCount).toBe(3);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "auto 模式分级期间若线程开始运行或 latestRunId 变化，发送前二次确认跳过且不发消息",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sprite-race-" });
          const ledgerPath = path.join(dir, "cn-session-sprite.jsonl");
          let sendCount = 0;
          let shellReads = 0;

          const autoConfig: PromptAdvisorConfig = {
            ...DEFAULT_PROMPT_ADVISOR_CONFIG,
            sprite: { ...DEFAULT_AUTO_SESSION_SPRITE_CONFIG, enabled: true },
          };

          const result = yield* runSessionSpriteScan(
            {
              projectionStore: {
                findThread: () => Effect.succeed(threadDoc("t-race")),
                getThreadShell: () =>
                  Effect.sync(() => {
                    shellReads += 1;
                    return shellReads === 1
                      ? shellDoc({ latestRunId: "r-1", activeRunId: null })
                      : shellDoc({ latestRunId: "r-2", activeRunId: "r-2" });
                  }),
              },
              ledgerPath,
              sendToThread: () =>
                Effect.sync(() => {
                  sendCount += 1;
                  return {};
                }),
              readConfig: () => autoConfig,
              readSnapshots: () => [snapshot("t-race", "r-1", { sampledAt: NOW - 200 * 60_000 })],
              now: Effect.succeed(NOW),
              resolveAdvisor: () =>
                Effect.succeedSome(
                  stubPromptAdvisorRuntime({
                    runAdvisorPrompt: () =>
                      Effect.succeed(
                        JSON.stringify({ decisions: [{ index: 0, grade: "A", reason: "ok" }] }),
                      ),
                  }),
                ),
            },
            { trigger: "periodic" },
          );

          expect(shellReads).toBe(2);
          expect(sendCount).toBe(0);
          expect(result.scanned).toBe(0);
          expect(result.advanced).toBe(0);
        }).pipe(Effect.scoped),
    );
  });

  it.layer(NodeServices.layer)("P2 三道护栏与瞬时低额度恢复", (it) => {
    it.effect(
      "绑定定时任务线程（即使标题不含定时任务）拦截为 scheduled_task，listScheduledTaskThreadIds 出错时安全降级",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sprite-sched-" });
          const ledgerPath = path.join(dir, "cn-session-sprite.jsonl");
          let modelCalls = 0;

          const snaps = [snapshot("t-bound", "r-1"), snapshot("t-normal", "r-2")];
          const threads = new Map([
            ["t-bound", threadDoc("t-bound", { title: "每天跑一下仓库健康检查" })],
            ["t-normal", threadDoc("t-normal", { title: "正常个人重构线" })],
          ]);
          const projectionStore = {
            findThread: (id: string) => Effect.succeed(threads.get(id) ?? null),
            getThreadShell: () => Effect.succeed(shellDoc()),
          };

          const blocked = yield* runSessionSpriteScan(
            {
              projectionStore,
              ledgerPath,
              readConfig: () => enabledConfig,
              readSnapshots: () => [snaps[0]!],
              listScheduledTaskThreadIds: () => Effect.succeed(new Set(["t-bound"])),
              now: Effect.succeed(NOW),
              resolveAdvisor: () =>
                Effect.succeedSome(
                  stubPromptAdvisorRuntime({
                    runAdvisorPrompt: () => {
                      modelCalls += 1;
                      return Effect.succeed("{}");
                    },
                  }),
                ),
            },
            { trigger: "manual" },
          );
          expect(modelCalls).toBe(0);
          expect(blocked.entries[0]).toMatchObject({
            threadId: "t-bound",
            decision: "blocked_thread",
            blockReason: "scheduled_task",
          });

          const degraded = yield* runSessionSpriteScan(
            {
              projectionStore,
              ledgerPath,
              readConfig: () => enabledConfig,
              readSnapshots: () => [snaps[1]!],
              listScheduledTaskThreadIds: () => Effect.die("db busy"),
              now: Effect.succeed(NOW),
              resolveAdvisor: () =>
                Effect.succeedSome(
                  stubPromptAdvisorRuntime({
                    runAdvisorPrompt: () => {
                      modelCalls += 1;
                      return Effect.succeed(
                        JSON.stringify({ decisions: [{ index: 0, grade: "A", reason: "只读" }] }),
                      );
                    },
                  }),
                ),
            },
            { trigger: "manual" },
          );
          expect(modelCalls).toBe(1);
          expect(degraded.wouldAdvance).toBe(1);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "createdBy=agent 且 creationSource=mcp 的准备线程拦截为 agent_launched_thread 且只记 1 条",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sprite-mcp-" });
          const ledgerPath = path.join(dir, "cn-session-sprite.jsonl");
          let modelCalls = 0;

          const deps = {
            projectionStore: {
              findThread: () =>
                Effect.succeed(threadDoc("t-mcp", { createdBy: "agent", creationSource: "mcp" })),
              getThreadShell: () => Effect.succeed(shellDoc()),
            },
            ledgerPath,
            readConfig: () => enabledConfig,
            readSnapshots: () => [snapshot("t-mcp", "r-mcp-1")],
            now: Effect.succeed(NOW),
            resolveAdvisor: () =>
              Effect.succeedSome(
                stubPromptAdvisorRuntime({
                  runAdvisorPrompt: () => {
                    modelCalls += 1;
                    return Effect.succeed("{}");
                  },
                }),
              ),
          };

          const first = yield* runSessionSpriteScan(deps, { trigger: "manual" });
          expect(modelCalls).toBe(0);
          expect(first.scanned).toBe(1);
          expect(first.entries[0]).toMatchObject({
            threadId: "t-mcp",
            decision: "blocked_thread",
            blockReason: "agent_launched_thread",
          });

          const second = yield* runSessionSpriteScan(deps, { trigger: "manual" });
          expect(second.scanned).toBe(0);
          expect((yield* readSessionSpriteLedger(ledgerPath)).summary.totalEvaluated).toBe(1);
        }).pipe(Effect.scoped),
    );

    it.effect("contextUsage 超占比、超绝对值拦截 context_too_large，缺失时放行", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sprite-ctx-" });
        const ledgerPath = path.join(dir, "cn-session-sprite.jsonl");
        let modelCalls = 0;

        const contexts = new Map<string, unknown>([
          ["pt-pct", { usedTokens: 70_000, maxTokens: 100_000 }],
          ["pt-tok", { usedTokens: 160_000, maxTokens: 1_000_000 }],
          ["pt-missing", null],
          ["pt-ok", { usedTokens: 50_000, maxTokens: 200_000 }],
        ]);
        const snaps = [
          snapshot("t-pct", "r-1"),
          snapshot("t-tok", "r-2"),
          snapshot("t-missing", "r-3"),
          snapshot("t-ok", "r-4"),
        ];
        const projectionStore = {
          findThread: (id: string) =>
            Effect.succeed(
              threadDoc(id, {
                providerInstanceId: "codex" as ProviderInstanceId,
                activeProviderThreadId: `pt-${id.slice(2)}` as ProviderThreadId,
              }),
            ),
          getThreadShell: () => Effect.succeed(shellDoc()),
          getThreadProviderContext: (threadId: string) => {
            const ptId = `pt-${threadId.slice(2)}` as ProviderThreadId;
            return Effect.succeed({
              thread: threadDoc(threadId),
              providerSessions: [],
              providerThreads: [
                {
                  id: ptId,
                  contextUsage: contexts.get(ptId) ?? null,
                } as never,
              ],
            });
          },
        };

        const result = yield* runSessionSpriteScan(
          {
            projectionStore,
            ledgerPath,
            readConfig: () => enabledConfig,
            readSnapshots: () => snaps,
            now: Effect.succeed(NOW),
            resolveAdvisor: () =>
              Effect.succeedSome(
                stubPromptAdvisorRuntime({
                  runAdvisorPrompt: () => {
                    modelCalls += 1;
                    return Effect.succeed(
                      JSON.stringify({ decisions: [{ index: 0, grade: "A", reason: "只读" }] }),
                    );
                  },
                }),
              ),
          },
          { trigger: "manual" },
        );

        expect(modelCalls).toBe(2);
        expect(result.scanned).toBe(4);
        expect(result.blocked).toBe(2);
        expect(result.wouldAdvance).toBe(2);
        const byThread = new Map(result.entries.map((entry) => [entry.threadId, entry]));
        expect(byThread.get("t-pct")).toMatchObject({
          decision: "blocked_thread",
          blockReason: "context_too_large",
        });
        expect(byThread.get("t-tok")).toMatchObject({
          decision: "blocked_thread",
          blockReason: "context_too_large",
        });
        expect(byThread.get("t-missing")?.decision).toBe("would_advance");
        expect(byThread.get("t-ok")?.decision).toBe("would_advance");
      }).pipe(Effect.scoped),
    );

    it.effect(
      "provider_low_quota 拦截低余量、缺失放行、连续扫描只写 1 条账本不刷屏、额度恢复后同一 run 可重测通过",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sprite-quota-" });
          const ledgerPath = path.join(dir, "cn-session-sprite.jsonl");
          let modelCalls = 0;
          let usedPercent = 92;

          const makeProvider = (instanceId: string, used: number | null): ServerProvider =>
            ({
              instanceId: instanceId as ProviderInstanceId,
              ...(used === null
                ? {}
                : {
                    usageLimits: {
                      checkedAt: "2026-12-07T00:00:00.000Z",
                      windows: [{ id: "session", kind: "session", label: "5h", usedPercent: used }],
                    },
                  }),
            }) as unknown as ServerProvider;

          const snaps = [snapshot("t-quota", "r-q1"), snapshot("t-no-limits", "r-q2")];
          const deps = {
            projectionStore: {
              findThread: (id: string) =>
                Effect.succeed(
                  threadDoc(id, {
                    providerInstanceId: (id === "t-quota"
                      ? "codex"
                      : "missing-provider") as ProviderInstanceId,
                  }),
                ),
              getThreadShell: () => Effect.succeed(shellDoc()),
            },
            ledgerPath,
            readConfig: () => enabledConfig,
            readSnapshots: () => [snaps[0]!],
            listProviders: () => Effect.succeed([makeProvider("codex", usedPercent)]),
            now: Effect.succeed(NOW),
            resolveAdvisor: () =>
              Effect.succeedSome(
                stubPromptAdvisorRuntime({
                  runAdvisorPrompt: () => {
                    modelCalls += 1;
                    return Effect.succeed(
                      JSON.stringify({ decisions: [{ index: 0, grade: "A", reason: "只读" }] }),
                    );
                  },
                }),
              ),
          };

          const first = yield* runSessionSpriteScan(deps, { trigger: "periodic" });
          expect(modelCalls).toBe(0);
          expect(first.scanned).toBe(1);
          expect(first.blocked).toBe(1);
          expect(first.entries[0]).toMatchObject({
            threadId: "t-quota",
            runId: "r-q1",
            decision: "blocked_thread",
            blockReason: "provider_low_quota",
          });

          const second = yield* runSessionSpriteScan(
            { ...deps, now: Effect.succeed(NOW + 10 * 60_000) },
            { trigger: "periodic" },
          );
          expect(modelCalls).toBe(0);
          expect(second.scanned).toBe(0);
          expect(second.blocked).toBe(0);
          expect((yield* readSessionSpriteLedger(ledgerPath)).summary.totalEvaluated).toBe(1);

          usedPercent = 20;
          const recovered = yield* runSessionSpriteScan(
            { ...deps, now: Effect.succeed(NOW + 5 * 60 * 60_000) },
            { trigger: "periodic" },
          );
          expect(modelCalls).toBe(1);
          expect(recovered.scanned).toBe(1);
          expect(recovered.wouldAdvance).toBe(1);
          expect(recovered.entries[0]).toMatchObject({
            threadId: "t-quota",
            runId: "r-q1",
            decision: "would_advance",
          });
          expect((yield* readSessionSpriteLedger(ledgerPath)).summary.totalEvaluated).toBe(2);

          const noLimits = yield* runSessionSpriteScan(
            {
              ...deps,
              readSnapshots: () => [snaps[1]!],
              listProviders: () => Effect.succeed([makeProvider("codex", null)]),
            },
            { trigger: "manual" },
          );
          expect(noLimits.wouldAdvance).toBe(1);
        }).pipe(Effect.scoped),
    );
  });
});
