// @effect-diagnostics nodeBuiltinImport:off globalDate:off - test fixture setup uses sync fs/path and deterministic timestamps.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelSelection,
  type ServerProvider,
} from "@t3tools/contracts";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  CN_DISPATCH_BALANCER_FILE,
  balanceDelegatedTarget,
  balanceScheduledModelSelection,
  resetDispatchBalancerStateForTests,
} from "./dispatchBalancer.cn.ts";

const NOW = Date.parse("2026-12-09T02:00:00.000Z");
const hoursLater = (h: number) => new Date(NOW + h * 3600_000).toISOString();
const freshAt = new Date(NOW - 60_000).toISOString();

const MODELPACE_ENTRY = NodePath.resolve(
  process.cwd(),
  "..",
  "..",
  "..",
  "..",
  "..",
  "code",
  "modelpace",
  "src",
  "index.mjs",
);

function resolveModelpaceEntry(): string {
  const candidates = [
    MODELPACE_ENTRY,
    "/Users/jieyuexing/jieyuexing-universe/code/modelpace/src/index.mjs",
  ];
  for (const candidate of candidates) {
    if (NodeFS.existsSync(candidate)) return candidate;
  }
  throw new Error("modelpace entry not found for dispatchBalancer.cn.test.ts");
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

function setupBridgeDir(overrides?: Partial<{ enabled: boolean }>): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-dispatch-balancer-"));
  tempDirs.push(dir);
  const policyPath = NodePath.join(dir, "dispatch.json");
  NodeFS.writeFileSync(policyPath, JSON.stringify(makeTestPolicy()), "utf8");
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
