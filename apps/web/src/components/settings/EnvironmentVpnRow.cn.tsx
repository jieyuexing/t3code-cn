import { AuthRelayConfigureScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { CustomTag } from "~/cn/settings/CustomTag.cn";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { usePrimaryEnvironment } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { EnvironmentVpnTraffic } from "./EnvironmentVpnTraffic.cn";
import {
  readVpnConfigured,
  readVpnTraffic,
  sendVpnAction,
  type VpnAction,
  type VpnReply,
} from "./vpnSwitchClient.cn";

/**
 * The company VPN switch of the selected machine. It shows only where this app's own server is
 * set up to switch that machine and this session may operate both.
 */
export function EnvironmentVpnRow({
  environmentId,
  label,
  connected,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
}) {
  const executor = usePrimaryEnvironment();
  if (!connected || executor?.connection.phase !== "connected") return null;
  return (
    <ScopedVpnRow
      key={`${executor.environmentId}:${environmentId}`}
      executorId={executor.environmentId}
      executorLabel={executor.label}
      environmentId={environmentId}
      label={label}
    />
  );
}

interface VpnRowProps {
  /** The server that runs the switch, which may be a different machine. */
  readonly executorId: EnvironmentId;
  readonly executorLabel: string;
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

function ScopedVpnRow(props: VpnRowProps) {
  const { executorId, environmentId } = props;
  // The server checks its own two grants. The target's keeps a read-only session out.
  const canConfigure = useEnvironmentScope(executorId, AuthRelayConfigureScope);
  const canRun = useEnvironmentScope(executorId, AuthTerminalOperateScope);
  const canOperate = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  if (!canConfigure || !canRun || !canOperate) return null;
  return <ConfiguredVpnRow {...props} />;
}

function ConfiguredVpnRow({ executorId, executorLabel, environmentId, label }: VpnRowProps) {
  const [configured, setConfigured] = useState<{ readonly traffic: boolean } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server whether this machine has a switch
  useEffect(() => {
    let live = true;
    void readVpnConfigured(executorId, environmentId).then((value) => {
      if (live) setConfigured(value);
    });
    return () => {
      live = false;
    };
  }, [executorId, environmentId]);
  if (configured === null) return null;
  const onRevoked = () => setConfigured(null);
  return (
    <div>
      <EnvironmentVpnControl
        request={(action) => sendVpnAction(executorId, environmentId, action)}
        onRevoked={onRevoked}
      />
      {configured.traffic ? (
        <EnvironmentVpnTraffic
          request={(flows) => readVpnTraffic(executorId, environmentId, flows)}
          onRevoked={onRevoked}
          serverLabel={executorLabel}
          gatewayLabel={label}
        />
      ) : null}
    </div>
  );
}

interface VpnView {
  readonly reply: VpnReply | null;
  readonly pending: VpnAction | null;
  /** A change did not go through, so the person is told what is shown was read again. */
  readonly failure: "timeout" | "error" | null;
}

export function EnvironmentVpnControl({
  request,
  onRevoked,
}: {
  readonly request: (action: VpnAction) => Promise<VpnReply>;
  readonly onRevoked: () => void;
}) {
  const gt = useGT();
  const [view, setView] = useState<VpnView>({
    reply: null,
    pending: "status",
    failure: null,
  });
  // Both directions restart or drop the tunnel, so each is asked about first.
  // The direction outlives the dialog so its text does not change while it closes.
  const [asked, setAsked] = useState<"on" | "off">("off");
  const [confirming, setConfirming] = useState(false);
  const changing = useRef(false);
  const latest = useRef(0);

  const run = useStableCallback(async (action: VpnAction) => {
    if (changing.current) return;
    changing.current = action !== "status";
    // A change takes over from a read still under way, whose older answer is then dropped.
    const turn = ++latest.current;
    setView((current) => ({ ...current, pending: action, failure: null }));
    let reply = await request(action);
    let failure: VpnView["failure"] = null;
    if (action !== "status") {
      failure = reply.ok ? (reply.status.failed ?? null) : "error";
      // The answer was lost, not necessarily the change: read the state again.
      if (!reply.ok && reply.reason === "unreachable") reply = await request("status");
      changing.current = false;
    }
    if (!reply.ok && reply.reason === "revoked") return onRevoked();
    if (turn === latest.current) setView({ reply, pending: null, failure });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the remote tunnel, which also changes behind this app's back
  useEffect(() => {
    void run("status");
    // Not window focus: the click that focuses a window would land on the switch this disables.
    const onVisible = () => {
      if (document.visibilityState === "visible") void run("status");
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [run]);

  const ask = (action: "on" | "off") => {
    setAsked(action);
    setConfirming(true);
  };

  const { reply, pending, failure } = view;
  const abnormal = reply?.ok === true && reply.status.state === "abnormal";
  const status =
    reply?.ok && (reply.status.state === "connected" || reply.status.state === "disconnected")
      ? reply.status
      : null;
  const connected = status?.state === "connected";
  const text = (() => {
    if (pending === "on") return gt`Connecting VPN…`;
    if (pending === "off") return gt`Disconnecting VPN…`;
    if (pending === "status") return gt`Checking VPN…`;
    if (reply?.ok === false && reply.reason === "busy") {
      return gt`Another VPN operation is still running`;
    }
    if (abnormal) return gt`The VPN switch reports an inconsistent state`;
    if (status === null) return gt`VPN status unknown`;
    if (connected) {
      return status.autoConnect ? gt`Connected` : gt`Connected · auto-reconnect paused`;
    }
    if (!status.autoConnect) return gt`Off · auto-reconnect paused`;
    return status.authFailures > 0
      ? gt`Disconnected · sign-in failed ${{ count: status.authFailures }} times`
      : gt`Disconnected · auto-reconnect on`;
  })();

  return (
    <section aria-label={gt`Company VPN`}>
      <div className="flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1">
        <h4 className="flex items-center gap-1.5 font-medium text-foreground">
          {gt`Company VPN`}
          <CustomTag />
        </h4>
        <Switch
          size="sm"
          aria-label={gt`Company VPN`}
          checked={status?.autoConnect ?? false}
          disabled={pending !== null || status === null}
          onCheckedChange={(next) => ask(next ? "on" : "off")}
        />
        <span role="status" className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          {pending === null ? (
            <span
              aria-hidden
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                status === null
                  ? "bg-muted-foreground/50"
                  : connected
                    ? "bg-success"
                    : "bg-warning",
              )}
            />
          ) : (
            <Spinner size="xs" />
          )}
          {text}
        </span>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Refresh VPN status`}
          disabled={pending !== null}
          onClick={() => void run("status")}
        >
          <RefreshCwIcon className="size-3" />
        </Button>
        {pending === null && (abnormal || (status?.autoConnect && !connected)) ? (
          <Button size="xs" variant="outline" onClick={() => ask("on")}>
            {gt`Reconnect`}
          </Button>
        ) : null}
      </div>
      {failure !== null && pending === null ? (
        <p role="alert" className="mt-1 text-destructive">
          {failure === "timeout"
            ? gt`The VPN did not connect in time. It may still connect; check again shortly.`
            : gt`The VPN change did not complete. Check the status before trying again.`}
        </p>
      ) : null}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogPopup className="max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {asked === "on" ? gt`Connect the company VPN?` : gt`Turn off the company VPN?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {asked === "on"
                ? gt`The connection restarts, so machines that reach the company network through this one may lose access for a moment.`
                : gt`Automatic reconnection stays paused until you turn it on again. Machines that reach the company network through this one lose that access.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>{gt`Cancel`}</AlertDialogClose>
            <Button
              variant={asked === "on" ? "default" : "destructive"}
              onClick={() => {
                setConfirming(false);
                void run(asked);
              }}
            >
              {asked === "on" ? gt`Connect` : gt`Turn off`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </section>
  );
}
