import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import {
  worstHostPressureLevel,
  type HostPressure,
  type HostPressureKind,
  type HostResourcesSnapshot,
} from "@t3tools/contracts/resourceTelemetry";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";

export type SuggestionMachine = "etec2037" | "mbp2015";
type SuggestionKind = "test" | "build" | "render" | "browser";

export function hostPressureSuggestionSource<
  T extends { environmentId: EnvironmentId; label: string; kinds: readonly HostPressureKind[] },
>(strained: readonly T[], localEnvironmentId: EnvironmentId | null): T | undefined {
  return strained.find(
    (entry) =>
      entry.environmentId === localEnvironmentId &&
      entry.label.toLowerCase() === "m3max" &&
      entry.kinds.includes("cpu"),
  );
}

export function hostPressureTargetHeadroom(
  machine: { connected: boolean; pressure: HostPressure | undefined },
  canOperate: boolean,
  query: {
    data: HostResourcesSnapshot | null;
    error: string | null;
    dataUpdatedAt: number;
  },
  receivedOnHost = query.dataUpdatedAt,
) {
  const { data } = query;
  if (
    !machine.connected ||
    !canOperate ||
    machine.pressure === undefined ||
    worstHostPressureLevel(machine.pressure) !== "none" ||
    query.error !== null ||
    data === null ||
    query.dataUpdatedAt <= 0 ||
    receivedOnHost - data.sampledAt >= 20_000 ||
    data.sampledAt > receivedOnHost + 5_000 ||
    data.cpuCount <= 0 ||
    data.cpuUtilization === null ||
    data.cpuUtilization >= 0.6 ||
    data.totalMemoryBytes <= 0 ||
    data.availableMemoryBytes < 2 * 1024 ** 3 ||
    data.availableMemoryBytes / data.totalMemoryBytes < 0.25
  ) {
    return null;
  }
  return {
    cpuPercent: Math.round(100 * data.cpuUtilization),
    freeMemoryPercent: Math.round((100 * data.availableMemoryBytes) / data.totalMemoryBytes),
    expiresAt: query.dataUpdatedAt + 20_000 - Math.max(0, receivedOnHost - data.sampledAt),
  };
}

const EXCLUDED_WORK =
  /(?<![a-z0-9])(?:etech|company|android|ios|ipa|iphone|mac|metal|swift|apple|jira|haken|cvs|vpn|apk|adb|emulator|simulator|macos|darwin|xcode\w*|dmg|codesign|notarize|deploy|deployment|publish|release)(?![a-z0-9])|公司|安卓|内部资料|模拟器|browser-remote\.sh|run-on-desktop\.sh|仅本机|强制本机|本机(?:依赖|专用)|部署|发布/i;

const SKIP_TASK =
  /(?:不要|无需|不做|不跑|跳过|禁止|暂缓|先别|不必|取消|仅分析|只读|不分流|不外派)|\b(?:skip|avoid|do not|local only)\b/i;

const TASKS = [
  {
    project: "game-planet",
    machine: "mbp2015",
    kind: "browser",
    hint: /浏览器(?:走查|验收)|browser (?:walkthrough|qa|smoke test)/i,
    command: /\bnode\s+(?:\S+\/)?agent-play\.mjs(?:\s|$)/i,
  },
  {
    project: "game-planet",
    machine: "etec2037",
    kind: "test",
    hint: /(?:Node(?:\.js)?\s*测试|单元测试|回归测试|兼容测试|\b(?:unit|regression|compatibility) tests?\b)/i,
    command: /\bnode\s+--test(?:\s|$)/i,
  },
  {
    project: "game-planet",
    machine: "etec2037",
    kind: "build",
    hint: /构建|编译|\b(?:build|compile)\b/i,
    command: /\b(?:vp|npm|pnpm|bun|yarn)\s+(?:run\s+)?[\w-]*build\b|\b(?:vite|next)\s+build\b/i,
  },
  {
    project: "bianliang",
    machine: "etec2037",
    kind: "render",
    hint: /批量渲染|batch[ -]render/i,
    command: /\bblender\b[^\n]*\s(?:--background|-b)(?:\s|$)/i,
  },
] as const;

export interface HostTaskSuggestion {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly machine: SuggestionMachine;
  readonly kind: SuggestionKind;
  readonly evidence: "title" | "command" | "cpu";
}

export function hostTaskSuggestions(
  shells: readonly EnvironmentThreadShell[],
  source: { environmentId: EnvironmentId; pressure: HostPressure },
  targets: Readonly<Record<SuggestionMachine, boolean>>,
  now: string,
): HostTaskSuggestion[] {
  const candidates = shells.flatMap((thread) => {
    if (
      thread.environmentId !== source.environmentId ||
      thread.runtime?.status !== "running" ||
      resolveThreadListStatus(thread) !== "working" ||
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      thread.settledOverride === "settled" ||
      !isListedThreadLineage(thread.lineage) ||
      thread.delegatedFrom !== null ||
      thread.linkOrigin !== null ||
      thread.handoff !== null ||
      thread.remoteWorking ||
      effectiveSnoozed(thread, { now }) ||
      thread.source.tags?.some((tag) => EXCLUDED_WORK.test(tag))
    ) {
      return [];
    }
    // 现行标题是 `项目｜标题`，日期由侧栏「活动日期」显示；旧会话仍是 `MMDD_项目 标题`。
    const [, project, task] =
      /^([\w-]+)｜(.+)$/.exec(thread.title) ?? /^\d{4}_([\w-]+)\s+(.+)$/.exec(thread.title) ?? [];
    if (task === undefined || SKIP_TASK.test(task)) return [];
    const commands = thread.pendingBackgroundTasks.filter((pending) => pending.kind === "command");
    if (
      EXCLUDED_WORK.test(task) ||
      EXCLUDED_WORK.test(thread.worktreePath ?? "") ||
      commands.some(
        ({ command, description }) =>
          EXCLUDED_WORK.test(`${command ?? ""} ${description ?? ""}`) ||
          SKIP_TASK.test(description ?? ""),
      )
    ) {
      return [];
    }

    const rules = TASKS.filter((rule) => rule.project === project && targets[rule.machine]);
    const commandRule = rules.find((rule) =>
      commands.some(
        ({ command, description }) =>
          rule.command.test(command ?? "") || rule.hint.test(description ?? ""),
      ),
    );
    const rule = commandRule ?? rules.find((rule) => rule.hint.test(task));
    if (rule === undefined) return [];

    const attributed = source.pressure.heaviestAgents.some(
      (agent) => agent.threadId === thread.id && (agent.cpuCores ?? 0) > 0,
    );
    return [
      {
        threadId: thread.id,
        title: thread.title,
        machine: rule.machine,
        kind: rule.kind,
        evidence: attributed ? "cpu" : commandRule !== undefined ? "command" : "title",
      } satisfies HostTaskSuggestion,
    ];
  });
  const rank = { cpu: 2, command: 1, title: 0 };
  return candidates.sort((a, b) => rank[b.evidence] - rank[a.evidence]).slice(0, 3);
}
