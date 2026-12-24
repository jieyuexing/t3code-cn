import { shownHostPressureKinds } from "@t3tools/client-runtime/host-pressure-dismissals";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  CALM_HOST_PRESSURE,
  type HostResourcesSnapshot,
} from "@t3tools/contracts/resourceTelemetry";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import {
  hostPressureSuggestionSource,
  hostPressureTargetHeadroom,
  hostTaskSuggestions,
} from "./hostPressureSuggestions.cn";

const now = "2026-12-12T12:00:00Z";
const nowMs = Date.parse(now);
const environmentId = EnvironmentId.make("m3max");
const pressure = { ...CALM_HOST_PRESSURE, cpu: "severe" } as const;
const source = { environmentId, label: "m3max", pressure };
const targets = { etec2037: true, mbp2015: true };
const buildTitle = "1212_game-planet JY2 改为按需加载并构建";
const browserTitle = "1212_game-planet 鹈鹕海岸浏览器走查";
const renderTitle = "1212_bianliang 角色批量渲染";

function shell(title: string, changes: Partial<EnvironmentThreadShell> = {}) {
  return makeThreadFixture({
    title,
    id: ThreadId.make(title),
    environmentId,
    runtime: {
      status: "running",
      activeRunId: RunId.make(`run-${title}`),
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "codex",
      lastError: null,
      updatedAt: now,
    },
    ...changes,
  });
}

describe("host pressure task suggestions", () => {
  it("suggests only a local M3 with a visible severe CPU notice", () => {
    const shown = (dismissed: boolean) => ({
      ...source,
      kinds: shownHostPressureKinds(
        dismissed ? [{ environmentId, kind: "cpu", since: null, until: nowMs + 1_000 }] : [],
        { ...source, pressure: { ...pressure, memory: "severe" } },
        nowMs,
      ),
    });
    expect(hostPressureSuggestionSource([shown(false)], environmentId)).toEqual(shown(false));
    expect(hostPressureSuggestionSource([shown(true)], environmentId)).toBeUndefined();
    expect(hostPressureSuggestionSource([shown(false)], null)).toBeUndefined();
    expect(
      hostPressureSuggestionSource([{ ...shown(false), label: "other" }], environmentId),
    ).toBeUndefined();
  });

  it("maps the three real titles without requiring CPU attribution", () => {
    const suggestions = hostTaskSuggestions(
      [shell(buildTitle), shell(browserTitle), shell(renderTitle)],
      source,
      targets,
      now,
    );
    expect(
      suggestions.map(({ title, machine, kind, evidence }) => [title, machine, kind, evidence]),
    ).toEqual([
      [buildTitle, "etec2037", "build", "title"],
      [browserTitle, "mbp2015", "browser", "title"],
      [renderTitle, "etec2037", "render", "title"],
    ]);
  });

  it("reads the project from undated titles and skips titles without a project", () => {
    const titles = [
      "game-planet｜JY2 改为按需加载并构建",
      "game-planet｜鹈鹕海岸浏览器走查",
      "bianliang｜角色批量渲染",
      "game-planet｜iOS 构建",
      "t3code-cn｜浏览器走查",
      "游戏浏览器走查",
    ];
    expect(
      hostTaskSuggestions(
        titles.map((title) => shell(title)),
        source,
        targets,
        now,
      ).map(({ title, machine }) => [title, machine]),
    ).toEqual([
      [titles[0], "etec2037"],
      [titles[1], "mbp2015"],
      [titles[2], "etec2037"],
    ]);
  });

  it("puts CPU attribution and actual commands ahead of title hints and caps the list", () => {
    const render = shell("1212_bianliang 角色作业", {
      pendingBackgroundTasks: [
        { kind: "command", taskId: "render", command: "blender -b scene.blend -a" },
      ],
    });
    const browser = shell(browserTitle);
    const attributed = {
      ...source,
      pressure: {
        ...pressure,
        heaviestAgents: [{ agent: "codex", cpuCores: 2, memoryBytes: 0, threadId: browser.id }],
      },
    };
    expect(
      hostTaskSuggestions(
        [shell(buildTitle), shell("1212_game-planet 另一个构建"), render, browser],
        attributed,
        targets,
        now,
      ).map(({ title, evidence }) => [title, evidence]),
    ).toEqual([
      [browserTitle, "cpu"],
      [render.title, "command"],
      [buildTitle, "title"],
    ]);
  });

  it.each(["cn:company", " ETECH ", "CN:AUTO:ETECH", "cn:untag:etech"])(
    "rejects tasks marked %s even with a personal project title",
    (tag) => {
      const thread = shell(browserTitle);
      expect(
        hostTaskSuggestions(
          [{ ...thread, source: { ...thread.source, tags: [tag] } }],
          source,
          targets,
          now,
        ),
      ).toEqual([]);
    },
  );

  it("matches the actual game regression commands and skips local or already offloaded work", () => {
    const running = (command: string) =>
      shell("1212_game-planet 灯影行军暂停恢复回归", {
        pendingBackgroundTasks: [{ kind: "command", taskId: "regression", command }],
      });
    const tests = "node --test games/lantern-march/scripts/agent.test.mjs";
    const play = "node games/lantern-march/scripts/agent-play.mjs out 7";
    for (const [command, machine, kind] of [
      [tests, "etec2037", "test"],
      [play, "mbp2015", "browser"],
    ] as const) {
      expect(hostTaskSuggestions([running(command)], source, targets, now)).toMatchObject([
        { machine, kind, evidence: "command" },
      ]);
    }
    expect(
      hostTaskSuggestions(
        [
          running(`tools/local-verify/run-on-desktop.sh run -- ${tests}`),
          running(`tools/local-verify/browser-remote.sh HEAD check ${play}`),
          shell("1212_game-planet iOS 构建"),
          shell("1212_game-planet 安卓构建"),
          shell("1212_game-planet 不要跑构建，仅分析说明"),
        ],
        source,
        targets,
        now,
      ),
    ).toEqual([]);
  });

  it("refuses unsafe or unclassified work and never falls back to another machine", () => {
    expect(
      hostTaskSuggestions(
        [
          shell("1212_unknown 浏览器走查"),
          shell("1212_game-planet 构思下一阶段"),
          shell("1212_game-planet APK 浏览器走查"),
          shell("1212_game-planet 本机依赖浏览器走查"),
          shell("1212_game-planet 构建并部署"),
          shell(buildTitle, {
            pendingBackgroundTasks: [
              { kind: "command", taskId: "deploy", command: "npm run deploy" },
            ],
          }),
          shell(browserTitle),
        ],
        source,
        { etec2037: true, mbp2015: false },
        now,
      ),
    ).toEqual([]);
  });

  it("ignores waiting, archived, settled, snoozed, remote and finished threads", () => {
    const thread = shell(buildTitle);
    const blocked: Partial<EnvironmentThreadShell>[] = [
      { blockedOnThreadWait: true },
      { hasPendingUserInput: true },
      { hasPendingApprovals: true },
      { archivedAt: now },
      { settledOverride: "settled" },
      { snoozedUntil: "2026-12-13T12:00:00Z" },
      { environmentId: EnvironmentId.make("remote") },
      { remoteWorking: true },
      { runtime: { ...thread.runtime!, status: "waiting" } },
      { runtime: { ...thread.runtime!, status: "completed" } },
    ];
    expect(
      hostTaskSuggestions(
        blocked.map((changes) => shell(buildTitle, changes)),
        source,
        targets,
        now,
      ),
    ).toEqual([]);
  });
});

describe("target machine eligibility", () => {
  const machine = { connected: true, pressure: CALM_HOST_PRESSURE };
  const data: HostResourcesSnapshot = {
    sampledAt: nowMs,
    cpuCount: 8,
    cpuUtilization: 0.12,
    totalMemoryBytes: 16 * 1024 ** 3,
    availableMemoryBytes: 4 * 1024 ** 3,
  };
  const query = { data, error: null, dataUpdatedAt: nowMs };

  it("uses the successful connected machine's current CPU and memory", () => {
    expect(hostPressureTargetHeadroom(machine, true, query, nowMs)).toEqual({
      cpuPercent: 12,
      freeMemoryPercent: 25,
      expiresAt: nowMs + 20_000,
    });
  });

  it("rules out missing permissions, disconnects, and hidden or elevated pressure", () => {
    expect(hostPressureTargetHeadroom(machine, false, query, nowMs)).toBeNull();
    expect(
      hostPressureTargetHeadroom({ ...machine, connected: false }, true, query, nowMs),
    ).toBeNull();
    expect(
      hostPressureTargetHeadroom({ ...machine, pressure: undefined }, true, query, nowMs),
    ).toBeNull();
    expect(hostPressureTargetHeadroom({ ...machine, pressure }, true, query, nowMs)).toBeNull();
    expect(
      hostPressureTargetHeadroom(
        { ...machine, pressure: { ...CALM_HOST_PRESSURE, io: "elevated" } },
        true,
        query,
        nowMs,
      ),
    ).toBeNull();
  });

  it("never treats failed refreshes, old values, or missing CPU and memory as capacity", () => {
    expect(
      hostPressureTargetHeadroom(machine, true, { ...query, error: "timeout" }, nowMs),
    ).toBeNull();
    expect(hostPressureTargetHeadroom(machine, true, { ...query, data: null }, nowMs)).toBeNull();
    expect(
      hostPressureTargetHeadroom(machine, true, { ...query, dataUpdatedAt: nowMs - 21_000 }, nowMs)
        ?.expiresAt,
    ).toBe(nowMs - 1_000);
    for (const change of [
      { sampledAt: nowMs - 21_000 },
      { sampledAt: nowMs + 6_000 },
      { cpuUtilization: null },
      { cpuUtilization: 0.81 },
      { availableMemoryBytes: 0 },
      { totalMemoryBytes: 0 },
    ]) {
      expect(
        hostPressureTargetHeadroom(
          machine,
          true,
          { ...query, data: { ...data, ...change } },
          nowMs,
        ),
      ).toBeNull();
    }
  });
});
