/* oxlint-disable t3code/no-untranslated-copy -- 沿用 fork 本地中英文案。 */
import { toServerClock } from "@t3tools/client-runtime/clock";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HostPressure } from "@t3tools/contracts/resourceTelemetry";
import { Link } from "@tanstack/react-router";
import { useLocale } from "gt-react";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useVisibleThreadShells } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { PopoverClose } from "../ui/popover";
import { hostPressureTargetHeadroom, hostTaskSuggestions } from "./hostPressureSuggestions.cn";

type Target = {
  machine: Parameters<typeof hostPressureTargetHeadroom>[0] & { environmentId: EnvironmentId };
  canOperate: boolean;
  resources: Parameters<typeof hostPressureTargetHeadroom>[2];
};

const en = {
  title: "Suggested next steps",
  empty: "No task is ready to move right now.",
  test: "Run Linux-compatible tests in WSL.",
  build: "Check the WSL toolchain, then build for Linux.",
  render: "Check the assets and renderer, then run the next render batch.",
  browser: "Open the committed revision and check the affected page in a browser.",
  titleHint: "From the thread title",
  command: "Background command found",
  cpu: "CPU usage attributed to this thread",
  reason: (cpu: number, free: number) => `CPU ${cpu}%, memory ${free}% free`,
};

const zh: typeof en = {
  title: "可分出去的下一步",
  empty: "当前没有合适的分工建议。",
  test: "在 WSL 跑兼容 Linux 的测试",
  build: "确认 WSL 工具链后跑构建",
  render: "确认素材和工具后批量渲染",
  browser: "用已提交版本跑浏览器走查",
  titleHint: "根据标题推测",
  command: "根据后台命令",
  cpu: "检测到会话占用 CPU",
  reason: (cpu, free) => `CPU ${cpu}%，内存可用 ${free}%`,
};

function useCurrentHeadroom(target: Target | undefined) {
  const reading =
    target === undefined
      ? null
      : hostPressureTargetHeadroom(
          target.machine,
          target.canOperate,
          target.resources,
          toServerClock(target.machine.environmentId, target.resources.dataUpdatedAt),
        );
  const expired = useDeadlinePassed(reading?.expiresAt ?? null);
  return expired ? null : reading;
}

export function HostPressureSuggestions({
  source,
  desktop,
  mac,
}: {
  readonly source: { environmentId: EnvironmentId; pressure: HostPressure };
  readonly desktop: Target | undefined;
  readonly mac: Target | undefined;
}) {
  const copy = useLocale()?.toLowerCase().startsWith("zh") ? zh : en;
  const now = `${useNowMinute()}:00Z`;
  const targets = { etec2037: useCurrentHeadroom(desktop), mbp2015: useCurrentHeadroom(mac) };
  const hasTarget = targets.etec2037 !== null || targets.mbp2015 !== null;
  const shells = useVisibleThreadShells(hasTarget);
  const suggestions = hostTaskSuggestions(
    shells,
    source,
    { etec2037: targets.etec2037 !== null, mbp2015: targets.mbp2015 !== null },
    now,
  );

  return (
    <section className="mt-3 max-w-64 border-t border-border/60 pt-2">
      {suggestions.length === 0 ? (
        <p className="text-2xs text-muted-foreground">{copy.empty}</p>
      ) : (
        <>
          <p className="text-xs font-medium">{copy.title}</p>
          <ul className="mt-1.5 flex flex-col gap-2">
            {suggestions.map((suggestion) => {
              const reading = targets[suggestion.machine]!;
              return (
                <li key={suggestion.threadId} className="flex flex-col gap-0.5">
                  <PopoverClose
                    nativeButton={false}
                    title={suggestion.title}
                    className="line-clamp-2 max-w-full self-start wrap-anywhere text-xs font-medium underline decoration-border underline-offset-2 hover:decoration-current"
                    render={
                      <Link
                        to="/$environmentId/$threadId"
                        params={buildThreadRouteParams({
                          environmentId: source.environmentId,
                          threadId: suggestion.threadId,
                        })}
                        preload={false}
                      />
                    }
                  >
                    {suggestion.title}
                  </PopoverClose>
                  <p className="text-2xs">
                    {suggestion.machine} · {copy[suggestion.kind]}
                  </p>
                  <p className="text-2xs text-muted-foreground tabular-nums">
                    {suggestion.evidence === "title" ? copy.titleHint : copy[suggestion.evidence]} ·{" "}
                    {copy.reason(reading.cpuPercent, reading.freeMemoryPercent)}
                  </p>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
