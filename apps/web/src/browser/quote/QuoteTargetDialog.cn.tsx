/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import {
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRouter } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { ChevronDown, ChevronRight, Plus, Search } from "lucide-react";
import { useId, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { toastManager } from "~/components/ui/toast";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { cn } from "~/lib/utils";
import { useProjects, useThreadShell, useVisibleThreadShells } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";

import {
  buildQuoteTargetGroups,
  deliverQuoteToThread,
  type QuoteTargetThread,
} from "./quoteDelivery.cn";
import type { ExtractedPageQuote } from "./types.cn";

function ThreadRowButton(props: {
  readonly item: QuoteTargetThread;
  readonly onSelect: (item: QuoteTargetThread) => void;
}) {
  const { item } = props;
  const messages = useMessages();
  const relativeTime = formatRelativeTimeLabel(item.sortTimestamp, messages);
  return (
    <button
      type="button"
      data-quote-target-thread={item.threadRef.threadId}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors",
        "hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
      )}
      onClick={() => props.onSelect(item)}
    >
      <span
        aria-hidden
        className={cn(
          "size-2 shrink-0 rounded-full",
          item.statusPill?.dotClass ?? "bg-muted-foreground/45",
          item.statusPill?.pulse && "motion-safe:animate-status-pulse",
        )}
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-sm font-medium text-foreground">{item.title}</span>
          {item.deferredReason === "snoozed" ? (
            <Badge variant="outline" className="shrink-0">
              稍后处理
            </Badge>
          ) : item.deferredReason === "settled" ? (
            <Badge variant="outline" className="shrink-0">
              已处理
            </Badge>
          ) : null}
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate">{item.projectName}</span>
          {relativeTime ? <span className="shrink-0 tabular-nums">{relativeTime}</span> : null}
        </div>
      </div>
    </button>
  );
}

export function QuoteTargetDialog(props: {
  readonly quote: ExtractedPageQuote;
  readonly currentThreadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const { quote, currentThreadRef } = props;
  const router = useRouter();
  const searchId = useId();
  const switchId = useId();
  const shells = useVisibleThreadShells();
  const projects = useProjects();
  const currentShell = useThreadShell(currentThreadRef);
  const { defaultProjectRef, handleNewThread } = useHandleNewThread();

  const [query, setQuery] = useState("");
  const [showDeferred, setShowDeferred] = useState(false);
  const [switchAfterDeliver, setSwitchAfterDeliver] = useState(true);
  const [creating, setCreating] = useState(false);
  const [pickedProjectKey, setPickedProjectKey] = useState<string | null>(null);

  const liveProjects = projects.filter((project) => project.archivedAt == null);
  const preferredProjectRef =
    currentShell &&
    liveProjects.some(
      (project) =>
        project.environmentId === currentShell.environmentId &&
        project.id === currentShell.projectId,
    )
      ? scopeProjectRef(currentShell.environmentId, currentShell.projectId)
      : (defaultProjectRef ??
        (liveProjects[0]
          ? scopeProjectRef(liveProjects[0].environmentId, liveProjects[0].id)
          : null));

  const selectedProjectKey =
    pickedProjectKey &&
    liveProjects.some(
      (project) =>
        scopedProjectKey(scopeProjectRef(project.environmentId, project.id)) === pickedProjectKey,
    )
      ? pickedProjectKey
      : preferredProjectRef
        ? scopedProjectKey(preferredProjectRef)
        : null;

  const selectedProject =
    liveProjects.find(
      (project) =>
        scopedProjectKey(scopeProjectRef(project.environmentId, project.id)) === selectedProjectKey,
    ) ?? null;

  const groups = buildQuoteTargetGroups({
    shells,
    projects: liveProjects,
    currentThreadRef,
    query,
  });

  const hasQuery = query.trim().length > 0;
  const deferredExpanded = hasQuery || showDeferred;
  const hasAnyThreads = groups.active.length > 0 || groups.deferred.length > 0;

  const navigateToThread = (threadRef: ScopedThreadRef) => {
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });
  };

  const handleSelectThread = (target: QuoteTargetThread) => {
    try {
      deliverQuoteToThread(target.threadRef, quote);
      props.onClose();
      if (switchAfterDeliver) {
        navigateToThread(target.threadRef);
        toastManager.add({
          type: "success",
          title: "已引用并切到目标会话",
          description: target.title,
        });
      } else {
        toastManager.add({
          type: "success",
          title: `已引用到「${target.title}」`,
          description: quote.title,
          actionProps: {
            children: "前往该会话",
            onClick: () => navigateToThread(target.threadRef),
          },
        });
      }
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "引文投递失败",
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const handleCreateNewThread = async () => {
    if (!selectedProject || creating) return;
    setCreating(true);
    try {
      const projectRef = scopeProjectRef(selectedProject.environmentId, selectedProject.id);
      const created = await handleNewThread(projectRef);
      if (!created) {
        setCreating(false);
        toastManager.add({
          type: "error",
          title: "未能创建新会话草稿",
        });
        return;
      }
      const session = useComposerDraftStore.getState().getDraftSession(created.draftId);
      const targetRef = session
        ? scopeThreadRef(session.environmentId, session.threadId)
        : scopeThreadRef(projectRef.environmentId, created.threadId);
      deliverQuoteToThread(targetRef, quote, { draftId: created.draftId });
      setCreating(false);
      props.onClose();
      toastManager.add({
        type: "success",
        title: "已引用到新会话草稿",
        description: quote.title,
      });
    } catch (error) {
      setCreating(false);
      toastManager.add({
        type: "error",
        title: "新建会话并引用失败",
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>发送网页引文到会话</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            <div
              data-quote-preview
              className="rounded-lg border border-border/70 bg-muted/35 p-3 text-xs"
            >
              <div className="mb-1 flex flex-wrap items-center gap-1.5">
                <Badge variant="secondary">{quote.source}</Badge>
                {quote.notice ? <Badge variant="outline">{quote.notice}</Badge> : null}
              </div>
              <p className="truncate font-medium text-sm text-foreground">{quote.title}</p>
              <p className="truncate text-muted-foreground">{quote.url}</p>
              <p className="mt-1.5 line-clamp-3 whitespace-pre-wrap text-muted-foreground">
                {quote.text}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex min-w-44 flex-1 items-center gap-2">
                <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <Input
                  id={searchId}
                  aria-label="搜索目标会话"
                  placeholder="按标题或项目名过滤…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  autoFocus
                />
              </div>

              {liveProjects.length > 1 && selectedProjectKey ? (
                <Select
                  value={selectedProjectKey}
                  onValueChange={(value) => value && setPickedProjectKey(value)}
                >
                  <SelectTrigger aria-label="新建会话所属项目" className="max-w-36 shrink-0">
                    <SelectValue>
                      {(value: string | null) =>
                        liveProjects.find(
                          (project) =>
                            scopedProjectKey(scopeProjectRef(project.environmentId, project.id)) ===
                            value,
                        )?.title ?? "选择项目"
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {liveProjects.map((project) => {
                      const key = scopedProjectKey(
                        scopeProjectRef(project.environmentId, project.id),
                      );
                      return (
                        <SelectItem key={key} value={key}>
                          {project.title}
                        </SelectItem>
                      );
                    })}
                  </SelectPopup>
                </Select>
              ) : null}

              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={creating || selectedProject === null}
                onClick={() => void handleCreateNewThread()}
              >
                <Plus className="size-3.5" />
                新建会话
              </Button>
            </div>

            <div className="max-h-72 space-y-2 overflow-y-auto pr-0.5" data-quote-target-list>
              {!hasAnyThreads ? (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  {hasQuery
                    ? "没有匹配的已有会话，可点击「新建会话」创建草稿并引用。"
                    : "暂无其他已有会话，可点击「新建会话」创建草稿并引用。"}
                </p>
              ) : null}

              {groups.active.length > 0 ? (
                <div className="space-y-0.5" data-quote-active-group>
                  {groups.active.map((item) => (
                    <ThreadRowButton
                      key={`${item.threadRef.environmentId}:${item.threadRef.threadId}`}
                      item={item}
                      onSelect={handleSelectThread}
                    />
                  ))}
                </div>
              ) : null}

              {groups.deferred.length > 0 ? (
                <div className="border-t border-border/60 pt-1.5" data-quote-deferred-group>
                  <button
                    type="button"
                    aria-expanded={deferredExpanded}
                    className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                    onClick={() => setShowDeferred((prev) => !prev)}
                  >
                    {deferredExpanded ? (
                      <ChevronDown className="size-3.5 shrink-0" />
                    ) : (
                      <ChevronRight className="size-3.5 shrink-0" />
                    )}
                    <span>已处理 / 稍后处理（{groups.deferred.length}）</span>
                  </button>
                  {deferredExpanded ? (
                    <div className="mt-0.5 space-y-0.5">
                      {groups.deferred.map((item) => (
                        <ThreadRowButton
                          key={`${item.threadRef.environmentId}:${item.threadRef.threadId}`}
                          item={item}
                          onSelect={handleSelectThread}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </DialogPanel>
        <DialogFooter variant="bare" className="items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <Checkbox
              id={switchId}
              checked={switchAfterDeliver}
              onCheckedChange={(checked) => setSwitchAfterDeliver(checked === true)}
            />
            <Label htmlFor={switchId} className="cursor-pointer">
              <span className="text-xs text-muted-foreground">投递后切到目标会话</span>
            </Label>
          </div>
          <Button type="button" variant="outline" onClick={props.onClose}>
            取消
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
