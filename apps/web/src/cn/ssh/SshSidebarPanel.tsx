/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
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

const STATE_LABEL: Record<SshTerminalState, string> = {
  starting: "启动中",
  running: "终端运行中",
  ended: "已结束",
};

/** SSH goes through the local terminal, so it needs the desktop shell, the local environment and a POSIX shell. */
function useSshAvailability(threadRef: ScopedThreadRef | null): string | null {
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const canOperate = useEnvironmentScope(
    threadRef?.environmentId ?? null,
    AuthTerminalOperateScope,
  );
  const canRead = useEnvironmentScope(threadRef?.environmentId ?? null, AuthTerminalReadScope);
  if (typeof window === "undefined" || window.desktopBridge === undefined) {
    return "远程终端只在桌面端可用。";
  }
  if (isWindowsPlatform(navigator.platform)) return "暂不支持在 Windows 上使用远程终端。";
  if (threadRef === null) return "先选择一个会话，再使用远程终端。";
  if (threadRef.environmentId !== localEnvironmentId) {
    return "当前会话不在本机环境，远程终端不可用。";
  }
  if (!canOperate || !canRead) return "需要终端的读取和操作权限。";
  return null;
}

export function SshSidebarPanel({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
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
                aria-label="返回会话列表"
                className="size-7 shrink-0"
                onClick={() => setOpen(false)}
              />
            }
            label="返回会话列表"
          >
            <SquareTerminalIcon />
          </SharedTooltipTrigger>
          <span className="min-w-0 flex-1 truncate px-1 text-sm font-medium text-sidebar-foreground">
            远程终端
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
          placeholder="搜索主机"
          aria-label="搜索主机"
          className="min-w-0 flex-1"
        />
      </div>
      <div className="flex max-h-56 min-h-0 flex-col overflow-y-auto" role="list" aria-label="主机">
        {loading ? (
          <div className="flex h-7 items-center gap-1.5 px-2 text-xs text-sidebar-muted-foreground">
            <Spinner size="xs" tone="muted" />
            <span>读取主机</span>
          </div>
        ) : null}
        {hosts.error !== null && hosts.data === null ? (
          <p className="px-2 py-1.5 text-xs text-destructive-foreground">{hosts.error}</p>
        ) : null}
        {!loading && hosts.error === null && visibleHosts.length === 0 ? (
          <p className="px-2 py-1.5 text-xs text-sidebar-muted-foreground">
            {query.trim() ? "没有匹配的主机" : "未发现 SSH 主机"}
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
                    {STATE_LABEL[connection.state]}
                  </span>
                ) : null}
              </button>
              <button
                type="button"
                aria-label={starred ? `取消收藏 ${host.alias}` : `收藏 ${host.alias}`}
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
              ? `正在启动 ${connection.alias} 的 SSH 终端，请在终端中确认主机指纹并登录。`
              : connection.state === "running"
                ? `${connection.alias} 的终端运行中，登录请在终端里完成。`
                : (connection.error ?? `${connection.alias} 的 SSH 终端已结束，点击主机重新连接。`)}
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
