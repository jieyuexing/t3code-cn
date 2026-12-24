import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ChevronRightIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { CustomTag } from "~/cn/settings/CustomTag.cn";
import { useEnvironmentStatusCopy } from "~/cn/settings/environmentStatusCopy.cn";
import { useClientSettings } from "~/hooks/useSettings";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDateTimeTimestamp, formatShortTimestamp } from "~/timestampFormat";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { type DockerStatusOutcome, queryDockerStatus } from "./dockerStatusClient.cn";

type DockerCheck =
  | { readonly state: "idle" | "loading" }
  | { readonly state: "checked"; readonly at: string; readonly outcome: DockerStatusOutcome };

export function EnvironmentDockerStatus({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const copy = useEnvironmentStatusCopy();
  const canQuery = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const denied = useEnvironmentScopeDenied(environmentId, AuthTerminalOperateScope);
  if (canQuery) {
    return (
      <DockerStatusControl
        key={environmentId}
        environmentId={environmentId}
        environmentLabel={environmentLabel}
      />
    );
  }
  if (!denied) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <span className="font-medium text-foreground">{copy.docker}</span>
      <CustomTag />
      <span className="text-muted-foreground">{copy.dockerStatus.forbidden}</span>
    </div>
  );
}

function DockerStatusControl({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const copy = useEnvironmentStatusCopy();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const query = useAtomCommand(queryDockerStatus, { reportFailure: false, reportDefect: false });
  const [check, setCheck] = useState<DockerCheck>({ state: "idle" });
  const inFlight = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 行卸载后取消该行发出的 HTTP 请求
  useEffect(() => () => inFlight.current?.abort(), []);

  async function refresh() {
    if (inFlight.current !== null) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setCheck({ state: "loading" });
    const result = await query(environmentId, { signal: controller.signal });
    inFlight.current = null;
    if (controller.signal.aborted) return;
    setCheck({
      state: "checked",
      at: new Date().toISOString(),
      outcome: result._tag === "Success" ? result.value : { kind: "error" },
    });
  }

  const outcome = check.state === "checked" ? check.outcome : null;
  const docker = outcome?.kind === "result" ? outcome.result : null;
  const containers = docker?.status === "ok" ? docker.containers : [];
  const statusKey =
    outcome?.kind === "result"
      ? outcome.result.status === "ok"
        ? "empty"
        : outcome.result.status
      : (outcome?.kind ?? (check.state === "loading" ? "loading" : "idle"));
  const status =
    containers.length > 0 ? copy.containers(containers.length) : copy.dockerStatus[statusKey];

  return (
    <Collapsible>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span className="font-medium text-foreground">{copy.docker}</span>
        <CustomTag />
        {docker?.source === "wsl" ? (
          <span className="text-muted-foreground">{copy.wsl}</span>
        ) : null}
        <span
          role="status"
          className={containers.length === 0 ? "min-w-0 text-muted-foreground" : "sr-only"}
        >
          {status}
        </span>
        {containers.length > 0 ? (
          <CollapsibleTrigger
            className="group"
            render={<Button variant="ghost-muted" size="compact" />}
          >
            <ChevronRightIcon aria-hidden className="group-data-panel-open:rotate-90" />
            {status}
          </CollapsibleTrigger>
        ) : null}
        {check.state === "checked" ? (
          <Tooltip>
            <TooltipTrigger
              render={<time dateTime={check.at} />}
              className="text-muted-foreground tabular-nums"
            >
              {copy.checkedAt(formatShortTimestamp(check.at, timestampFormat))}
            </TooltipTrigger>
            <TooltipPopup>{formatDateTimeTimestamp(check.at, timestampFormat)}</TooltipPopup>
          </Tooltip>
        ) : null}
        <Button
          variant="ghost-muted"
          size="compact"
          disabled={check.state === "loading"}
          aria-label={copy.refreshDocker(environmentLabel)}
          onClick={() => void refresh()}
        >
          <RefreshCwIcon aria-hidden />
          {copy.refresh}
        </Button>
      </div>
      <CollapsiblePanel animate={false}>
        {containers.length > 0 ? (
          <ul className="mt-1 max-h-56 divide-y divide-border/60 overflow-y-auto border-s border-border/60 ps-2.5">
            {containers.map((container) => (
              <li
                key={container.name}
                className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1.5 text-xs"
              >
                <div className="min-w-0 grow">
                  <p className="font-medium wrap-anywhere text-foreground">{container.name}</p>
                  <p className="wrap-anywhere text-muted-foreground">{container.image}</p>
                </div>
                <span className="wrap-anywhere text-muted-foreground">{container.status}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </CollapsiblePanel>
    </Collapsible>
  );
}
