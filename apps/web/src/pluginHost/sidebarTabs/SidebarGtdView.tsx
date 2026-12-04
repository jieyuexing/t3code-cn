/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";

import { Button } from "~/components/ui/button";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { useProjects } from "~/state/entities";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "~/state/environments";

import { InboxTab, WakeTab } from "./SidebarGtdSections";
import { gtdSummary } from "./sidebarGtd.logic";
import { resolveSidebarGtdCwd } from "./sidebarTabs.logic";
import { useSidebarGtd } from "./useSidebarGtd";

export interface SidebarGtdViewProps {
  readonly onOpenThread: (threadRef: ScopedThreadRef) => void;
}

function SidebarGtdBody(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly onOpenThread: (threadRef: ScopedThreadRef) => void;
}) {
  const { environmentId, cwd, onOpenThread } = props;
  const gtdState = useSidebarGtd(environmentId, cwd, cwd !== null);
  const gtd = gtdState.gtd !== null && gtdState.gtd.available ? gtdState.gtd : null;
  const summary = gtd === null ? null : gtdSummary(gtd);

  return (
    <div data-sidebar-gtd className="flex min-w-0 w-full flex-col overflow-x-hidden">
      <div className="flex min-w-0 items-center justify-between gap-2 border-b border-sidebar-border/60 px-2 pb-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="font-medium text-sidebar-foreground text-xs">GTD</span>
          {summary === null ? null : (
            <span className="truncate text-sidebar-muted-foreground text-2xs tabular-nums">
              到期 {summary.wake} · 收件 {summary.inbox}
            </span>
          )}
        </div>
        {cwd !== null ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="刷新 GTD"
            disabled={gtdState.loading}
            onClick={gtdState.refresh}
          >
            <RefreshIcon refreshing={gtdState.loading} />
          </Button>
        ) : null}
      </div>

      {cwd === null ? (
        <p className="px-2 py-4 text-sidebar-muted-foreground text-xs">
          当前环境没有可用的项目目录
        </p>
      ) : gtd === null ? (
        <p className="px-2 py-4 text-sidebar-muted-foreground text-xs">
          {gtdState.loading ? "正在读取 GTD 摘要…" : "当前项目暂未提供 GTD 摘要"}
        </p>
      ) : (
        <div className="flex min-w-0 flex-col">
          <WakeTab gtd={gtd} environmentId={environmentId} cwd={cwd} />
          <InboxTab
            gtd={gtd}
            environmentId={environmentId}
            cwd={cwd}
            openThread={(threadId) =>
              onOpenThread(scopeThreadRef(environmentId, ThreadId.make(threadId)))
            }
          />
          {gtd.errors.length > 0 ? (
            <p className="border-t border-sidebar-border/60 px-2 py-1.5 text-sidebar-muted-foreground text-xs">
              部分来源读取失败：{gtd.errors.join("；")}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

export function SidebarGtdView(props: SidebarGtdViewProps) {
  const projects = useProjects();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const environmentId =
    primaryEnvironmentId ?? connectedEnvironmentIds[0] ?? projects[0]?.environmentId ?? null;

  if (environmentId === null) {
    return <p className="px-2 py-4 text-sidebar-muted-foreground text-xs">暂无已连接环境</p>;
  }

  return (
    <SidebarGtdBody
      environmentId={environmentId}
      cwd={resolveSidebarGtdCwd(projects, environmentId)}
      onOpenThread={props.onOpenThread}
    />
  );
}
