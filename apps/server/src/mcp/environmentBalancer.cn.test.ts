// oxlint-disable effecttsgo/node-builtin-import -- test fixture setup uses sync fs/path.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import { CN_DISPATCH_BALANCER_FILE } from "./dispatchBalancer.cn.ts";
import {
  chooseBalancedEnvironmentCandidate,
  recordEnvironmentDelegationFailure,
  resetEnvironmentBalancerStateForTests,
  scoreEnvironmentCandidate,
  selectBalancedEnvironment,
} from "./environmentBalancer.cn.ts";

const LOCAL_ENV = EnvironmentId.make("env-m3max");
const MBP_ENV = EnvironmentId.make("env-mbp2015");
const DESKTOP_ENV = EnvironmentId.make("env-etec2037");
const PROJECT_ID = ProjectId.make("proj-1");
const NOW = 1_796_800_000_000;

const MOCK_SCOPE = {
  environmentId: LOCAL_ENV,
  thread: {
    threadId: ThreadId.make("thread-1"),
    providerInstanceId: "claudeAgent",
  },
} as unknown as McpInvocationContext.McpInvocationScope;

const tempDirs: Array<string> = [];

function setupStateDir(opts?: {
  readonly loadBalancingEnabled?: boolean;
  readonly loadBalancingWeights?: Record<string, number>;
  readonly multiDeviceEnabled?: boolean;
}) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-env-balancer-"));
  tempDirs.push(dir);
  NodeFS.writeFileSync(
    NodePath.join(dir, "client-settings.json"),
    JSON.stringify({
      loadBalancingEnabled: opts?.loadBalancingEnabled ?? true,
      loadBalancingWeights: opts?.loadBalancingWeights ?? {
        [LOCAL_ENV]: 50,
        [MBP_ENV]: 50,
        [DESKTOP_ENV]: 50,
      },
    }),
    "utf8",
  );
  NodeFS.writeFileSync(
    NodePath.join(dir, CN_DISPATCH_BALANCER_FILE),
    JSON.stringify({
      version: 1,
      enabled: true,
      modelpaceEntry: "/tmp/unused.mjs",
      configPath: "/tmp/unused.json",
      multiDevice: {
        enabled: opts?.multiDeviceEnabled ?? true,
        respectClientSettings: true,
        allowedRoles: ["research", "review", "design"],
        etechPatterns: ["\\b(?:osn|gwh|etech|jira)\\b", "work/"],
        byLabel: {
          m3max: { allowEtech: true, allowWrite: true },
          mbp2015: { allowEtech: false, allowWrite: false },
          etec2037: { allowEtech: true, allowWrite: false },
        },
      },
    }),
    "utf8",
  );
  return dir;
}

function makeMockLayers(input: {
  readonly localCpuUsed: number;
  readonly localMemAvailRatio?: number;
  readonly localPressure?: "none" | "elevated" | "severe";
  readonly remoteMachines: Readonly<
    Record<
      string,
      {
        readonly label: string;
        readonly cpuCount: number;
        readonly cpuUsedPercent: number;
        readonly memoryAvailableGb: number;
        readonly memoryTotalGb: number;
        readonly pressure?: "none" | "elevated" | "severe";
      }
    >
  >;
}) {
  const localMemRatio = input.localMemAvailRatio ?? 0.5;
  const localPressure = input.localPressure ?? "none";
  const hostLayer = Layer.succeed(HostResources.HostResources, {
    read: Effect.succeed({
      cpuCount: 16,
      cpuUtilization: input.localCpuUsed / 100,
      availableMemoryBytes: Math.round(64e9 * localMemRatio),
      totalMemoryBytes: 64e9,
      sampledAt: NOW,
    }),
    readPressure: Effect.succeed({
      memory: localPressure,
      cpu: localPressure,
      io: "none",
      disk: "none",
    }),
  } as unknown as HostResources.HostResources["Service"]);

  const peerLayer = Layer.succeed(PeerForwarding.PeerForwarding, {
    links: () =>
      Effect.succeed({
        environmentId: LOCAL_ENV,
        links: Object.entries(input.remoteMachines).map(([envId, m]) => ({
          environmentId: EnvironmentId.make(envId),
          label: m.label,
          status: "reachable",
          access: "full-access",
          expiresAt: "2027-01-01T00:00:00.000Z",
          lastError: null,
        })),
      }),
    call: (_scope: unknown, _tool: unknown, envId: EnvironmentId) => {
      const m = input.remoteMachines[envId];
      if (!m) return Effect.fail({ code: "orchestration_error", message: "missing" });
      const p = m.pressure ?? "none";
      return Effect.succeed({
        environmentId: envId,
        label: m.label,
        serverVersion: "0.1.16",
        machine: {
          pressure: { memory: p, cpu: p, io: "none", disk: "none" },
          cpuCount: m.cpuCount,
          cpuUsedPercent: m.cpuUsedPercent,
          memoryAvailableGb: m.memoryAvailableGb,
          memoryTotalGb: m.memoryTotalGb,
          diskFreeGb: 500,
        },
      });
    },
  } as unknown as PeerForwarding.PeerForwarding["Service"]);

  return Layer.mergeAll(hostLayer, peerLayer);
}

afterEach(() => {
  resetEnvironmentBalancerStateForTests();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("environmentBalancer.cn", () => {
  it("scores machines consistently with T3 load balancing formula, pressure, and concurrency", () => {
    const idleScore = scoreEnvironmentCandidate({
      machine: {
        pressure: { memory: "none", cpu: "none", io: "none", disk: "none" },
        cpuCount: 8,
        cpuUsedPercent: 10,
        memoryAvailableGb: 12,
        memoryTotalGb: 16,
      },
      weight: 50,
      activeCount: 0,
    });
    const busyScore = scoreEnvironmentCandidate({
      machine: {
        pressure: { memory: "elevated", cpu: "none", io: "none", disk: "none" },
        cpuCount: 8,
        cpuUsedPercent: 10,
        memoryAvailableGb: 12,
        memoryTotalGb: 16,
      },
      weight: 50,
      activeCount: 0,
    });
    const severeScore = scoreEnvironmentCandidate({
      machine: {
        pressure: { memory: "severe", cpu: "none", io: "none", disk: "none" },
        cpuCount: 8,
        cpuUsedPercent: 10,
        memoryAvailableGb: 12,
        memoryTotalGb: 16,
      },
      weight: 50,
      activeCount: 0,
    });
    const manualOnlyScore = scoreEnvironmentCandidate({
      machine: {
        pressure: { memory: "none", cpu: "none", io: "none", disk: "none" },
        cpuCount: 8,
        cpuUsedPercent: 10,
        memoryAvailableGb: 12,
        memoryTotalGb: 16,
      },
      weight: 0,
      activeCount: 0,
    });

    expect(idleScore).not.toBeNull();
    expect(busyScore).not.toBeNull();
    expect(idleScore!).toBeGreaterThan(busyScore!);
    expect(severeScore).toBeNull();
    expect(manualOnlyScore).toBeNull();

    const picked = chooseBalancedEnvironmentCandidate([
      {
        environmentId: LOCAL_ENV,
        label: "local",
        isLocal: true,
        machine: {
          pressure: { memory: "elevated", cpu: "none", io: "none", disk: "none" },
          cpuCount: 16,
          cpuUsedPercent: 75,
          memoryAvailableGb: 10,
          memoryTotalGb: 64,
        },
        weight: 50,
        activeCount: 1,
      },
      {
        environmentId: MBP_ENV,
        label: "mbp2015",
        isLocal: false,
        machine: {
          pressure: { memory: "none", cpu: "none", io: "none", disk: "none" },
          cpuCount: 8,
          cpuUsedPercent: 5,
          memoryAvailableGb: 13,
          memoryTotalGb: 16,
        },
        weight: 50,
        activeCount: 0,
      },
    ]);
    expect(picked?.environmentId).toBe(MBP_ENV);
  });

  it.effect(
    "respects client loadBalancingEnabled, spills busy local research to idle peer, and blocks ETECH on mbp2015",
    () =>
      Effect.gen(function* () {
        const layers = makeMockLayers({
          localCpuUsed: 80,
          localMemAvailRatio: 0.2,
          localPressure: "elevated",
          remoteMachines: {
            [MBP_ENV]: {
              label: "mbp2015",
              cpuCount: 8,
              cpuUsedPercent: 5,
              memoryAvailableGb: 13,
              memoryTotalGb: 16,
            },
          },
        });

        // 1. Disabled in T3 client-settings -> stays local
        const offDir = setupStateDir({ loadBalancingEnabled: false });
        const offRes = yield* selectBalancedEnvironment({
          scope: MOCK_SCOPE,
          projectId: PROJECT_ID,
          taskText: "Read docs and summarize",
          role: "research",
          stateDir: offDir,
          nowMs: NOW,
        }).pipe(Effect.provide(layers));
        expect(offRes).toBeNull();

        // 2. Enabled + personal research + busy local -> picks mbp2015
        const onDir = setupStateDir({ loadBalancingEnabled: true });
        const onRes = yield* selectBalancedEnvironment({
          scope: MOCK_SCOPE,
          projectId: PROJECT_ID,
          taskText: "Read personal repo docs and summarize",
          role: "research",
          stateDir: onDir,
          nowMs: NOW,
        }).pipe(Effect.provide(layers));
        expect(onRes).toBe(MBP_ENV);

        // 3. ETECH tagged parent or keyword -> NEVER spills to mbp2015 (allowEtech: false)
        const etechTagRes = yield* selectBalancedEnvironment({
          scope: MOCK_SCOPE,
          projectId: PROJECT_ID,
          parentTags: ["ETECH"],
          taskText: "Check logs",
          role: "research",
          stateDir: onDir,
          nowMs: NOW,
        }).pipe(Effect.provide(layers));
        expect(etechTagRes).toBeNull();

        const inheritedCompanyRes = yield* selectBalancedEnvironment({
          scope: MOCK_SCOPE,
          projectId: PROJECT_ID,
          parentTags: ["cn:company"],
          taskText: "Check logs",
          role: "research",
          stateDir: onDir,
          nowMs: NOW,
        }).pipe(Effect.provide(layers));
        expect(inheritedCompanyRes).toBeNull();

        // 只剩历史自动标记的会话同样算公司资料。
        const legacyMarkerRes = yield* selectBalancedEnvironment({
          scope: MOCK_SCOPE,
          projectId: PROJECT_ID,
          parentTags: ["cn:auto-visible:etech"],
          taskText: "Check logs",
          role: "research",
          stateDir: onDir,
          nowMs: NOW,
        }).pipe(Effect.provide(layers));
        expect(legacyMarkerRes).toBeNull();

        const etechTextRes = yield* selectBalancedEnvironment({
          scope: MOCK_SCOPE,
          projectId: PROJECT_ID,
          taskText: "Inspect work/ OSN-504 bug",
          role: "research",
          stateDir: onDir,
          nowMs: NOW,
        }).pipe(Effect.provide(layers));
        expect(etechTextRes).toBeNull();
      }),
  );

  it.effect(
    "keeps worktree, non-allowed write roles, pinned local tasks, and cooling-down peers on local",
    () =>
      Effect.gen(function* () {
        const stateDir = setupStateDir({ loadBalancingEnabled: true });
        const layers = makeMockLayers({
          localCpuUsed: 80,
          localMemAvailRatio: 0.2,
          localPressure: "elevated",
          remoteMachines: {
            [MBP_ENV]: {
              label: "mbp2015",
              cpuCount: 8,
              cpuUsedPercent: 5,
              memoryAvailableGb: 13,
              memoryTotalGb: 16,
            },
          },
        });

        // worktree stays local
        const wtRes = yield* selectBalancedEnvironment({
          scope: MOCK_SCOPE,
          projectId: PROJECT_ID,
          taskText: "Research in worktree",
          role: "research",
          isolation: "worktree",
          stateDir,
          nowMs: NOW,
        }).pipe(Effect.provide(layers));
        expect(wtRes).toBeNull();

        // implementation stays local when remote allowWrite=false
        const implRes = yield* selectBalancedEnvironment({
          scope: MOCK_SCOPE,
          projectId: PROJECT_ID,
          taskText: "Edit source code",
          role: "implementation",
          stateDir,
          nowMs: NOW,
        }).pipe(Effect.provide(layers));
        expect(implRes).toBeNull();

        // pin directive stays local
        const pinRes = yield* selectBalancedEnvironment({
          scope: MOCK_SCOPE,
          projectId: PROJECT_ID,
          taskText: "强制本机\n做一次只读调研",
          role: "research",
          stateDir,
          nowMs: NOW,
        }).pipe(Effect.provide(layers));
        expect(pinRes).toBeNull();

        // cooling-down remote peer is skipped
        recordEnvironmentDelegationFailure(MBP_ENV, PROJECT_ID, NOW);
        const cooldownRes = yield* selectBalancedEnvironment({
          scope: MOCK_SCOPE,
          projectId: PROJECT_ID,
          taskText: "Read personal repo docs",
          role: "research",
          stateDir,
          nowMs: NOW + 5_000,
        }).pipe(Effect.provide(layers));
        expect(cooldownRes).toBeNull();
      }),
  );
});
