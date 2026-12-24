import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemReadScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import * as Schema from "effect/Schema";
import { T, Var, useGT, useMessages } from "gt-react";
import { RotateCcwIcon, SquareIcon } from "lucide-react";
import { useState } from "react";

import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "~/appearanceFonts";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { filesystemEnvironment } from "~/state/filesystem";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { terminalEnvironment } from "~/state/terminal";
import { useAtomCommand } from "~/state/use-atom-command";
import { TerminalViewport } from "../ThreadTerminalDrawer";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  ENVIRONMENT_TERMINAL_ID,
  environmentTerminalThreadId,
} from "./environmentMoreTools.logic.cn";

function EnvironmentTerminalBody({
  environmentId,
  environmentLabel,
  onCloseDialog,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly onCloseDialog: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canReadFilesystem = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const [advancedTypography] = useLocalStorage(
    TYPOGRAPHY_ADVANCED_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const [exited, setExited] = useState(false);
  const [sessionEpoch, setSessionEpoch] = useState(0);
  const [busyAction, setBusyAction] = useState<"restarting" | "closing" | null>(null);

  const browseHome = useEnvironmentQuery(
    canReadFilesystem
      ? filesystemEnvironment.browse({ environmentId, input: { partialPath: "~" } })
      : null,
    messages,
  );

  const openTerminal = useAtomCommand(terminalEnvironment.open, { reportFailure: false });
  const closeTerminal = useAtomCommand(terminalEnvironment.close, { reportFailure: false });

  const threadId = environmentTerminalThreadId(environmentId);
  const threadRef = scopeThreadRef(environmentId, threadId);
  const homeDir = browseHome.data?.parentPath ?? null;
  const keybindings = serverConfig?.keybindings ?? DEFAULT_RESOLVED_KEYBINDINGS;

  const handleRestart = async () => {
    if (!homeDir || busyAction !== null) return;
    setBusyAction("restarting");
    const result = await openTerminal({
      environmentId,
      input: { threadId, terminalId: ENVIRONMENT_TERMINAL_ID, cwd: homeDir },
    });
    setBusyAction(null);
    if (result._tag === "Success") {
      setExited(false);
      setSessionEpoch((current) => current + 1);
      return;
    }
    toastManager.add({
      type: "error",
      title: gt`Could not restart terminal`,
      description:
        thrownErrorMessage(squashAtomCommandFailure(result), messages) ?? gt`Please try again.`,
    });
  };

  const handleCloseSession = async () => {
    if (busyAction !== null) return;
    setBusyAction("closing");
    const result = await closeTerminal({
      environmentId,
      input: { threadId, terminalId: ENVIRONMENT_TERMINAL_ID, deleteHistory: true },
    });
    setBusyAction(null);
    if (result._tag === "Success") {
      onCloseDialog();
      return;
    }
    toastManager.add({
      type: "error",
      title: gt`Could not close terminal session`,
      description:
        thrownErrorMessage(squashAtomCommandFailure(result), messages) ?? gt`Please try again.`,
    });
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>
            Terminal · <Var>{environmentLabel}</Var>
          </T>
        </DialogTitle>
        <DialogDescription>
          {homeDir ? (
            <span className="font-mono text-xs">{homeDir}</span>
          ) : (
            <T>Resolving home directory on this machine…</T>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-3">
          {!canOperateTerminal ? (
            <p role="alert" className="text-sm text-destructive">
              <T>This connection does not have permission to operate terminals.</T>
            </p>
          ) : !canReadFilesystem ? (
            <p role="alert" className="text-sm text-destructive">
              <T>
                This connection cannot resolve the home directory without filesystem read access.
              </T>
            </p>
          ) : browseHome.error ? (
            <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              <span>{browseHome.error}</span>
              <Button type="button" size="xs" variant="outline" onClick={browseHome.refresh}>
                <T>Retry</T>
              </Button>
            </div>
          ) : homeDir === null ? (
            <div className="flex h-[min(60vh,28rem)] items-center justify-center gap-2 rounded-md border border-border/70 bg-muted/20 text-sm text-muted-foreground">
              <Spinner className="size-4" />
              <T>Opening terminal…</T>
            </div>
          ) : (
            <div
              data-env-terminal-surface
              className="h-[min(60vh,28rem)] overflow-hidden rounded-md border border-border/70 bg-background"
            >
              <TerminalViewport
                key={`${environmentId}:${homeDir}:${sessionEpoch}`}
                threadRef={threadRef}
                threadId={threadId}
                terminalId={ENVIRONMENT_TERMINAL_ID}
                terminalLabel={gt`Terminal · ${{ label: environmentLabel }}`}
                cwd={homeDir}
                advancedTypography={advancedTypography}
                onSessionExited={() => setExited(true)}
                autoFocus
                visible
                keybindings={keybindings}
              />
            </div>
          )}
          {exited && homeDir ? (
            <div className="flex items-center justify-between gap-3 rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              <span>
                <T>The shell process exited.</T>
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busyAction !== null}
                onClick={() => void handleRestart()}
              >
                {busyAction === "restarting" ? (
                  <Spinner size="xs" />
                ) : (
                  <RotateCcwIcon className="size-3" />
                )}
                <T>Restart</T>
              </Button>
            </div>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        {canOperateTerminal && homeDir ? (
          <Button
            type="button"
            variant="outline"
            disabled={busyAction !== null}
            onClick={() => void handleCloseSession()}
          >
            {busyAction === "closing" ? (
              <Spinner size="xs" />
            ) : (
              <SquareIcon aria-hidden className="size-3 fill-current" />
            )}
            <T>End session</T>
          </Button>
        ) : null}
        <DialogClose render={<Button type="button" variant="outline" />}>
          <T>Close</T>
        </DialogClose>
      </DialogFooter>
    </>
  );
}

export function EnvironmentTerminalDialog({
  open,
  onOpenChange,
  environmentId,
  environmentLabel,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-4xl">
        {open ? (
          <EnvironmentTerminalBody
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            onCloseDialog={() => onOpenChange(false)}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
