// oxlint-disable effecttsgo/node-builtin-import -- test fixture setup uses sync fs/path and deterministic timestamps.
// oxlint-disable effecttsgo/global-date -- test fixture timestamps are deterministic.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { type ServerProvider } from "@t3tools/contracts/server";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  CN_DISPATCH_BALANCER_FILE,
  balanceDelegatedTarget,
  balanceScheduledModelSelection,
  guardCompanyDataTarget,
  keepsCompanyDataLocal,
  planScheduledFailoverCn,
  planTurnBoundaryFailoverCn,
  planUsageLimitFailoverCn,
  refuseCompanyDataOnRequestedTarget,
  refuseDispatchBelowLead,
  resetDispatchBalancerStateForTests,
  type FailoverThread,
} from "./dispatchBalancer.cn.ts";
import { AUTO_TAGS_FILE } from "../orchestration-v2/autoTagReactor.cn.ts";

const NOW = Date.parse("2026-12-09T02:00:00.000Z");
const hoursLater = (h: number) => new Date(NOW + h * 3600_000).toISOString();
const freshAt = new Date(NOW - 60_000).toISOString();

// 测试文件在 code/public/fork/<检出>/apps/server/src/mcp，往上 6 级是 code/public/，modelpace 在那里。
const MODELPACE_ENTRY = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../../../../../..",
  "modelpace/src/index.mjs",
);

function resolveModelpaceEntry(): string {
  if (NodeFS.existsSync(MODELPACE_ENTRY)) return MODELPACE_ENTRY;
  throw new Error(`modelpace entry not found for dispatchBalancer.cn.test.ts: ${MODELPACE_ENTRY}`);
}

function makeProvider(
  instanceId: string,
  driver: string,
  windows: Array<{
    readonly id: string;
    readonly label: string;
    readonly usedPercent: number;
    readonly resetsAt: string;
    readonly windowDurationMins: number;
  }>,
  checkedAt = freshAt,
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    displayName: instanceId,
    enabled: true,
    status: "ready",
    authStatus: "authenticated",
    models: [],
    capabilities: { sessionModelSwitch: "in-session" },
    checkedAt,
    usageLimits: {
      status: "available",
      checkedAt,
      windows,
    },
  } as unknown as ServerProvider;
}

function makeTestPolicy() {
  return {
    schemaVersion: 2,
    tiers: ["T1", "T2"],
    defaultTier: "T1",
    taskToSlot: {
      general: "worker",
      research: "worker",
      review: "review",
      slice: "worker",
      long: "heavy",
    },
    instances: {
      antigravity: {
        driver: "antigravity",
        scoreProvider: "antigravity-ultra",
        tiers: ["T1", "T2"],
        enabled: true,
        shortWindowMaxUsedPercent: 90,
      },
      antigravity_2: {
        driver: "antigravity",
        scoreProvider: "antigravity-pro",
        tiers: ["T1", "T2"],
        enabled: true,
        shortWindowMaxUsedPercent: 70,
      },
      claudeAgent: {
        driver: "claudeAgent",
        scoreProvider: "claude",
        tiers: ["T1", "T2"],
        enabled: true,
      },
    },
    slots: {
      worker: {
        balanceMode: "pace-first",
        candidates: [
          {
            id: "pro-hydrogen-worker",
            instanceId: "antigravity_2",
            model: "gemini-4-hydrogen",
            pool: "gemini",
            effort: "high",
            maxShortUsedPercent: 70,
            priority: 1,
          },
          {
            id: "ultra-hydrogen-worker",
            instanceId: "antigravity",
            model: "gemini-4-hydrogen",
            pool: "gemini",
            effort: "high",
            priority: 1,
          },
          {
            id: "claude-sonnet-worker",
            instanceId: "claudeAgent",
            model: "claude-sonnet-5-5",
            effort: "high",
            priority: 1,
          },
        ],
      },
      heavy: {
        balanceMode: "quality-first",
        candidates: [
          {
            id: "ultra-carbon-heavy",
            instanceId: "antigravity",
            model: "gemini-4-carbon",
            pool: "gemini",
            effort: "high",
            priority: 1,
          },
          {
            id: "claude-opus-heavy",
            instanceId: "claudeAgent",
            model: "claude-opus-5-5",
            effort: "high",
            priority: 2,
          },
        ],
      },
    },
    pacing: {
      paceMarginPercent: 10,
      concurrencyPenaltyPercent: 8,
    },
    scoring: {
      mode: "demote",
      minPassRate: 0.85,
      minSamples: 5,
    },
  };
}

const tempDirs: Array<string> = [];

function setupBridgeDir(
  overrides?: Partial<{ enabled: boolean; policy: Record<string, unknown> }>,
): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-dispatch-balancer-"));
  tempDirs.push(dir);
  const policyPath = NodePath.join(dir, "dispatch.json");
  NodeFS.writeFileSync(policyPath, JSON.stringify(overrides?.policy ?? makeTestPolicy()), "utf8");
  NodeFS.writeFileSync(
    NodePath.join(dir, CN_DISPATCH_BALANCER_FILE),
    JSON.stringify({
      version: 1,
      enabled: overrides?.enabled ?? true,
      modelpaceEntry: resolveModelpaceEntry(),
      configPath: policyPath,
    }),
    "utf8",
  );
  return dir;
}

afterEach(() => {
  resetDispatchBalancerStateForTests();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("dispatchBalancer.cn (B-1)", () => {
  const makeProviders = () => [
    makeProvider("antigravity_2", "antigravity", [
      {
        id: "gemini-5h",
        label: "Gemini 5h",
        usedPercent: 10,
        resetsAt: hoursLater(4.5),
        windowDurationMins: 300,
      },
      {
        id: "gemini-weekly",
        label: "Gemini Weekly",
        usedPercent: 35,
        resetsAt: hoursLater(96),
        windowDurationMins: 10080,
      },
    ]),
    makeProvider("antigravity", "antigravity", [
      {
        id: "gemini-5h",
        label: "Gemini 5h",
        usedPercent: 10,
        resetsAt: hoursLater(4.5),
        windowDurationMins: 300,
      },
      {
        id: "gemini-weekly",
        label: "Gemini Weekly",
        usedPercent: 75,
        resetsAt: hoursLater(96),
        windowDurationMins: 10080,
      },
    ]),
    makeProvider("claudeAgent", "claudeAgent", [
      {
        id: "five_hour",
        label: "Session",
        usedPercent: 15,
        resetsAt: hoursLater(4.5),
        windowDurationMins: 300,
      },
      {
        id: "seven_day",
        label: "Weekly",
        usedPercent: 45,
        resetsAt: hoursLater(96),
        windowDurationMins: 10080,
      },
    ]),
  ];

  it.effect(
    "rebalances quota-blocked explicit target to peer pool winner and preserves options",
    () =>
      Effect.gen(function* () {
        const stateDir = setupBridgeDir();
        const next = yield* balanceDelegatedTarget({
          stateDir,
          nowMs: NOW,
          taskText: "Implement slice A",
          role: "implementation",
          providers: makeProviders(),
          target: {
            providerInstanceId: ProviderInstanceId.make("antigravity"),
            model: "gemini-4-hydrogen",
            options: [{ id: "thought_level", value: "high" }],
          },
        });

        expect(next?.providerInstanceId).toBe("antigravity_2");
        expect(next?.model).toBe("gemini-4-hydrogen");
        expect(next?.options).toEqual([{ id: "thought_level", value: "high" }]);
      }),
  );

  it.effect("translates options across drivers when both Antigravity accounts are blocked", () =>
    Effect.gen(function* () {
      const stateDir = setupBridgeDir();
      const providers = [
        makeProvider("antigravity_2", "antigravity", [
          {
            id: "gemini-5h",
            label: "Gemini 5h",
            usedPercent: 78,
            resetsAt: hoursLater(4.5),
            windowDurationMins: 300,
          },
          {
            id: "gemini-weekly",
            label: "Gemini Weekly",
            usedPercent: 35,
            resetsAt: hoursLater(96),
            windowDurationMins: 10080,
          },
        ]),
        makeProvider("antigravity", "antigravity", [
          {
            id: "gemini-5h",
            label: "Gemini 5h",
            usedPercent: 10,
            resetsAt: hoursLater(4.5),
            windowDurationMins: 300,
          },
          {
            id: "gemini-weekly",
            label: "Gemini Weekly",
            usedPercent: 75,
            resetsAt: hoursLater(96),
            windowDurationMins: 10080,
          },
        ]),
        makeProvider("claudeAgent", "claudeAgent", [
          {
            id: "five_hour",
            label: "Session",
            usedPercent: 15,
            resetsAt: hoursLater(4.5),
            windowDurationMins: 300,
          },
          {
            id: "seven_day",
            label: "Weekly",
            usedPercent: 45,
            resetsAt: hoursLater(96),
            windowDurationMins: 10080,
          },
        ]),
      ];

      const next = yield* balanceDelegatedTarget({
        stateDir,
        nowMs: NOW,
        taskText: "Implement slice B",
        role: "implementation",
        providers,
        target: {
          providerInstanceId: ProviderInstanceId.make("antigravity"),
          model: "gemini-4-hydrogen",
          options: [{ id: "thought_level", value: "high" }],
        },
      });

      expect(next?.providerInstanceId).toBe("claudeAgent");
      expect(next?.model).toBe("claude-sonnet-5-5");
      expect(next?.options).toEqual([{ id: "effort", value: "high" }]);
    }),
  );

  it.effect("spreads 3 simultaneous dispatches across instances via in-flight leases", () =>
    Effect.gen(function* () {
      const stateDir = setupBridgeDir();
      const providers = [
        makeProvider("antigravity_2", "antigravity", [
          {
            id: "gemini-5h",
            label: "Gemini 5h",
            usedPercent: 10,
            resetsAt: hoursLater(4.5),
            windowDurationMins: 300,
          },
          {
            id: "gemini-weekly",
            label: "Gemini Weekly",
            usedPercent: 35,
            resetsAt: hoursLater(96),
            windowDurationMins: 10080,
          },
        ]),
        makeProvider("antigravity", "antigravity", [
          {
            id: "gemini-5h",
            label: "Gemini 5h",
            usedPercent: 10,
            resetsAt: hoursLater(4.5),
            windowDurationMins: 300,
          },
          {
            id: "gemini-weekly",
            label: "Gemini Weekly",
            usedPercent: 38,
            resetsAt: hoursLater(96),
            windowDurationMins: 10080,
          },
        ]),
        makeProvider("claudeAgent", "claudeAgent", [
          {
            id: "five_hour",
            label: "Session",
            usedPercent: 10,
            resetsAt: hoursLater(4.5),
            windowDurationMins: 300,
          },
          {
            id: "seven_day",
            label: "Weekly",
            usedPercent: 40,
            resetsAt: hoursLater(96),
            windowDurationMins: 10080,
          },
        ]),
      ];

      const chosen: Array<string | undefined> = [];
      for (let i = 0; i < 3; i++) {
        const next = yield* balanceDelegatedTarget({
          stateDir,
          nowMs: NOW,
          taskText: `Parallel slice ${i}`,
          role: "implementation",
          providers,
          target: undefined,
        });
        chosen.push(next?.providerInstanceId);
      }

      expect(chosen).toEqual(["antigravity_2", "antigravity", "claudeAgent"]);
    }),
  );

  it.effect(
    "respects heavy quality-first slot, pin directive, disabled bridge, and balances new-thread schedules",
    () =>
      Effect.gen(function* () {
        const stateDir = setupBridgeDir();
        const providers = makeProviders();

        const heavy = yield* balanceDelegatedTarget({
          stateDir,
          nowMs: NOW,
          taskText: "Hard refactor",
          providers,
          target: {
            providerInstanceId: ProviderInstanceId.make("antigravity"),
            model: "gemini-4-carbon",
          },
        });
        expect(heavy?.providerInstanceId).toBe("antigravity");
        expect(heavy?.model).toBe("gemini-4-carbon");

        const pinned = yield* balanceDelegatedTarget({
          stateDir,
          nowMs: NOW,
          taskText: "强制模型：antigravity/gemini-4-hydrogen\n执行任务",
          providers,
          target: {
            providerInstanceId: ProviderInstanceId.make("antigravity"),
            model: "gemini-4-hydrogen",
          },
        });
        expect(pinned?.providerInstanceId).toBe("antigravity");

        const scheduled: ModelSelection = {
          instanceId: ProviderInstanceId.make("antigravity"),
          model: "gemini-4-hydrogen",
          options: [{ id: "thought_level", value: "high" }],
        };
        const nextScheduled = yield* balanceScheduledModelSelection({
          stateDir,
          nowMs: NOW,
          prompt: "Scheduled check",
          providers,
          modelSelection: scheduled,
        });
        expect(nextScheduled.instanceId).toBe("antigravity_2");

        const disabledDir = setupBridgeDir({ enabled: false });
        const passthrough = yield* balanceDelegatedTarget({
          stateDir: disabledDir,
          nowMs: NOW,
          taskText: "Normal slice",
          providers,
          target: {
            providerInstanceId: ProviderInstanceId.make("antigravity"),
            model: "gemini-4-hydrogen",
          },
        });
        expect(passthrough?.providerInstanceId).toBe("antigravity");
      }),
  );
});

function makeTierPolicy() {
  return {
    schemaVersion: 2,
    tiers: ["T0", "T1", "T2", "T3", "T4"],
    defaultTier: "T3",
    taskToSlot: {
      general: "worker",
      research: "worker",
      review: "worker",
      slice: "worker",
      long: "worker",
    },
    instances: {
      antigravity: {
        driver: "antigravity",
        scoreProvider: "antigravity-ultra",
        enabled: true,
        modelTiers: {
          "gemini-4-carbon": "T0",
          "gemini-4-neon": "T1",
          "gemini-4-hydrogen": "T2",
          "*": "T3",
        },
      },
      claudeAgent: {
        driver: "claudeAgent",
        scoreProvider: "claude",
        enabled: true,
        modelTiers: { "claude-opus-5-5": "T1", "claude-sonnet-5-5": "T2" },
      },
      opencode: {
        driver: "opencode",
        scoreProvider: "opencode",
        enabled: true,
        thirdParty: true,
        modelTiers: { "*": "T4" },
      },
    },
    slots: {
      lead: {
        balanceMode: "quality-first",
        maxTier: "T1",
        candidates: [
          {
            id: "claude-opus-lead",
            instanceId: "claudeAgent",
            model: "claude-opus-5-5",
            tiers: ["T1", "T2", "T3", "T4"],
            priority: 1,
          },
        ],
      },
      worker: {
        balanceMode: "pace-first",
        candidates: [
          {
            id: "ultra-hydrogen-worker",
            instanceId: "antigravity",
            model: "gemini-4-hydrogen",
            tiers: ["T2", "T3", "T4"],
            pool: "gemini",
            effort: "high",
            priority: 1,
          },
          {
            id: "opencode-neon-worker",
            instanceId: "opencode",
            model: "google-ai-plan/gemini-4-neon",
            tiers: ["T4"],
            priority: 1,
          },
        ],
      },
    },
    pacing: { paceMarginPercent: 10, concurrencyPenaltyPercent: 8 },
    scoring: { mode: "demote", minPassRate: 0.85, minSamples: 5 },
  };
}

function setupTierDir(): { readonly stateDir: string; readonly universeRoot: string } {
  const stateDir = setupBridgeDir({ policy: makeTierPolicy() });
  const universeRoot = NodePath.join(stateDir, "universe");
  NodeFS.writeFileSync(
    NodePath.join(stateDir, AUTO_TAGS_FILE),
    JSON.stringify({
      version: 1,
      rules: [
        {
          tag: "ETECH",
          projectRoots: [universeRoot],
          relativePathPrefixes: ["work"],
          commandPatterns: ["ssh etech-141-win"],
          titlePatterns: ["(?<![a-z0-9])etech(?![a-z0-9])"],
        },
      ],
    }),
    "utf8",
  );
  return { stateDir, universeRoot };
}

const selection = (instanceId: string, model: string) => ({
  instanceId: ProviderInstanceId.make(instanceId),
  model,
});

describe("dispatch authority and company data tiers (cn)", () => {
  const providers = [
    makeProvider("antigravity", "antigravity", [
      {
        id: "gemini-5h",
        label: "Gemini 5h",
        usedPercent: 10,
        resetsAt: hoursLater(4.5),
        windowDurationMins: 300,
      },
    ]),
    makeProvider("opencode", "opencode", []),
  ];

  it.effect("refuses a T2 caller, lets a T1 caller and an unknown model through", () =>
    Effect.gen(function* () {
      const { stateDir } = setupTierDir();
      const refused = yield* Effect.flip(
        refuseDispatchBelowLead(
          "delegate_task",
          selection("antigravity", "gemini-4-hydrogen"),
          stateDir,
        ),
      );
      expect(refused.code).toBe("capability_denied");
      expect(refused.message).toContain("只接活");

      for (const caller of [
        selection("antigravity", "gemini-4-neon"),
        selection("claudeAgent", "claude-opus-5-5[1m]"),
        selection("claudeAgent", "claude-fable-5-1"),
        selection("pi_lmstudio", "lmstudio/qwen4-35b-a3b"),
      ]) {
        yield* refuseDispatchBelowLead("delegate_task", caller, stateDir);
      }
    }),
  );

  it.effect("moves an ETECH task off opencode, or refuses when nothing can take it", () =>
    Effect.gen(function* () {
      const { stateDir, universeRoot } = setupTierDir();
      const etechCwd = {
        workspaceRoot: universeRoot,
        worktreePath: null,
        cwd: NodePath.join(universeRoot, "work", "proj"),
      };
      const rerouted = yield* guardCompanyDataTarget({
        operation: "delegate_task",
        target: selection("opencode", "google-ai-plan/gemini-4-neon"),
        context: Effect.succeed(etechCwd),
        reroute: { taskText: "slice", providers, nowMs: NOW },
        stateDir,
      });
      expect(rerouted?.target.providerInstanceId).toBe("antigravity");
      expect(rerouted?.target.model).toBe("gemini-4-hydrogen");
      expect(rerouted?.note).toContain("改派到 antigravity·gemini-4-hydrogen");

      const pinned = yield* Effect.flip(
        guardCompanyDataTarget({
          operation: "delegate_task",
          target: selection("opencode", "google-ai-plan/gemini-4-neon"),
          context: Effect.succeed(etechCwd),
          reroute: { taskText: "强制模型：opencode", providers, nowMs: NOW },
          stateDir,
        }),
      );
      expect(pinned.code).toBe("capability_denied");

      for (const context of [
        { workspaceRoot: null, worktreePath: null, threadTags: ["ETECH"] },
        { workspaceRoot: null, worktreePath: null, threadTitle: "1211_etech 回归" },
        {
          workspaceRoot: universeRoot,
          worktreePath: null,
          text: `目标目录：${NodePath.join(universeRoot, "work", "proj")}。`,
        },
        { workspaceRoot: null, worktreePath: null, text: "先 ssh etech-141-win 看日志" },
      ]) {
        const refused = yield* Effect.flip(
          guardCompanyDataTarget({
            operation: "create_threads",
            target: selection("opencode", "google-ai-plan/gemini-4-neon"),
            context: Effect.succeed(context),
            stateDir,
          }),
        );
        expect(refused.message).toContain("只给 T0–T3");
      }
    }),
  );

  it.effect("keeps an ETECH task with a T4 target off other environments", () =>
    Effect.gen(function* () {
      const { stateDir } = setupTierDir();
      const etech = Effect.succeed({
        workspaceRoot: null,
        worktreePath: null,
        threadTags: ["ETECH"],
      });
      const plain = Effect.succeed({ workspaceRoot: null, worktreePath: null });
      const opencode = { providerInstanceId: ProviderInstanceId.make("opencode") };
      expect(yield* keepsCompanyDataLocal(opencode, etech, stateDir)).toBe(true);
      expect(yield* keepsCompanyDataLocal(opencode, plain, stateDir)).toBe(false);
      expect(yield* keepsCompanyDataLocal(undefined, etech, stateDir)).toBe(false);
      const refused = yield* Effect.flip(
        refuseCompanyDataOnRequestedTarget("delegate_task", opencode, etech, stateDir),
      );
      expect(refused.code).toBe("capability_denied");
    }),
  );

  it.effect("lets non-ETECH work reach T4 and ETECH work reach T3", () =>
    Effect.gen(function* () {
      const { stateDir, universeRoot } = setupTierDir();
      const plain = yield* guardCompanyDataTarget({
        operation: "delegate_task",
        target: selection("opencode", "google-ai-plan/gemini-4-neon"),
        context: Effect.succeed({
          workspaceRoot: universeRoot,
          worktreePath: null,
          cwd: NodePath.join(universeRoot, "host"),
          threadTitle: "1211_universe 文档",
          text: "整理 host/docs",
        }),
        stateDir,
      });
      expect(plain).toBeNull();

      const untagged = yield* Effect.flip(
        guardCompanyDataTarget({
          operation: "delegate_task",
          target: selection("opencode", "google-ai-plan/gemini-4-neon"),
          context: Effect.succeed({
            workspaceRoot: universeRoot,
            worktreePath: null,
            threadTags: ["cn:untag:etech"],
            cwd: NodePath.join(universeRoot, "work", "proj"),
          }),
          stateDir,
        }),
      );
      expect(untagged.message).toContain("只给 T0–T3");

      const t3 = yield* guardCompanyDataTarget({
        operation: "delegate_task",
        target: selection("antigravity", "gemini-4-argon"),
        context: Effect.succeed({ workspaceRoot: null, worktreePath: null, threadTags: ["ETECH"] }),
        stateDir,
      });
      expect(t3).toBeNull();
    }),
  );

  it.effect("treats the hidden cn:company marker as company data", () =>
    Effect.gen(function* () {
      const { stateDir } = setupTierDir();
      const inherited = yield* Effect.flip(
        guardCompanyDataTarget({
          operation: "delegate_task",
          target: selection("opencode", "google-ai-plan/gemini-4-neon"),
          context: Effect.succeed({
            workspaceRoot: null,
            worktreePath: null,
            threadTags: ["cn:company"],
          }),
          stateDir,
        }),
      );
      expect(inherited.message).toContain("只给 T0–T3");
      expect(inherited.message).toContain("cn:company");

      const rerouted = yield* guardCompanyDataTarget({
        operation: "delegate_task",
        target: selection("opencode", "google-ai-plan/gemini-4-neon"),
        context: Effect.succeed({
          workspaceRoot: null,
          worktreePath: null,
          threadTags: ["cn:company"],
        }),
        reroute: { taskText: "slice", providers, nowMs: NOW },
        stateDir,
      });
      expect(rerouted?.target.providerInstanceId).toBe("antigravity");
    }),
  );

  it.effect("keeps blocking company data after the user has hidden ETECH", () =>
    Effect.gen(function* () {
      const { stateDir } = setupTierDir();
      const blocked = yield* Effect.flip(
        guardCompanyDataTarget({
          operation: "delegate_task",
          target: selection("opencode", "google-ai-plan/gemini-4-neon"),
          context: Effect.succeed({
            workspaceRoot: null,
            worktreePath: null,
            threadTags: ["cn:company", "cn:untag:etech"],
          }),
          stateDir,
        }),
      );
      expect(blocked.message).toContain("只给 T0–T3");
    }),
  );
  it.effect("keeps blocking threads that only carry a historic ETECH auto marker", () =>
    Effect.gen(function* () {
      const { stateDir } = setupTierDir();
      for (const tag of ["cn:auto:etech", "cn:auto-visible:etech"]) {
        const blocked = yield* Effect.flip(
          guardCompanyDataTarget({
            operation: "delegate_task",
            target: selection("opencode", "google-ai-plan/gemini-4-neon"),
            context: Effect.succeed({
              workspaceRoot: null,
              worktreePath: null,
              threadTags: [tag],
            }),
            stateDir,
          }),
        );
        expect(blocked.message, tag).toContain("只给 T0–T3");
      }
    }),
  );
});

describe("cross-account failover (usage_limit & turn_boundary)", () => {
  const makeThread = (
    instanceId: string,
    model: string,
    overrides?: Partial<FailoverThread>,
  ): FailoverThread => ({
    modelSelection: {
      instanceId: ProviderInstanceId.make(instanceId),
      model,
    },
    tags: [],
    title: "Normal thread",
    projectId: ProjectId.make("project:failover-test"),
    worktreePath: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: ThreadId.make("thread:failover-root"),
    },
    delegatedFrom: undefined,
    ...overrides,
  });

  const makeFailoverPolicy = () => ({
    schemaVersion: 2,
    tiers: ["T0", "T1", "T2", "T3", "T4"],
    defaultTier: "T4",
    taskToSlot: {
      general: "worker",
      research: "worker",
      review: "lead",
      slice: "worker",
      long: "lead",
    },
    instances: {
      codex: {
        driver: "codex",
        enabled: true,
        modelTiers: { "gpt-6.3-astra": "T1", "gpt-6.2-sol": "T2" },
      },
      claudeAgent: {
        driver: "claudeAgent",
        enabled: true,
        modelTiers: {
          "claude-fable-5-2": "T0",
          "claude-opus-5-5": "T1",
          "claude-sonnet-5-5": "T2",
          "claude-haiku-5-5": "T3",
          "fixture-t4": "T4",
        },
      },
      antigravity: {
        driver: "antigravity",
        enabled: true,
        modelTiers: { "gemini-4-neon": "T1", "gemini-4-hydrogen": "T2" },
      },
      opencode: {
        driver: "opencode",
        enabled: true,
        thirdParty: true,
        modelTiers: { "*": "T4" },
      },
    },
    slots: {
      lead: {
        balanceMode: "quality-first",
        maxTier: "T1",
        candidates: [
          {
            id: "codex-astra-lead",
            instanceId: "codex",
            model: "gpt-6.3-astra",
            effort: "high",
            priority: 1,
          },
          {
            id: "claude-opus-lead",
            instanceId: "claudeAgent",
            model: "claude-opus-5-5",
            effort: "high",
            priority: 1,
          },
          {
            id: "antigravity-neon-lead",
            instanceId: "antigravity",
            model: "gemini-4-neon",
            pool: "gemini",
            effort: "high",
            priority: 1,
          },
        ],
      },
      worker: {
        balanceMode: "pace-first",
        candidates: [
          {
            id: "codex-sol-worker",
            instanceId: "codex",
            model: "gpt-6.2-sol",
            tiers: ["T2", "T3", "T4"],
            effort: "high",
            priority: 1,
          },
          {
            id: "opencode-neon-worker",
            instanceId: "opencode",
            model: "google-ai-plan/gemini-4-neon",
            tiers: ["T4"],
            priority: 1,
          },
        ],
      },
    },
    pacing: { paceMarginPercent: 10, concurrencyPenaltyPercent: 8 },
    scoring: { mode: "demote", minPassRate: 0.85, minSamples: 5 },
  });

  const makeFailoverProviders = (
    codexWeeklyUsedPercent = 100,
    opusWeeklyUsedPercent = 85,
    neonWeeklyUsedPercent = 20,
  ): Array<ServerProvider> => [
    makeProvider("codex", "codex", [
      {
        id: "session",
        label: "Session",
        usedPercent: 20,
        resetsAt: hoursLater(4),
        windowDurationMins: 300,
      },
      {
        id: "weekly",
        label: "Weekly",
        usedPercent: codexWeeklyUsedPercent,
        resetsAt: hoursLater(120),
        windowDurationMins: 10080,
      },
    ]),
    makeProvider("claudeAgent", "claudeAgent", [
      {
        id: "five_hour",
        label: "Session",
        usedPercent: 10,
        resetsAt: hoursLater(4),
        windowDurationMins: 300,
      },
      {
        id: "seven_day",
        label: "Weekly",
        // remaining 15% vs remainingTime ~57.1% => conserve
        usedPercent: opusWeeklyUsedPercent,
        resetsAt: hoursLater(96),
        windowDurationMins: 10080,
      },
    ]),
    makeProvider("antigravity", "antigravity", [
      {
        id: "gemini-5h",
        label: "Gemini 5h",
        usedPercent: 10,
        resetsAt: hoursLater(4.5),
        windowDurationMins: 300,
      },
      {
        id: "gemini-weekly",
        label: "Gemini Weekly",
        usedPercent: neonWeeklyUsedPercent,
        resetsAt: hoursLater(96),
        windowDurationMins: 10080,
      },
    ]),
    makeProvider("opencode", "opencode", []),
  ];

  it.effect(
    "planUsageLimitFailoverCn switches long Codex weekly limit to antigravity/gemini-4-neon skipping conserve Claude",
    () =>
      Effect.gen(function* () {
        const stateDir = setupBridgeDir({ policy: makeFailoverPolicy() });
        const plan = yield* planUsageLimitFailoverCn({
          stateDir,
          nowMs: NOW,
          thread: makeThread("codex", "gpt-6.3-astra"),
          providers: makeFailoverProviders(),
          resetAt: hoursLater(120),
        });
        expect(plan).not.toBeNull();
        expect(plan?.modelSelection).toEqual({
          instanceId: "antigravity",
          model: "gemini-4-neon",
          options: [{ id: "thought_level", value: "high" }],
        });
        expect(plan?.fromSelection.instanceId).toBe("codex");
        expect(plan?.resetWaitMinutes).toBeCloseTo(120 * 60, 1);

        // Short reset (20 minutes) returns null
        const shortReset = yield* planUsageLimitFailoverCn({
          stateDir,
          nowMs: NOW,
          thread: makeThread("codex", "gpt-6.3-astra"),
          providers: makeFailoverProviders(),
          resetAt: hoursLater(20 / 60),
        });
        expect(shortReset).toBeNull();
      }),
  );

  it.effect(
    "planUsageLimitFailoverCn keeps T2 threads, respects pins and bridge enablement, and checks provider models",
    () =>
      Effect.gen(function* () {
        const stateDir = setupBridgeDir({ policy: makeFailoverPolicy() });
        const providers = makeFailoverProviders();

        // 主会话用 T2 时，即使是个人项目也保留原模型。
        const personalProjects = {
          getById: () =>
            Effect.succeedSome({
              id: "project:failover",
              title: "personal-tool",
              workspaceRoot: "/tmp/personal-tool",
            } as never),
        };
        const plainWorker = yield* planUsageLimitFailoverCn({
          stateDir,
          nowMs: NOW,
          thread: makeThread("codex", "gpt-6.2-sol"),
          providers,
          projects: personalProjects,
          resetAt: hoursLater(120),
        });
        expect(plainWorker).toBeNull();

        // Defense-in-depth: missing projects clamps tier to T3 and never routes to T4 opencode
        const unknownProjectWorker = yield* planUsageLimitFailoverCn({
          stateDir,
          nowMs: NOW,
          thread: makeThread("codex", "gpt-6.2-sol"),
          providers,
          resetAt: hoursLater(120),
        });
        expect(unknownProjectWorker).toBeNull();

        // Delegated subagent thread and pinned thread (强制模型：) are never switched on usage_limit
        expect(
          yield* planUsageLimitFailoverCn({
            stateDir,
            nowMs: NOW,
            thread: makeThread("codex", "gpt-6.3-astra", {
              lineage: {
                parentThreadId: ThreadId.make("thread:parent"),
                rootThreadId: ThreadId.make("thread:parent"),
                relationshipToParent: "subagent",
              },
            }),
            providers,
            projects: personalProjects,
            resetAt: hoursLater(120),
          }),
        ).toBeNull();
        expect(
          yield* planUsageLimitFailoverCn({
            stateDir,
            nowMs: NOW,
            thread: makeThread("codex", "gpt-6.3-astra"),
            threadMessageTexts: ["强制模型：codex/gpt-6.3-astra\n继续执行"],
            providers,
            projects: personalProjects,
            resetAt: hoursLater(120),
          }),
        ).toBeNull();

        // Provider in error status is rejected (falls back to next healthy or null)
        const errorProviders = providers.map((provider) =>
          provider.instanceId === "antigravity"
            ? ({ ...provider, status: "error" } as unknown as ServerProvider)
            : provider,
        );
        const errorFallback = yield* planUsageLimitFailoverCn({
          stateDir,
          nowMs: NOW,
          thread: makeThread("codex", "gpt-6.3-astra"),
          providers: errorProviders,
          projects: personalProjects,
          resetAt: hoursLater(120),
        });
        // Antigravity is errored so it falls back to conserve Claude rather than picking errored Antigravity
        expect(errorFallback?.modelSelection.instanceId).toBe("claudeAgent");

        // ETECH-tagged thread never routes to T4 opencode
        const etechWorker = yield* planUsageLimitFailoverCn({
          stateDir,
          nowMs: NOW,
          thread: makeThread("codex", "gpt-6.2-sol", { tags: ["ETECH"] }),
          providers,
          projects: personalProjects,
          resetAt: hoursLater(120),
        });
        expect(etechWorker).toBeNull();

        // Disabled bridge or missing bridge returns null
        const disabledDir = setupBridgeDir({ enabled: false, policy: makeFailoverPolicy() });
        expect(
          yield* planUsageLimitFailoverCn({
            stateDir: disabledDir,
            nowMs: NOW,
            thread: makeThread("codex", "gpt-6.3-astra"),
            providers,
            resetAt: hoursLater(120),
          }),
        ).toBeNull();

        const emptyDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-no-bridge-"));
        tempDirs.push(emptyDir);
        expect(
          yield* planUsageLimitFailoverCn({
            stateDir: emptyDir,
            nowMs: NOW,
            thread: makeThread("codex", "gpt-6.3-astra"),
            providers,
            resetAt: hoursLater(120),
          }),
        ).toBeNull();

        // Target model absent from provider's advertised models => fail-open null
        const providersWithoutTargetModel = providers.map((provider) =>
          provider.instanceId === "antigravity"
            ? ({
                ...provider,
                models: [
                  {
                    slug: "gemini-4-hydrogen",
                    name: "Hydrogen",
                    isCustom: false,
                    capabilities: null,
                  },
                ],
              } as unknown as ServerProvider)
            : provider,
        );
        expect(
          yield* planUsageLimitFailoverCn({
            stateDir,
            nowMs: NOW,
            thread: makeThread("codex", "gpt-6.3-astra"),
            providers: providersWithoutTargetModel,
            resetAt: hoursLater(120),
          }),
        ).toBeNull();
      }),
  );

  it.effect(
    "planTurnBoundaryFailoverCn keeps low quota and switches exhausted Opus, respecting pins and subagents",
    () =>
      Effect.gen(function* () {
        const stateDir = setupBridgeDir({ policy: makeFailoverPolicy() });

        const opusInput = {
          stateDir,
          nowMs: NOW,
          thread: makeThread("claudeAgent", "claude-opus-5-5"),
          messageText: "继续下一步",
        };
        expect(
          yield* planTurnBoundaryFailoverCn({
            ...opusInput,
            providers: makeFailoverProviders(100, 99),
          }),
        ).toBeNull();

        for (const resetAt of [hoursLater(-1), hoursLater(0.5)]) {
          expect(
            yield* planTurnBoundaryFailoverCn({
              ...opusInput,
              resetAt,
              providers: makeFailoverProviders(100, 99),
            }),
          ).toBeNull();
        }

        const blocked = yield* planTurnBoundaryFailoverCn({
          ...opusInput,
          providers: makeFailoverProviders(100, 100),
        });
        expect(blocked?.modelSelection).toEqual({
          instanceId: "antigravity",
          model: "gemini-4-neon",
          options: [{ id: "thought_level", value: "high" }],
        });

        const providersWithoutNeonQuota = [
          ...makeFailoverProviders(100, 100).filter(
            ({ instanceId }) => instanceId !== "antigravity",
          ),
          makeProvider("antigravity", "antigravity", []),
        ];
        expect(
          yield* planTurnBoundaryFailoverCn({ ...opusInput, providers: providersWithoutNeonQuota }),
        ).toBeNull();

        // Only conserve (usedPercent: 50 vs remainingTime 120/168=71.4%) => null
        expect(
          yield* planTurnBoundaryFailoverCn({
            stateDir,
            nowMs: NOW,
            thread: makeThread("codex", "gpt-6.3-astra"),
            messageText: "继续下一步",
            providers: makeFailoverProviders(50),
          }),
        ).toBeNull();

        // Pin directive => null
        expect(
          yield* planTurnBoundaryFailoverCn({
            stateDir,
            nowMs: NOW,
            thread: makeThread("codex", "gpt-6.3-astra"),
            messageText: "强制模型：codex/gpt-6.3-astra\n继续",
            providers: makeFailoverProviders(100),
          }),
        ).toBeNull();

        // Delegated subagent thread => null
        expect(
          yield* planTurnBoundaryFailoverCn({
            stateDir,
            nowMs: NOW,
            thread: makeThread("codex", "gpt-6.3-astra", {
              lineage: {
                parentThreadId: ThreadId.make("thread:failover-root"),
                relationshipToParent: "subagent",
                rootThreadId: ThreadId.make("thread:failover-root"),
              },
            }),
            messageText: "继续",
            providers: makeFailoverProviders(100),
          }),
        ).toBeNull();
      }),
  );

  const personalProjects = {
    getById: () =>
      Effect.succeedSome({
        id: "project:failover-test",
        title: "personal-tool",
        workspaceRoot: "/tmp/personal-tool",
      } as never),
  };

  const planners = [
    planTurnBoundaryFailoverCn,
    (input: Parameters<typeof planTurnBoundaryFailoverCn>[0]) =>
      planUsageLimitFailoverCn({ ...input, resetAt: hoursLater(120) }),
  ];

  const makeAllT1FailoverPolicy = () => {
    const policy = makeFailoverPolicy();
    const { lead } = policy.slots;
    const [astra, opus, neon] = lead.candidates;
    const review = {
      balanceMode: "pace-first",
      candidates: [
        { ...astra!, id: "astra-review", priority: 2 },
        { ...neon!, id: "neon-review", priority: 2 },
        { ...opus!, id: "opus-review", priority: 2 },
        { ...opus!, id: "sonnet-review", model: "claude-sonnet-5-5" },
        { ...opus!, id: "haiku-review", model: "claude-haiku-5-5" },
        { ...neon!, id: "hydrogen-review", model: "gemini-4-hydrogen" },
      ],
    };
    return {
      ...policy,
      taskToSlot: { ...policy.taskToSlot, slice: "review" },
      slots: {
        ...policy.slots,
        lead: { ...lead, candidates: [opus!, { ...neon!, priority: 3 }] },
        review,
      },
    };
  };

  it.effect("main failover uses Astra when Neon is low and gives healthy Neon precedence", () =>
    Effect.gen(function* () {
      const stateDir = setupBridgeDir({ policy: makeAllT1FailoverPolicy() });
      const input = {
        stateDir,
        nowMs: NOW,
        thread: makeThread("claudeAgent", "claude-opus-5-5"),
        messageText: "继续",
        projects: personalProjects,
      };
      for (const plan of planners) {
        const neonLow = yield* plan({ ...input, providers: makeFailoverProviders(10, 100, 99) });
        expect(neonLow?.modelSelection.model).toBe("gpt-6.3-astra");

        const neonHealthy = yield* plan({ ...input, providers: makeFailoverProviders(10, 100) });
        expect(neonHealthy?.modelSelection.model).toBe("gemini-4-neon");

        const allExhausted = yield* plan({
          ...input,
          providers: makeFailoverProviders(100, 100, 100),
        });
        expect(allExhausted).toBeNull();

        const providersWithoutKnownQuota = makeFailoverProviders(10, 100, 99).map((provider) =>
          provider.instanceId === "codex" ? makeProvider("codex", "codex", []) : provider,
        );
        expect(yield* plan({ ...input, providers: providersWithoutKnownQuota })).toBeNull();
      }

      const policy = makeAllT1FailoverPolicy();
      for (const disable of ["instance", "candidate"] as const) {
        const disabledDir = setupBridgeDir({
          policy:
            disable === "instance"
              ? {
                  ...policy,
                  instances: {
                    ...policy.instances,
                    codex: { ...policy.instances.codex, enabled: false },
                  },
                }
              : {
                  ...policy,
                  slots: {
                    ...policy.slots,
                    review: {
                      ...policy.slots.review,
                      candidates: policy.slots.review.candidates.map((candidate) =>
                        candidate.instanceId === "codex"
                          ? { ...candidate, enabled: false }
                          : candidate,
                      ),
                    },
                  },
                },
        });
        expect(
          yield* planTurnBoundaryFailoverCn({
            ...input,
            stateDir: disabledDir,
            providers: makeFailoverProviders(10, 100, 99),
          }),
        ).toBeNull();
      }
    }),
  );

  it.effect(
    "Astra exhaustion stays in T1 and the cached policy still balances Astra delegation",
    () =>
      Effect.gen(function* () {
        const stateDir = setupBridgeDir({ policy: makeAllT1FailoverPolicy() });
        const providers = makeFailoverProviders(100, 100);
        const thread = makeThread("codex", "gpt-6.3-astra");
        const delegated = {
          stateDir,
          nowMs: NOW,
          target: {
            providerInstanceId: thread.modelSelection.instanceId,
            model: thread.modelSelection.model,
          },
          taskText: "继续",
          tier: "T1",
          providers,
        };
        const before = yield* balanceDelegatedTarget(delegated);
        expect(before?.model).toBe("gemini-4-neon");

        for (const plan of planners) {
          const result = yield* plan({
            ...delegated,
            thread,
            messageText: "继续",
            projects: personalProjects,
          });
          expect(result?.modelSelection.model).toBe("gemini-4-neon");
          expect(
            yield* plan({
              ...delegated,
              thread,
              messageText: "继续",
              projects: personalProjects,
              providers: makeFailoverProviders(100, 100, 99),
            }),
          ).toBeNull();
        }
        expect(yield* balanceDelegatedTarget(delegated)).toEqual(before);
      }),
  );

  it.effect("main thread failover requires the exact lead model tier on both sides", () =>
    Effect.gen(function* () {
      const policy = makeFailoverPolicy();
      const { lead } = policy.slots;
      const stateDir = setupBridgeDir({ policy });
      const providers = makeFailoverProviders();
      const input = {
        stateDir,
        nowMs: NOW,
        messageText: "继续",
        providers,
        projects: personalProjects,
      };
      for (const plan of planners) {
        for (const model of [
          "claude-fable-5-2",
          "claude-sonnet-5-5",
          "claude-haiku-5-5",
          "fixture-t4",
          "unknown",
        ]) {
          const planForModel = yield* plan({
            ...input,
            thread: makeThread("claudeAgent", model),
            providers: makeFailoverProviders(10, 100),
          });
          expect(planForModel, model).toBeNull();
        }
        for (const model of [
          "claude-fable-5-2",
          "claude-sonnet-5-5",
          "claude-haiku-5-5",
          "fixture-t4",
          "unknown",
        ]) {
          const onlyNonLeadTier = setupBridgeDir({
            policy: {
              ...policy,
              slots: {
                ...policy.slots,
                lead: {
                  ...lead,
                  candidates: lead.candidates
                    .filter(({ instanceId }) => instanceId === "claudeAgent")
                    .map((candidate) => ({ ...candidate, model })),
                },
              },
            },
          });
          expect(
            yield* plan({
              ...input,
              stateDir: onlyNonLeadTier,
              thread: makeThread("codex", "gpt-6.3-astra"),
            }),
            model,
          ).toBeNull();
        }
      }
    }),
  );

  const withModels = (
    providers: ReadonlyArray<ServerProvider>,
    overrides: Readonly<Record<string, ReadonlyArray<string>>>,
  ): Array<ServerProvider> =>
    providers.map((provider) => {
      const slugs = overrides[provider.instanceId];
      return slugs
        ? ({
            ...provider,
            models: slugs.map((slug) => ({
              slug,
              name: slug,
              isCustom: false,
              capabilities: null,
            })),
          } as unknown as ServerProvider)
        : provider;
    });

  it.effect("keeps a bound task's T2 on send and still permits scheduled T2 recovery", () =>
    Effect.gen(function* () {
      const policy = makeFailoverPolicy();
      const { worker } = policy.slots;
      const stateDir = setupBridgeDir({
        policy: {
          ...policy,
          slots: {
            ...policy.slots,
            worker: {
              ...worker,
              candidates: [
                ...worker.candidates,
                {
                  id: "sonnet-worker",
                  instanceId: "claudeAgent",
                  model: "claude-sonnet-5-5",
                  priority: 1,
                },
              ],
            },
          },
        },
      });
      const input = {
        stateDir,
        nowMs: NOW,
        thread: makeThread("codex", "gpt-6.2-sol"),
        messageText: "定时任务",
        providers: makeFailoverProviders(),
        projects: personalProjects,
      };
      expect(yield* planTurnBoundaryFailoverCn(input)).toBeNull();
      const recovered = yield* planScheduledFailoverCn({
        ...input,
        excludedInstanceIds: ["codex"],
      });
      expect(recovered?.modelSelection.model).toBe("claude-sonnet-5-5");
    }),
  );

  const makeScheduledPlanner = (
    stateDir: string,
    baseProviders: ReadonlyArray<ServerProvider> = withModels(makeFailoverProviders(10), {
      antigravity: ["gemini-4-neon"],
    }),
  ) => {
    const base = {
      stateDir,
      nowMs: NOW,
      thread: makeThread("codex", "gpt-6.3-astra"),
      providers: baseProviders,
      projects: personalProjects,
      excludedInstanceIds: ["codex"] as ReadonlyArray<string>,
    };
    return (overrides?: Partial<Parameters<typeof planScheduledFailoverCn>[0]>) =>
      planScheduledFailoverCn({ ...base, ...overrides });
  };

  it.effect("planScheduledFailoverCn 连续换号不回跳，且全部排除后返回 null", () =>
    Effect.gen(function* () {
      const plan = makeScheduledPlanner(setupBridgeDir({ policy: makeFailoverPolicy() }));

      const first = yield* plan();
      expect(first).toMatchObject({
        fromSelection: { instanceId: "codex" },
        modelSelection: {
          instanceId: "antigravity",
          model: "gemini-4-neon",
          options: [{ id: "thought_level", value: "high" }],
        },
        resetWaitMinutes: null,
      });

      const second = yield* plan({
        thread: makeThread("antigravity", "gemini-4-neon"),
        excludedInstanceIds: ["codex", "antigravity"],
      });
      expect(second).toMatchObject({
        modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
        resetWaitMinutes: null,
      });

      expect(
        yield* plan({
          thread: makeThread("claudeAgent", "claude-opus-5-5"),
          excludedInstanceIds: ["codex", "antigravity", "claudeAgent"],
        }),
      ).toBeNull();
    }),
  );

  it.effect("planScheduledFailoverCn 封顶 T3 且不放宽更严默认档位，保留锁模型与关闭均衡限制", () =>
    Effect.gen(function* () {
      const stateDir = setupBridgeDir({ policy: makeFailoverPolicy() });
      const plan = makeScheduledPlanner(stateDir);
      const blockedCases: ReadonlyArray<Partial<Parameters<typeof planScheduledFailoverCn>[0]>> = [
        { messageText: "强制模型：codex/gpt-6.3-astra\n继续执行" },
        { threadMessageTexts: ["强制模型：codex/gpt-6.3-astra\n继续执行"] },
        {
          thread: makeThread("codex", "gpt-6.3-astra", {
            lineage: {
              parentThreadId: ThreadId.make("thread:parent"),
              rootThreadId: ThreadId.make("thread:parent"),
              relationshipToParent: "subagent",
            },
          }),
        },
        // 即使项目元数据非公司且策略默认 T4，定时接管也封顶 T3，不得切入 T4 opencode。
        { thread: makeThread("codex", "gpt-6.2-sol") },
        { thread: makeThread("codex", "gpt-6.2-sol"), projects: undefined },
        { stateDir: setupBridgeDir({ enabled: false, policy: makeFailoverPolicy() }) },
      ];
      for (const overrides of blockedCases) {
        expect(yield* plan(overrides)).toBeNull();
      }

      // 策略默认档位严于 T3（T0）时，不得放宽至 T1 候选。
      const strictPolicy = { ...makeFailoverPolicy(), defaultTier: "T0" };
      const strictPlan = makeScheduledPlanner(setupBridgeDir({ policy: strictPolicy }));
      expect(yield* strictPlan()).toBeNull();
    }),
  );

  it.effect("planScheduledFailoverCn 按型号过滤候选，跳过不可用/退役与空目录 Antigravity", () =>
    Effect.gen(function* () {
      const providers = withModels(makeFailoverProviders(10), {
        antigravity: ["gemini-4-neon"],
      });
      // 同一实例缺失 carbon 但提供 neon 时，只排除 carbon 并选中同实例的 neon。
      const sameInstPolicy = makeFailoverPolicy();
      sameInstPolicy.slots.lead.candidates.unshift({
        id: "antigravity-carbon-lead",
        instanceId: "antigravity",
        model: "gemini-4-carbon",
        pool: "gemini",
        effort: "high",
        priority: 1,
      });
      (sameInstPolicy.instances.antigravity.modelTiers as Record<string, string>)[
        "gemini-4-carbon"
      ] = "T0";
      const sameInstPlan = makeScheduledPlanner(
        setupBridgeDir({ policy: sameInstPolicy }),
        providers,
      );
      expect((yield* sameInstPlan())?.modelSelection).toMatchObject({
        instanceId: "antigravity",
        model: "gemini-4-neon",
      });

      const plan = makeScheduledPlanner(
        setupBridgeDir({ policy: makeFailoverPolicy() }),
        providers,
      );
      const unavailableCases: ReadonlyArray<ReadonlyArray<ServerProvider>> = [
        withModels(providers, { antigravity: [] }),
        providers.map((p) =>
          p.instanceId === "antigravity"
            ? ({ ...p, availability: "unavailable" } as unknown as ServerProvider)
            : p,
        ),
        providers.map((p) =>
          p.instanceId === "antigravity"
            ? ({
                ...p,
                models: [
                  {
                    slug: "gemini-4-neon",
                    name: "Neon",
                    isCustom: false,
                    isLegacy: true,
                    capabilities: null,
                  },
                ],
              } as unknown as ServerProvider)
            : p,
        ),
      ];
      for (const nextProviders of unavailableCases) {
        expect((yield* plan({ providers: nextProviders }))?.modelSelection).toMatchObject({
          instanceId: "claudeAgent",
          model: "claude-opus-5-5",
        });
      }

      expect(
        yield* plan({
          providers: withModels(providers, {
            antigravity: ["gemini-4-hydrogen"],
            claudeAgent: ["claude-sonnet-5-5"],
          }),
        }),
      ).toBeNull();
    }),
  );

  it.effect("planScheduledFailoverCn 防御性拒绝 modelpace 违规返回的已排除实例", () =>
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-scheduled-guard-"));
      tempDirs.push(dir);
      const stubEntry = NodePath.join(dir, "stub-modelpace.mjs");
      const policyPath = NodePath.join(dir, "dispatch.json");
      NodeFS.writeFileSync(
        stubEntry,
        [
          "export const normalizeT3ConfigToSnapshot = (c) => c;",
          "export const readDispatchRecords = () => [];",
          "export const summarizeDispatchScores = () => null;",
          'export const failoverTarget = () => ({ changed: true, target: { providerInstanceId: "claudeAgent", model: "claude-opus-5-5" }, reason: "stub", resetWaitMinutes: null });',
        ].join("\n"),
        "utf8",
      );
      NodeFS.writeFileSync(policyPath, JSON.stringify(makeFailoverPolicy()), "utf8");
      NodeFS.writeFileSync(
        NodePath.join(dir, CN_DISPATCH_BALANCER_FILE),
        JSON.stringify({
          version: 1,
          enabled: true,
          modelpaceEntry: stubEntry,
          configPath: policyPath,
        }),
        "utf8",
      );
      expect(
        yield* makeScheduledPlanner(dir)({ excludedInstanceIds: ["codex", "claudeAgent"] }),
      ).toBeNull();
    }),
  );
});
