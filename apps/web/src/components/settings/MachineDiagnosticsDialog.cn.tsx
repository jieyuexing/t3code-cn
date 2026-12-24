import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, Var, useGT } from "gt-react";
import { ActivityIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useEnvironment } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { useMachineDiagnostics } from "./MachineDiagnostics.cn";

function Notice({ children }: { readonly children: ReactNode }) {
  return <p className="px-4 py-8 text-center text-xs text-muted-foreground sm:px-5">{children}</p>;
}

/** Mounted only while the dialog is open: the 5 s machine query stops with it. */
function LiveMachineDiagnostics({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const query = useEnvironmentQuery(
    serverEnvironment.machineResources({ environmentId, input: {} }),
  );
  const diagnostics = useMachineDiagnostics({ environmentId, query });
  return (
    <>
      <div className="border-b border-border/60 px-4 py-2.5 sm:px-5">
        {diagnostics.headerAction}
      </div>
      {diagnostics.content}
    </>
  );
}

export function MachineDiagnosticsPanel({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const environment = useEnvironment(environmentId);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const phase = environment?.connection.phase;
  if (environment !== null && !environment.entry.enabled) {
    return (
      <Notice>{gt`Switched off, so its machine cannot be read. Switch it on to see diagnostics.`}</Notice>
    );
  }
  if (phase !== "connected") {
    return (
      <Notice>
        {phase === "connecting" || phase === "reconnecting"
          ? gt`Still connecting. Diagnostics appear once this environment is connected.`
          : gt`Not connected, so machine diagnostics cannot be read.`}
      </Notice>
    );
  }
  if (!canRead) return <Notice>{gt`This session may not read machine resources.`}</Notice>;
  return <LiveMachineDiagnostics environmentId={environmentId} />;
}

export function MachineDiagnosticsDialog({
  environmentId,
  open,
  onOpenChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const environment = useEnvironment(environmentId);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-5xl">
        <DialogHeader>
          <DialogTitle>
            <T>
              Diagnostics · <Var>{environment?.label ?? environmentId}</Var>
            </T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="overflow-hidden rounded-xl border border-border/60">
            {open ? <MachineDiagnosticsPanel environmentId={environmentId} /> : null}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

/** One-click entry for a machine's diagnostics; unreadable machines say why inside the dialog. */
export function MachineDiagnosticsButton({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        size="xs"
        variant="ghost-muted"
        onClick={() => setOpen(true)}
        aria-label={gt`Machine diagnostics`}
      >
        <ActivityIcon aria-hidden className="size-3.5" />
        {gt`Diagnostics`}
      </Button>
      <MachineDiagnosticsDialog environmentId={environmentId} open={open} onOpenChange={setOpen} />
    </>
  );
}
