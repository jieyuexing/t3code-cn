import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { formatBytes } from "~/lib/formatBytes";
import { cn } from "~/lib/utils";
import { formatShortTimestamp } from "~/timestampFormat";
import { useClientSettings } from "../../hooks/useSettings";
import {
  advanceVpnTraffic,
  EMPTY_VPN_TRAFFIC,
  forgetVpnFlows,
  pauseVpnTraffic,
  type VpnSample,
} from "./vpnTraffic.logic.cn";

/** Pause between the end of one sample and the start of the next. */
const SAMPLE_PAUSE_MS = 4_000;

/** Live tunnel traffic of the selected machine, sampled only while it is on screen. */
export function EnvironmentVpnTraffic({
  request,
  serverLabel,
  gatewayLabel,
  onRevoked,
  pauseMs = SAMPLE_PAUSE_MS,
}: {
  readonly request: (flows: boolean) => Promise<VpnSample | "revoked" | null>;
  readonly onRevoked: () => void;
  readonly serverLabel: string;
  readonly gatewayLabel: string;
  readonly pauseMs?: number;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [state, setState] = useState(EMPTY_VPN_TRAFFIC);
  const [open, setOpen] = useState(false);
  const read = useStableCallback(request);
  const revoke = useStableCallback(onRevoked);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- samples a remote machine's counters on a timer while visible
  useEffect(() => {
    let stopped = false;
    let generation = 0;
    let timer: number | undefined;
    const sampleOnce = async () => {
      const mine = generation;
      const sample = await read(open);
      if (stopped) return;
      // Stops here: the row, with everything sampled, is removed.
      if (sample === "revoked") return revoke();
      if (mine !== generation) return;
      setState((current) => advanceVpnTraffic(current, sample, Date.now()));
      timer = window.setTimeout(() => void sampleOnce(), pauseMs);
    };
    const onVisibility = () => {
      generation += 1;
      window.clearTimeout(timer);
      if (document.visibilityState === "visible") void sampleOnce();
      else setState(pauseVpnTraffic);
    };
    if (document.visibilityState === "visible") void sampleOnce();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [open, pauseMs, read, revoke]);

  const time = (value: number) =>
    formatShortTimestamp(new Date(value).toISOString(), timestampFormat);
  const { phase, rate, totals } = state;
  const summary = (() => {
    if (phase === "down") return gt`The configured tunnel is not up`;
    if (phase === "failed") return gt`Could not read tunnel traffic`;
    if (phase === "reset") return gt`Counters restarted · sampling again`;
    if (rate === null) return gt`Sampling tunnel traffic…`;
    const speeds = gt`↓ ${{ down: formatBytes(rate.down) }}/s ↑ ${{ up: formatBytes(rate.up) }}/s`;
    return rate.down === 0 && rate.up === 0 ? `${speeds} · ${gt`no traffic`}` : speeds;
  })();

  return (
    <div className="mt-1 space-y-1 text-muted-foreground">
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 tabular-nums">
        <span className="text-foreground">{gt`Tunnel total`}</span>
        <span className={cn(phase === "failed" && "text-destructive")}>{summary}</span>
        {totals !== null && phase !== "failed" ? (
          <span>
            {gt`Adapter total: ↓ ${{ down: formatBytes(totals.down) }} ↑ ${{ up: formatBytes(totals.up) }}`}
          </span>
        ) : null}
      </p>
      {totals !== null && phase !== "failed" ? (
        <p>{gt`Includes forwarded traffic. Counters can restart from zero.`}</p>
      ) : null}
      <button
        type="button"
        aria-expanded={open}
        className="flex cursor-pointer items-center gap-1 rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={() => {
          if (open) setState(forgetVpnFlows);
          setOpen(!open);
        }}
      >
        <ChevronRightIcon className={cn("size-3", open && "rotate-90")} />
        {gt`Recent connections`}
      </button>
      {open ? (
        <div className="space-y-1 pl-4">
          <p>{gt`TCP connections open at each sample. UDP and short connections are missed.`}</p>
          {state.serverChecked === false ? (
            <p>{gt`Connections from ${{ machine: serverLabel }} could not be checked.`}</p>
          ) : null}
          {state.flows.length === 0 ? (
            <p>
              {state.serverChecked === null
                ? gt`Reading connections…`
                : gt`No TCP connections seen yet.`}
            </p>
          ) : (
            <ul className="max-h-56 overflow-y-auto">
              {state.flows.map((flow) => (
                <li
                  key={flow.key}
                  className={cn(
                    "flex flex-wrap items-baseline gap-x-3 border-t border-border/60 py-1",
                    !flow.open && "opacity-64",
                  )}
                >
                  <span className="text-foreground">
                    {flow.source === "server"
                      ? gt`${{ machine: serverLabel }} (inferred from routes)`
                      : gatewayLabel}
                  </span>
                  <span className="min-w-0 break-all font-mono text-2xs">
                    {`${flow.localAddress}:${flow.localPort} → ${flow.remoteAddress}:${flow.remotePort}`}
                  </span>
                  <span>
                    {[
                      "TCP",
                      flow.process,
                      flow.startedAt === null ? null : gt`since ${{ time: time(flow.startedAt) }}`,
                      flow.open
                        ? gt`established, seen ${{ time: time(flow.seenAt) }}`
                        : gt`not seen now, last at ${{ time: time(flow.seenAt) }}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
