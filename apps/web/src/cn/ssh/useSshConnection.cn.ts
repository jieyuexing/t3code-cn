import { useGT } from "gt-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { DesktopDiscoveredSshHost } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { projectScriptTerminalInput } from "@t3tools/shared/projectScripts";

import { useThreadTerminalActions } from "~/components/terminal/useThreadTerminalActions";
import { useStableCallback } from "~/hooks/useStableCallback";
import { randomUUID } from "~/lib/utils";
import { useKnownTerminalSessions } from "~/state/terminalSessions";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "~/terminalUiStateStore";

import {
  isSshTerminalReusable,
  sshConnectCommand,
  sshSessionKey,
  sshTerminalState,
  type SshTerminalState,
} from "./ssh.logic";
import { EMPTY_SSH_THREAD_SESSIONS, useSshStore } from "./sshStore.cn";

export interface SshConnection {
  /** The host of the terminal that is active in the drawer; null when a plain terminal is active. */
  readonly alias: string | null;
  readonly terminalId: string | null;
  readonly state: SshTerminalState | null;
  readonly error: string | null;
  /** Resolves with a message when no terminal could be opened for the host. */
  readonly connect: (host: DesktopDiscoveredSshHost) => Promise<string | null>;
}

/**
 * One dedicated terminal per launch; ssh replaces its shell, so ending ssh ends the terminal.
 * The host shown follows the drawer's active terminal, and terminals are never closed here.
 */
export function useSshConnection(threadRef: ScopedThreadRef): SshConnection {
  const gt = useGT();
  const key = sshSessionKey(threadRef.environmentId, threadRef.threadId);
  const sessions = useSshStore((store) => store.sessionsByKey[key]) ?? EMPTY_SSH_THREAD_SESSIONS;
  const activeTerminalId = useTerminalUiStateStore(
    (state) =>
      selectThreadTerminalUiState(state.terminalUiStateByThreadKey, threadRef).activeTerminalId,
  );
  const knownSessions = useKnownTerminalSessions({
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
  });
  const terminalActions = useThreadTerminalActions(threadRef);

  const statusOf = (terminalId: string) =>
    knownSessions?.find((known) => known.target.terminalId === terminalId)?.state.status ?? null;

  const session = sessions[activeTerminalId] ?? null;

  const connect = async (host: DesktopDiscoveredSshHost): Promise<string | null> => {
    const command = sshConnectCommand(host);
    if (command === null) return gt`Use a host alias defined in your SSH config.`;
    const { alias } = host;
    const { setSession, settleSession, dropSessions } = useSshStore.getState();
    const terminalUi = useTerminalUiStateStore.getState();
    const openIds = new Set(
      selectThreadTerminalUiState(terminalUi.terminalUiStateByThreadKey, threadRef).terminalIds,
    );
    const recorded = Object.entries(useSshStore.getState().sessionsByKey[key] ?? {});

    const reusable = recorded.find(
      ([terminalId, existing]) =>
        existing.alias === alias &&
        openIds.has(terminalId) &&
        isSshTerminalReusable(existing.phase, statusOf(terminalId)),
    );
    if (reusable) {
      terminalUi.ensureTerminal(threadRef, reusable[0], { open: true });
      return null;
    }
    dropSessions(key, (terminalId) => openIds.has(terminalId));

    // 抽屉会回收 term-N。保留显示编号，为每次 SSH 启动绑定独立 ID，避免迟到的写入命中新终端。
    const allocatedId = terminalActions.allocateTerminalId();
    const launched = terminalActions.launchTerminal({
      terminalId: /^term-\d+$/.test(allocatedId) ? `${allocatedId}-${randomUUID()}` : allocatedId,
      place: (terminalId) => {
        terminalUi.ensureTerminal(threadRef, terminalId, { open: true });
        setSession(key, terminalId, { alias, phase: "launching", error: null });
      },
    });
    if (!launched)
      return gt`Could not open terminal: project and terminal permissions are required.`;
    const { terminalId } = launched;
    const fail = (error: string) => settleSession(key, terminalId, { phase: "failed", error });

    const opened = await launched.result;
    if (opened._tag === "Failure") {
      if (isAtomCommandInterrupted(opened)) {
        fail(gt`Connection interrupted.`);
        return null;
      }
      terminalUi.closeTerminal(threadRef, terminalId);
      dropSessions(key, (id) => id !== terminalId);
      return gt`Could not open terminal.`;
    }
    const stillOurs =
      useSshStore.getState().sessionsByKey[key]?.[terminalId]?.phase === "launching" &&
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        threadRef,
      ).terminalIds.includes(terminalId);
    if (!stillOurs) {
      fail(gt`The terminal is closed.`);
      return null;
    }
    const written = await terminalActions.writeToTerminal(
      terminalId,
      projectScriptTerminalInput(command),
      () => fail(gt`Terminal write denied.`),
    );
    if (written?._tag === "Success") {
      settleSession(key, terminalId, { phase: "ready", error: null });
    } else {
      fail(
        written !== null && isAtomCommandInterrupted(written)
          ? gt`Connection interrupted.`
          : gt`Could not start SSH.`,
      );
    }
    return null;
  };

  return {
    alias: session?.alias ?? null,
    terminalId: session === null ? null : activeTerminalId,
    state: session === null ? null : sshTerminalState(session.phase, statusOf(activeTerminalId)),
    error: session?.error ?? null,
    connect: useStableCallback(connect),
  };
}
