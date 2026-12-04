/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { ThreadId, type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import { ArrowLeftIcon, Maximize2Icon } from "lucide-react";

import ChatView from "~/components/ChatView";
import { BackgroundThreadContext } from "~/components/chat/backgroundThread";
import { Button } from "~/components/ui/button";
import { ComposerHandleContext } from "~/composerHandleContext";
import { isElectron } from "~/env";
import type { SideChatParentPanel } from "~/lib/sideChatPane";
import { cn } from "~/lib/utils";
import { useQuietThreadShell } from "~/state/entities";
import { useEnvironmentShellHasSnapshot } from "~/state/shell";

/** Right-hand live thread preview pane for the triage inbox, matching WorkflowThreadPane embedding. */
export function InboxThreadPane(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string | null;
  readonly title?: string | null;
  readonly emptyMessage?: string;
  readonly onOpenFull: (threadId: string) => void;
  readonly onBackToList?: (() => void) | undefined;
}) {
  if (props.threadId === null) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-background">
        <header
          className={cn(
            "flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 border-b bg-background px-4",
            isElectron && "drag-region wco:pr-(--workspace-native-controls-inset)",
          )}
        >
          {props.onBackToList ? (
            <div className="shrink-0 [-webkit-app-region:no-drag] md:hidden">
              <Button size="xs" variant="ghost" onClick={props.onBackToList}>
                <ArrowLeftIcon />
                返回列表
              </Button>
            </div>
          ) : null}
        </header>
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <p className="text-muted-foreground text-sm">
            {props.emptyMessage ?? "全部清空，没有等你定的事"}
          </p>
        </div>
      </div>
    );
  }

  return (
    <ConnectedInboxThreadPane
      environmentId={props.environmentId}
      threadId={props.threadId}
      title={props.title ?? null}
      onOpenFull={props.onOpenFull}
      onBackToList={props.onBackToList}
    />
  );
}

function ConnectedInboxThreadPane(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly title: string | null;
  readonly onOpenFull: (threadId: string) => void;
  readonly onBackToList: (() => void) | undefined;
}) {
  const threadRef: ScopedThreadRef = {
    environmentId: props.environmentId,
    threadId: ThreadId.make(props.threadId),
  };
  const shell = useQuietThreadShell(threadRef);
  const snapshotLoaded = useEnvironmentShellHasSnapshot(threadRef.environmentId);
  const title = shell?.title ?? props.title ?? props.threadId;
  const openFull = () => props.onOpenFull(props.threadId);
  const panel: SideChatParentPanel = {
    hostRef: threadRef,
    openToolDiff: openFull,
    runShellCommand: openFull,
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <header
        className={cn(
          "flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 border-b bg-background px-4",
          isElectron && "drag-region wco:pr-(--workspace-native-controls-inset)",
        )}
      >
        {props.onBackToList ? (
          <div className="shrink-0 [-webkit-app-region:no-drag] md:hidden">
            <Button size="xs" variant="ghost" onClick={props.onBackToList}>
              <ArrowLeftIcon />
              返回列表
            </Button>
          </div>
        ) : null}
        <h2 className="min-w-0 flex-1 truncate font-medium text-sm text-foreground">{title}</h2>
        <div className="shrink-0 [-webkit-app-region:no-drag]">
          <Button size="xs" variant="outline" onClick={openFull}>
            <Maximize2Icon />
            全屏打开
          </Button>
        </div>
      </header>
      {shell === null ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <p className="text-muted-foreground text-sm" role="status">
            {snapshotLoaded ? "该线程已不存在" : "正在加载线程…"}
          </p>
        </div>
      ) : (
        <div data-side-chat-pane className="flex min-h-0 flex-1 flex-col">
          <BackgroundThreadContext value>
            <ComposerHandleContext value={null}>
              <ChatView
                environmentId={threadRef.environmentId}
                threadId={threadRef.threadId}
                routeKind="server"
                embedded={panel}
              />
            </ComposerHandleContext>
          </BackgroundThreadContext>
        </div>
      )}
    </div>
  );
}
