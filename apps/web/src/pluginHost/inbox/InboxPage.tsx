/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useEffectEvent, useState, type ComponentProps } from "react";

import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { SidebarInset } from "~/components/ui/sidebar";
import { isElectron } from "~/env";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useProjects } from "~/state/entities";
import {
  readPrimaryEnvironmentId,
  useConnectedEnvironmentIds,
  useEnvironments,
  type EnvironmentPresentation,
} from "~/state/environments";

import { InboxTab as GtdInboxTab, WakeTab } from "../needsYou/NeedsYouGtdSections";
import {
  FOLLOW_RECOMMENDATION,
  formatWait,
  type NeedsYouEntry,
  type NeedsYouKind,
} from "../needsYou/needsYou.logic";
import { gtdSummary } from "../needsYou/needsYouGtd.logic";
import { useNeedsYou } from "../needsYou/useNeedsYou";
import { useNeedsYouActions } from "../needsYou/useNeedsYouActions";
import { useNeedsYouGtd } from "../needsYou/useNeedsYouGtd";
import { InboxThreadPane } from "./InboxThreadPane";
import {
  INBOX_KIND_LABELS,
  INBOX_TABS,
  INBOX_TAB_LABELS,
  filterInboxEntries,
  inboxShortcutAction,
  isEtechEntry,
  nextThreadIdAfterRemoval,
  resolveInboxGtdCwd,
  resolveSelectedThreadId,
  stepSelectedThreadId,
  type InboxTab,
} from "./inbox.logic";

const KIND_BADGE: Readonly<Record<NeedsYouKind, ComponentProps<typeof Badge>["variant"]>> = {
  reply: "info",
  question: "info",
  approval: "warning",
  request: "warning",
  failed: "error",
};

const KIND_DOT_CLASS: Readonly<Record<NeedsYouKind, string>> = {
  reply: "bg-info",
  question: "bg-info",
  approval: "bg-warning",
  request: "bg-warning",
  failed: "bg-destructive",
};

type Actions = ReturnType<typeof useNeedsYouActions>;

function InboxRow(props: {
  readonly entry: NeedsYouEntry;
  readonly selected: boolean;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly actions: Actions;
  readonly onSelect: () => void;
  readonly onRunAction: (entry: NeedsYouEntry, action: () => Promise<string | null>) => void;
}) {
  const { entry, selected, busy, error, actions } = props;
  // oxlint-disable-next-line react/purity -- the wait is as of this render
  const now = Date.now();
  const waited = formatWait(entry.thread.waitingSince, now);

  return (
    <li
      data-inbox-row={entry.thread.threadId}
      data-selected={selected ? "true" : undefined}
      className={cn(
        "border-b px-3 py-2.5 transition-colors last:border-b-0",
        selected ? "bg-accent/60" : "hover:bg-accent/30",
      )}
    >
      <button
        type="button"
        className="flex w-full cursor-pointer flex-col gap-1 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={props.onSelect}
      >
        <div className="flex items-center gap-2">
          <span
            aria-hidden
            className={cn("size-2 shrink-0 rounded-full", KIND_DOT_CLASS[entry.kind])}
          />
          <span className="min-w-0 flex-1 truncate font-medium text-foreground text-sm">
            {entry.thread.title}
          </span>
          <Badge size="sm" variant={KIND_BADGE[entry.kind]}>
            {INBOX_KIND_LABELS[entry.kind]}
          </Badge>
          {waited ? (
            <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{waited}</span>
          ) : null}
        </div>
        <p className="truncate pl-4 text-muted-foreground text-xs">{entry.text}</p>
      </button>
      {selected || error !== undefined ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-4">
          {entry.kind === "approval" ? (
            <>
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => props.onRunAction(entry, () => actions.decide(entry, "accept"))}
              >
                允许一次
              </Button>
              <Button
                size="xs"
                variant="ghost-destructive"
                disabled={busy}
                onClick={() => props.onRunAction(entry, () => actions.decide(entry, "decline"))}
              >
                拒绝
              </Button>
            </>
          ) : null}
          {entry.kind === "reply" ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() =>
                props.onRunAction(entry, () => actions.send(entry, FOLLOW_RECOMMENDATION))
              }
            >
              按推荐
            </Button>
          ) : null}
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={busy}
            onClick={() => props.onRunAction(entry, () => actions.settle(entry))}
          >
            收起
          </Button>
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={busy}
            onClick={() => props.onRunAction(entry, () => actions.snooze(entry))}
          >
            稍后
          </Button>
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => actions.open(entry.thread.threadId)}
          >
            全屏
          </Button>
          {error !== undefined ? (
            <span
              className="min-w-0 flex-1 truncate text-destructive-foreground text-xs"
              role="alert"
            >
              {error}
            </span>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function InboxWorkspace(props: {
  readonly environmentId: EnvironmentId;
  readonly connectedEnvironments: ReadonlyArray<EnvironmentPresentation>;
  readonly onSelectEnvironment: (environmentId: EnvironmentId) => void;
}) {
  const { environmentId, connectedEnvironments } = props;
  const entries = useNeedsYou(environmentId);
  const actions = useNeedsYouActions(environmentId);
  const projects = useProjects();
  const wide = useMediaQuery("md");

  const [tab, setTab] = useState<InboxTab>("all");
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [gtdPreviewThreadId, setGtdPreviewThreadId] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<"list" | "detail">("list");
  const [busyByThread, setBusyByThread] = useState<Readonly<Record<string, boolean>>>({});
  const [errorByThread, setErrorByThread] = useState<Readonly<Record<string, string>>>({});

  const gtdCwd = resolveInboxGtdCwd(projects, environmentId);
  const gtdState = useNeedsYouGtd(environmentId, gtdCwd, tab === "gtd");
  const gtd = gtdState.gtd !== null && gtdState.gtd.available ? gtdState.gtd : null;
  const gtdSummaryCounts = gtd === null ? null : gtdSummary(gtd);
  const gtdTotal =
    gtdSummaryCounts === null ? null : gtdSummaryCounts.wake + gtdSummaryCounts.inbox;

  const etechCount = entries.filter(isEtechEntry).length;
  const visibleEntries = filterInboxEntries(entries, tab);
  const activeEntryId = resolveSelectedThreadId(visibleEntries, selectedThreadId);
  const activeEntry =
    activeEntryId === null
      ? null
      : (visibleEntries.find((item) => item.thread.threadId === activeEntryId) ?? null);
  const previewThreadId = tab === "gtd" ? gtdPreviewThreadId : activeEntryId;
  const showMobileDetail = !wide && mobilePane === "detail" && previewThreadId !== null;
  const currentEnvLabel =
    connectedEnvironments.find((env) => env.environmentId === environmentId)?.label ??
    environmentId;

  const tabLabel = (id: InboxTab) => {
    if (id === "all") return `${INBOX_TAB_LABELS.all} (${entries.length})`;
    if (id === "etech") return `${INBOX_TAB_LABELS.etech} (${etechCount})`;
    return gtdTotal === null ? INBOX_TAB_LABELS.gtd : `${INBOX_TAB_LABELS.gtd} (${gtdTotal})`;
  };

  const runEntryAction = (entry: NeedsYouEntry, action: () => Promise<string | null>) => {
    const id = entry.thread.threadId;
    if (busyByThread[id]) return;
    const nextAfterRemoval = nextThreadIdAfterRemoval(visibleEntries, id);
    setBusyByThread((prev) => ({ ...prev, [id]: true }));
    setErrorByThread((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    void action().then((failure) => {
      setBusyByThread((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      if (failure !== null) {
        setErrorByThread((prev) => ({ ...prev, [id]: failure }));
        return;
      }
      if (nextAfterRemoval !== null) {
        setSelectedThreadId(nextAfterRemoval);
      }
    });
  };

  const onKeyDown = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (isCommandPaletteOpen() || tab === "gtd") return;
    const shortcut = inboxShortcutAction(event);
    if (shortcut === null || visibleEntries.length === 0) return;

    if (shortcut === "next" || shortcut === "prev") {
      event.preventDefault();
      const nextId = stepSelectedThreadId(
        visibleEntries,
        activeEntryId,
        shortcut === "next" ? 1 : -1,
      );
      if (nextId !== null) {
        setSelectedThreadId(nextId);
        document
          .querySelector<HTMLElement>(`[data-inbox-row="${CSS.escape(nextId)}"]`)
          ?.scrollIntoView({ block: "nearest" });
      }
      return;
    }

    if (activeEntry === null) return;
    if (shortcut === "open") {
      event.preventDefault();
      actions.open(activeEntry.thread.threadId);
      return;
    }
    if (shortcut === "snooze") {
      event.preventDefault();
      runEntryAction(activeEntry, () => actions.snooze(activeEntry));
      return;
    }
    if (shortcut === "settle") {
      event.preventDefault();
      runEntryAction(activeEntry, () => actions.settle(activeEntry));
      return;
    }
    if (shortcut === "primary") {
      if (activeEntry.kind === "reply") {
        event.preventDefault();
        runEntryAction(activeEntry, () => actions.send(activeEntry, FOLLOW_RECOMMENDATION));
      } else if (activeEntry.kind === "approval") {
        event.preventDefault();
        runEntryAction(activeEntry, () => actions.decide(activeEntry, "accept"));
      }
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to document keydown for inbox triage shortcuts
  useEffect(() => {
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <SidebarInset
      {...workspaceAreaProps("inbox", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 bg-background">
        <div
          className={cn(
            "min-h-0 w-full shrink-0 flex-col bg-background md:w-[400px] md:border-r lg:w-[440px]",
            showMobileDetail ? "hidden md:flex" : "flex",
          )}
        >
          <WorkspacePageHeader
            electron={isElectron}
            reserveNativeControls={!showMobileDetail}
            className="border-b bg-background md:pr-3"
          >
            <h1 className="truncate font-medium text-sm tracking-tight">分诊台</h1>
            <Badge size="sm" variant="secondary">
              {entries.length}
            </Badge>
            <div className="min-w-0 flex-1" />
            <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
              {connectedEnvironments.length > 1 ? (
                <Select
                  value={environmentId}
                  onValueChange={(value) => {
                    if (value !== null) props.onSelectEnvironment(EnvironmentId.make(value));
                  }}
                >
                  <SelectTrigger size="sm" aria-label="切换环境">
                    <SelectValue>{currentEnvLabel}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {connectedEnvironments.map((environment) => (
                      <SelectItem key={environment.environmentId} value={environment.environmentId}>
                        {environment.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              ) : null}
              {tab === "gtd" && gtdCwd !== null ? (
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label="刷新"
                  disabled={gtdState.loading}
                  onClick={gtdState.refresh}
                >
                  <RefreshIcon refreshing={gtdState.loading} />
                </Button>
              ) : null}
            </div>
          </WorkspacePageHeader>

          <div
            role="tablist"
            aria-label="分诊台分桶"
            className="flex shrink-0 items-center gap-1.5 border-b px-3 py-2"
          >
            {INBOX_TABS.map((id) => (
              <Button
                key={id}
                role="tab"
                aria-selected={tab === id}
                size="xs"
                variant={tab === id ? "secondary" : "ghost-muted"}
                onClick={() => setTab(id)}
              >
                {tabLabel(id)}
              </Button>
            ))}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto" role="tabpanel">
            {tab === "gtd" ? (
              gtdCwd === null ? (
                <p className="px-4 py-6 text-muted-foreground text-sm">
                  当前环境没有可用的项目目录
                </p>
              ) : gtd === null ? (
                <p className="px-4 py-6 text-muted-foreground text-sm">
                  {gtdState.loading ? "正在读取 GTD 摘要…" : "当前项目暂未提供 GTD 摘要"}
                </p>
              ) : (
                <div>
                  <WakeTab gtd={gtd} environmentId={environmentId} cwd={gtdCwd} />
                  <GtdInboxTab
                    gtd={gtd}
                    environmentId={environmentId}
                    cwd={gtdCwd}
                    openThread={(threadId) => {
                      setGtdPreviewThreadId(threadId);
                      setMobilePane("detail");
                    }}
                  />
                  {gtd.errors.length > 0 ? (
                    <p className="border-t px-3 py-1.5 text-muted-foreground text-xs">
                      部分来源读取失败：{gtd.errors.join("；")}
                    </p>
                  ) : null}
                </div>
              )
            ) : visibleEntries.length === 0 ? (
              <p className="px-4 py-6 text-muted-foreground text-sm">
                {entries.length === 0 ? "全部清空，没有等你定的事" : "当前分桶没有等你定的事"}
              </p>
            ) : (
              <ul>
                {visibleEntries.map((entry) => {
                  const id = entry.thread.threadId;
                  return (
                    <InboxRow
                      key={id}
                      entry={entry}
                      selected={id === activeEntryId}
                      busy={busyByThread[id] === true}
                      error={errorByThread[id]}
                      actions={actions}
                      onSelect={() => {
                        setSelectedThreadId(id);
                        setMobilePane("detail");
                      }}
                      onRunAction={runEntryAction}
                    />
                  );
                })}
              </ul>
            )}
          </div>

          <div className="hidden shrink-0 items-center border-t bg-muted/30 px-3 py-1.5 text-muted-foreground text-xs md:flex">
            J/K 切换 · 1 按推荐/允许 · H 稍后 · E 收起 · O 全屏
          </div>
        </div>

        <div
          className={cn("min-w-0 flex-1 flex-col", showMobileDetail ? "flex" : "hidden md:flex")}
        >
          <InboxThreadPane
            environmentId={environmentId}
            threadId={previewThreadId}
            title={tab === "gtd" ? null : (activeEntry?.thread.title ?? null)}
            emptyMessage={
              tab === "gtd" ? "从左侧选择一条来源线程进行预览" : "全部清空，没有等你定的事"
            }
            onOpenFull={actions.open}
            onBackToList={wide ? undefined : () => setMobilePane("list")}
          />
        </div>
      </div>
    </SidebarInset>
  );
}

/** Dual-pane triage workbench page (`/inbox`) grouping pending decisions into All / ETECH / GTD. */
export function InboxPage() {
  const { environments } = useEnvironments();
  const connectedIds = useConnectedEnvironmentIds();
  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | null>(() =>
    readPrimaryEnvironmentId(),
  );

  const connectedEnvironments = environments.filter((env) =>
    connectedIds.includes(env.environmentId),
  );
  const availableEnvironments =
    connectedEnvironments.length > 0 ? connectedEnvironments : environments;
  const primaryId = readPrimaryEnvironmentId();
  const activeEnvironmentId =
    (selectedEnvId !== null &&
    availableEnvironments.some((env) => env.environmentId === selectedEnvId)
      ? selectedEnvId
      : null) ??
    (primaryId !== null && availableEnvironments.some((env) => env.environmentId === primaryId)
      ? primaryId
      : null) ??
    availableEnvironments[0]?.environmentId ??
    null;

  if (activeEnvironmentId === null) {
    return (
      <SidebarInset
        {...workspaceAreaProps("inbox", 1)}
        className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
      >
        <WorkspacePageHeader electron={isElectron} className="border-b bg-background">
          <h1 className="truncate font-medium text-sm tracking-tight">分诊台</h1>
        </WorkspacePageHeader>
        <div className="topbar-scroll-fade min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer width="readable">
            <p className="text-muted-foreground text-sm">暂无已连接环境</p>
          </WorkspacePageContainer>
        </div>
      </SidebarInset>
    );
  }

  return (
    <InboxWorkspace
      key={activeEnvironmentId}
      environmentId={activeEnvironmentId}
      connectedEnvironments={availableEnvironments}
      onSelectEnvironment={setSelectedEnvId}
    />
  );
}
