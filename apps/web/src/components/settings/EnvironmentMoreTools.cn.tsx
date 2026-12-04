import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthFilesystemReadScope,
  AuthTerminalOperateScope,
  type DesktopPortForward,
  type EnvironmentId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, Var, useGT, useMessages } from "gt-react";
import {
  CableIcon,
  ClipboardCopyIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
  SquareIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { useState } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { m } from "~/i18n/messages";
import { readLocalApi } from "~/localApi";
import { useRightPanelStore } from "~/rightPanelStore";
import { readProjects, readThreadShells } from "~/state/entities";
import type { EnvironmentPresentation } from "~/state/environments";
import {
  canForwardPorts,
  findPortForward,
  forwardedUrl,
  forwardPort,
  stopPortForward,
  useForwardLocality,
  usePortForwards,
} from "~/state/portForwards";
import { useEnvironmentScope } from "~/state/session";
import { buildDraftThreadRouteParams, buildThreadRouteParams } from "~/threadRoutes";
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
import { Input } from "../ui/input";
import { MenuItem, MenuSub, MenuSubPopup, MenuSubTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { EnvironmentTerminalDialog } from "./EnvironmentTerminalDialog.cn";
import {
  canShowEnvironmentTerminalTool,
  canShowFileTransferTool,
  canShowPortForwardTool,
  hasAnyEnvironmentTool,
  parsePortInput,
  resolveEnvironmentFileTransferTarget,
  selectPortForwardsForEnvironment,
} from "./environmentMoreTools.logic.cn";

export interface EnvironmentMoreToolsController {
  readonly showPortForward: boolean;
  readonly showTerminal: boolean;
  readonly showFileTransfer: boolean;
  readonly portForwardsOpen: boolean;
  readonly terminalOpen: boolean;
  readonly openPortForwards: () => void;
  readonly setPortForwardsOpen: (open: boolean) => void;
  readonly openTerminal: () => void;
  readonly setTerminalOpen: (open: boolean) => void;
  readonly openFileTransfer: () => void;
}

export function useEnvironmentMoreTools(
  environment: EnvironmentPresentation,
): EnvironmentMoreToolsController {
  const gt = useGT();
  const navigate = useNavigate();
  const handleNewThread = useNewThreadHandler();
  const [portForwardsOpen, setPortForwardsOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const canForward = canForwardPorts(environment);
  const canOperateTerminal = useEnvironmentScope(
    environment.environmentId,
    AuthTerminalOperateScope,
  );
  const canReadFilesystem = useEnvironmentScope(environment.environmentId, AuthFilesystemReadScope);
  const locality = useForwardLocality(canForward ? environment.environmentId : null);
  const connected = environment.connection.phase === "connected";
  const showPortForward = canShowPortForwardTool({
    connected,
    canForward,
    hasTerminalOperateScope: canOperateTerminal,
    locality,
  });
  const showTerminal = canShowEnvironmentTerminalTool({
    connected,
    hasTerminalOperateScope: canOperateTerminal,
  });
  const showFileTransfer = canShowFileTransferTool({
    connected,
    hasFilesystemReadScope: canReadFilesystem,
  });

  const openFileTransfer = () => {
    const target = resolveEnvironmentFileTransferTarget({
      environmentId: environment.environmentId,
      threads: readThreadShells(),
      draftEntries: Object.entries(useComposerDraftStore.getState().draftThreadsByThreadKey),
      projects: readProjects(),
    });

    if (target.kind === "server") {
      useRightPanelStore.getState().open(target.threadRef, "files");
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(target.threadRef),
      });
      return;
    }

    if (target.kind === "draft") {
      useRightPanelStore.getState().open(target.threadRef, "files");
      void navigate({
        to: "/draft/$draftId",
        params: buildDraftThreadRouteParams(target.draftId),
      });
      return;
    }

    if (target.kind === "project") {
      void handleNewThread(target.projectRef, { envMode: "local" }).then((created) => {
        if (!created) return;
        useRightPanelStore
          .getState()
          .open(scopeThreadRef(target.projectRef.environmentId, created.threadId), "files");
      });
      return;
    }

    toastManager.add({
      type: "info",
      title: gt`No project available on this environment`,
      description: gt`Add a project to ${environment.label} first to browse or upload files.`,
    });
  };

  return {
    showPortForward,
    showTerminal,
    showFileTransfer,
    portForwardsOpen,
    terminalOpen,
    openPortForwards: () => setPortForwardsOpen(true),
    setPortForwardsOpen,
    openTerminal: () => setTerminalOpen(true),
    setTerminalOpen,
    openFileTransfer,
  };
}

export function EnvironmentMoreToolsMenu({
  controller,
}: {
  readonly controller: EnvironmentMoreToolsController;
}) {
  if (
    !hasAnyEnvironmentTool({
      showPortForward: controller.showPortForward,
      showTerminal: controller.showTerminal,
      showFileTransfer: controller.showFileTransfer,
    })
  ) {
    return null;
  }

  return (
    <MenuSub>
      <MenuSubTrigger>
        <WrenchIcon />
        <T>More tools</T>
      </MenuSubTrigger>
      <MenuSubPopup>
        {controller.showTerminal ? (
          <MenuItem onClick={controller.openTerminal}>
            <TerminalIcon />
            <T>Terminal…</T>
          </MenuItem>
        ) : null}
        {controller.showFileTransfer ? (
          <MenuItem onClick={controller.openFileTransfer}>
            <FolderOpenIcon />
            <T>File transfer</T>
          </MenuItem>
        ) : null}
        {controller.showPortForward ? (
          <MenuItem onClick={controller.openPortForwards}>
            <CableIcon />
            <T>Port forwarding…</T>
          </MenuItem>
        ) : null}
      </MenuSubPopup>
    </MenuSub>
  );
}

export function EnvironmentMoreToolsDialogs({
  controller,
  environment,
}: {
  readonly controller: EnvironmentMoreToolsController;
  readonly environment: EnvironmentPresentation;
}) {
  return (
    <>
      <EnvironmentTerminalDialog
        open={controller.terminalOpen}
        onOpenChange={controller.setTerminalOpen}
        environmentId={environment.environmentId}
        environmentLabel={environment.label}
      />
      <EnvironmentPortForwardsDialog
        open={controller.portForwardsOpen}
        onOpenChange={controller.setPortForwardsOpen}
        environmentId={environment.environmentId}
        environmentLabel={environment.label}
      />
    </>
  );
}

function PortForwardRow({
  forward,
  stopping,
  onCopy,
  onOpenExternal,
  onStop,
}: {
  readonly forward: DesktopPortForward;
  readonly stopping: boolean;
  readonly onCopy: (forward: DesktopPortForward) => void;
  readonly onOpenExternal: (forward: DesktopPortForward) => void;
  readonly onStop: (remotePort: number) => void;
}) {
  const gt = useGT();
  const address = `localhost:${forward.localPort}`;
  return (
    <li className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/25 px-3 py-2">
      <div className="min-w-0">
        <div className="truncate font-mono text-xs font-medium text-foreground">{address}</div>
        <div className="text-xs text-muted-foreground">
          {gt`Remote port ${{ port: forward.remotePort }}`}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={gt`Open ${{ address }} in browser`}
              onClick={() => onOpenExternal(forward)}
            />
          }
          label={gt`Open in browser`}
        >
          <ExternalLinkIcon className="size-3.5" />
        </SharedTooltipTrigger>
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={gt`Copy ${{ address }}`}
              onClick={() => onCopy(forward)}
            />
          }
          label={gt`Copy address`}
        >
          <ClipboardCopyIcon className="size-3.5" />
        </SharedTooltipTrigger>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={stopping}
          aria-label={gt`Stop forwarding port ${{ port: forward.remotePort }}`}
          onClick={() => onStop(forward.remotePort)}
        >
          {stopping ? (
            <Spinner size="xs" />
          ) : (
            <SquareIcon aria-hidden className="size-3 fill-current" />
          )}
          <T>Stop</T>
        </Button>
      </div>
    </li>
  );
}

function EnvironmentPortForwardsBody({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const allForwards = usePortForwards();
  const forwards = selectPortForwardsForEnvironment(allForwards, environmentId);
  const [portInput, setPortInput] = useState("");
  const [adding, setAdding] = useState(false);
  const [stoppingPort, setStoppingPort] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const parsedPort = parsePortInput(portInput);

  const handleAdd = async () => {
    if (adding) return;
    if (parsedPort === null) {
      setErrorMessage(gt`Enter a port number between 1 and 65535.`);
      return;
    }
    if (findPortForward(allForwards, environmentId, parsedPort)) {
      setErrorMessage(gt`Port ${{ port: parsedPort }} is already forwarded.`);
      return;
    }
    setAdding(true);
    setErrorMessage(null);
    const outcome = await forwardPort(environmentId, parsedPort).then(
      (forward) => ({ ok: true as const, forward }),
      (error: unknown) => ({
        ok: false as const,
        message: thrownErrorMessage(error, messages) ?? gt`Could not forward port.`,
      }),
    );
    setAdding(false);
    if (!outcome.ok) {
      setErrorMessage(outcome.message);
      return;
    }
    setPortInput("");
    toastManager.add({
      type: "success",
      title: gt`Forwarded port ${{ port: parsedPort }}`,
      description: gt`Apps on this machine reach it at localhost:${{ port: outcome.forward.localPort }}.`,
    });
  };

  const handleStop = async (remotePort: number) => {
    if (stoppingPort !== null) return;
    setStoppingPort(remotePort);
    setErrorMessage(null);
    const outcome = await stopPortForward(environmentId, remotePort).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({
        ok: false as const,
        message: thrownErrorMessage(error, messages) ?? gt`Could not stop forwarding.`,
      }),
    );
    setStoppingPort(null);
    if (!outcome.ok) {
      setErrorMessage(outcome.message);
    }
  };

  const handleCopy = (forward: DesktopPortForward) => {
    const url = forwardedUrl(forward);
    void writeTextToClipboard(url).then(
      () =>
        toastManager.add({
          type: "success",
          title: gt`Address copied`,
          description: url,
        }),
      (error: unknown) =>
        toastManager.add({
          type: "error",
          title: gt`Could not copy address`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        }),
    );
  };

  const handleOpenExternal = (forward: DesktopPortForward) => {
    const api = readLocalApi();
    if (!api) return;
    void api.shell.openExternal(forwardedUrl(forward)).catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: gt`Could not open in browser`,
        description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
      }),
    );
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>
            Port forwarding · <Var>{environmentLabel}</Var>
          </T>
        </DialogTitle>
        <DialogDescription>
          <T>Forward ports from this environment to localhost on this machine.</T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-4">
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void handleAdd();
            }}
          >
            <Input
              type="text"
              inputMode="numeric"
              value={portInput}
              onChange={(event) => {
                setPortInput(event.target.value);
                if (errorMessage) setErrorMessage(null);
              }}
              placeholder={gt`Port (e.g. 3000)`}
              aria-label={gt`Remote port`}
              disabled={adding}
              autoFocus
            />
            <Button type="submit" disabled={adding || portInput.trim() === ""}>
              {adding ? <Spinner size="xs" /> : null}
              {adding ? gt`Forwarding…` : gt`Forward`}
            </Button>
          </form>
          {errorMessage ? (
            <p role="alert" className="text-xs text-destructive">
              {errorMessage}
            </p>
          ) : null}
          {forwards.length === 0 ? (
            <p className="py-2 text-sm text-muted-foreground">
              <T>No ports forwarded on this environment.</T>
            </p>
          ) : (
            <ul className="space-y-2">
              {forwards.map((forward) => (
                <PortForwardRow
                  key={forward.remotePort}
                  forward={forward}
                  stopping={stoppingPort === forward.remotePort}
                  onCopy={handleCopy}
                  onOpenExternal={handleOpenExternal}
                  onStop={(port) => void handleStop(port)}
                />
              ))}
            </ul>
          )}
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>
          <T>Close</T>
        </DialogClose>
      </DialogFooter>
    </>
  );
}

function EnvironmentPortForwardsDialog({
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
      <DialogPopup>
        {open ? (
          <EnvironmentPortForwardsBody
            environmentId={environmentId}
            environmentLabel={environmentLabel}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
