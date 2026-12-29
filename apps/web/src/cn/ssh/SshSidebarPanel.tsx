import { useMessages, type Msg, msg, useGT, T } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { AuthTerminalOperateScope, AuthTerminalReadScope } from "@t3tools/contracts/auth";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { SearchIcon, SquareTerminalIcon, StarIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { SidebarGroup, SidebarInput, SidebarMenuButton } from "~/components/ui/sidebar";
import { Spinner } from "~/components/ui/spinner";
import { cn, isWindowsPlatform } from "~/lib/utils";
import { desktopSshHostsStateAtom, filterDiscoveredSshHosts } from "~/state/desktopSshHosts";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";

import { SshFileTree } from "./SshFileTree";
import { arrangeSshHosts, sshSessionKey, type SshTerminalState } from "./ssh.logic";
import { useSshStore } from "./sshStore.cn";
import { useSshConnection } from "./useSshConnection.cn";

const STATE_LABEL: Record<SshTerminalState, string | Msg> = {
  starting: msg({ context: "SSH terminal status" })`Starting`,
  running: msg("Terminal running"),
  ended: msg({ context: "SSH terminal status" })`Ended`,
};

/** SSH goes through the local terminal, so it needs the desktop shell, the local environment and a POSIX shell. */
function useSshAvailability(threadRef: ScopedThreadRef | null): string | null {
  const gt = useGT();
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const canOperate = useEnvironmentScope(
    threadRef?.environmentId ?? null,
    AuthTerminalOperateScope,
  );
  const canRead = useEnvironmentScope(threadRef?.environmentId ?? null, AuthTerminalReadScope);
  if (typeof window === "undefined" || window.desktopBridge === undefined) {
    return gt`Remote terminal is available on desktop only.`;
  }
  if (isWindowsPlatform(navigator.platform)) return gt`Remote terminal is unavailable on Windows.`;
  if (threadRef === null) return gt`Select a thread to use the remote terminal.`;
  if (threadRef.environmentId !== localEnvironmentId) {
    return gt`This thread is in a remote environment. Remote terminal is unavailable.`;
  }
  if (!canOperate || !canRead) return gt`Terminal read and operate permissions are required.`;
  return null;
}

export function SshSidebarPanel({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const setOpen = useSshStore((store) => store.setOpen);
  const unavailable = useSshAvailability(threadRef);
  return (
    <SidebarGroup>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex h-8 items-center gap-1">
          <SharedTooltipTrigger
            render={
              <SidebarMenuButton
                size="icon"
                type="button"
                isActive
                aria-label={gt`Back to threads`}
                className="size-7 shrink-0"
                onClick={() => setOpen(false)}
              />
            }
            label={gt`Back to threads`}
          >
            <SquareTerminalIcon />
          </SharedTooltipTrigger>
          <span className="min-w-0 flex-1 truncate px-1 text-sm font-medium text-sidebar-foreground">
            <T>Remote terminal</T>
          </span>
        </div>
        {unavailable !== null || threadRef === null ? (
          <p className="px-2 py-1.5 text-xs text-sidebar-muted-foreground" role="status">
            {unavailable}
          </p>
        ) : (
          <SshHostBrowser
            key={sshSessionKey(threadRef.environmentId, threadRef.threadId)}
            threadRef={threadRef}
          />
        )}
      </div>
    </SidebarGroup>
  );
}

function SshHostBrowser({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const resolve = useMessages();
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const favorites = useSshStore((store) => store.favorites);
  const toggleFavorite = useSshStore((store) => store.toggleFavorite);
  const hosts = useEnvironmentQuery(desktopSshHostsStateAtom);
  const refreshHosts = hosts.refresh;
  const connection = useSshConnection(threadRef);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- rereads desktop SSH config through the bridge each time the panel is shown
  useEffect(() => {
    refreshHosts();
  }, [refreshHosts]);

  const visibleHosts = arrangeSshHosts(
    filterDiscoveredSshHosts(hosts.data ?? [], query),
    favorites,
  );
  const loading = hosts.isPending && hosts.data === null;

  return (
    <>
      <div className="flex h-8 items-center gap-2 rounded-md px-2 text-sm text-sidebar-muted-foreground hover:bg-sidebar-row-hover focus-within:bg-sidebar-row-hover focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">
        <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
        <SidebarInput
          nativeInput
          type="search"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder={gt`Search hosts`}
          aria-label={gt`Search hosts`}
          className="min-w-0 flex-1"
        />
      </div>
      <div
        className="flex max-h-56 min-h-0 flex-col overflow-y-auto"
        role="list"
        aria-label={gt`Hosts`}
      >
        {loading ? (
          <div className="flex h-7 items-center gap-1.5 px-2 text-xs text-sidebar-muted-foreground">
            <Spinner size="xs" tone="muted" />
            <span>
              <T>Loading hosts</T>
            </span>
          </div>
        ) : null}
        {hosts.error !== null && hosts.data === null ? (
          <p className="px-2 py-1.5 text-xs text-destructive-foreground">{hosts.error}</p>
        ) : null}
        {!loading && hosts.error === null && visibleHosts.length === 0 ? (
          <p className="px-2 py-1.5 text-xs text-sidebar-muted-foreground">
            {query.trim() ? gt`No matching hosts` : gt`No SSH hosts found`}
          </p>
        ) : null}
        {visibleHosts.map((host) => {
          const selected = connection.alias === host.alias;
          const starred = favorites.includes(host.alias);
          return (
            <div
              key={host.alias}
              role="listitem"
              className={cn(
                "group/host flex h-8 min-w-0 items-center rounded-md text-sm text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                selected && "bg-sidebar-row-active text-sidebar-foreground",
              )}
            >
              <button
                type="button"
                aria-current={selected ? "true" : undefined}
                className="flex h-full min-w-0 flex-1 items-center gap-2 ps-2 text-start"
                onClick={() => {
                  setNotice(null);
                  void connection.connect(host).then(setNotice);
                }}
              >
                <span className="min-w-0 truncate font-medium">{host.alias}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-sidebar-muted-foreground">
                  {host.hostname}
                </span>
                {selected && connection.state !== null ? (
                  <span
                    className={cn(
                      "shrink-0 text-2xs",
                      connection.state === "running" && "text-success",
                      connection.state === "starting" && "text-warning",
                    )}
                  >
                    {resolve(STATE_LABEL[connection.state])}
                  </span>
                ) : null}
              </button>
              <button
                type="button"
                aria-label={
                  starred ? gt`Unstar ${{ alias: host.alias }}` : gt`Star ${{ alias: host.alias }}`
                }
                aria-pressed={starred}
                className={cn(
                  "me-1.5 shrink-0 rounded-sm p-0.5 hover:text-sidebar-foreground focus-visible:opacity-100",
                  starred ? "text-warning" : "opacity-0 group-hover/host:opacity-100",
                )}
                onClick={() => toggleFavorite(host.alias)}
              >
                <StarIcon className={cn("size-3.5", starred && "fill-current")} />
              </button>
            </div>
          );
        })}
      </div>
      {notice !== null ? (
        <p className="px-2 py-1.5 text-xs text-destructive-foreground" role="alert">
          {notice}
        </p>
      ) : null}
      {connection.alias !== null && connection.state !== null ? (
        <div className="mt-1 flex min-w-0 flex-col border-t border-sidebar-border pt-1">
          <p className="px-2 py-1.5 text-xs text-sidebar-muted-foreground" role="status">
            {connection.state === "starting"
              ? gt`Starting SSH for ${{ alias: connection.alias }}. Check the host fingerprint and sign in in the terminal.`
              : connection.state === "running"
                ? gt`The terminal for ${{ alias: connection.alias }} is running. Sign in in the terminal.`
                : (connection.error ??
                  gt`The SSH terminal for ${{ alias: connection.alias }} ended. Click the host to reconnect.`)}
          </p>
          {connection.state === "running" ? (
            <SshFileTree
              key={JSON.stringify([
                threadRef.environmentId,
                threadRef.threadId,
                connection.alias,
                connection.terminalId,
              ])}
              environmentId={threadRef.environmentId}
              alias={connection.alias}
            />
          ) : null}
        </div>
      ) : null}
    </>
  );
}
