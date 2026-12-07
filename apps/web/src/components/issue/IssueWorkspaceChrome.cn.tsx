/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { issueTrackerKey } from "@t3tools/client-runtime/issue-list";
import { issueTrackerDetailText } from "@t3tools/client-runtime/state/issue-trackers";
import type { EnvironmentId, IssueTrackerSummary } from "@t3tools/contracts";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import type { MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";

import { issueTrackerPresentation } from "./issuePresentation";
import {
  extractIssuePriority,
  extractPriorityCounts,
  extractScopeCounts,
  extractStatusCounts,
  filterRowsByFacets,
  issuePriorityTone,
  issueStatusTone,
  partitionIssueGroups,
  readIssueViewMode,
  resolveEffectiveFacet,
  resolveEffectiveIssueScope,
  writeIssueViewMode,
  type IssueFacetCount,
  type IssueScopeCount,
  type IssueViewMode,
} from "./issueWorkspace.cn";

export interface IssueWorkspaceRowShape {
  readonly scope: string;
  readonly state: { readonly category: string; readonly name: string };
  readonly labels: ReadonlyArray<{ readonly name: string }>;
}

export interface IssueGroupView<Row extends IssueWorkspaceRowShape> {
  readonly tracker: IssueTrackerSummary;
  readonly rows: ReadonlyArray<Row>;
  readonly errors: ReadonlyArray<{
    readonly projectTitle: string;
    readonly message: string;
    readonly environmentId: EnvironmentId;
  }>;
  readonly more: ReadonlyArray<EnvironmentId>;
}

const VIEW_MODE_OPTIONS: ReadonlyArray<{ readonly value: IssueViewMode; readonly label: string }> =
  [
    { value: "workspace", label: "工作台" },
    { value: "native", label: "原生" },
  ];

export function useIssueWorkspaceState<
  Row extends IssueWorkspaceRowShape,
  Group extends IssueGroupView<Row>,
>(groups: ReadonlyArray<Group>) {
  const [viewMode, setViewModeState] = useState<IssueViewMode>(readIssueViewMode);
  const [activeScope, setActiveScope] = useState<string | null>(null);
  const [activeStatus, setActiveStatus] = useState<string | null>(null);
  const [activePriority, setActivePriority] = useState<string | null>(null);

  const setViewMode = (next: IssueViewMode) => {
    setViewModeState(next);
    writeIssueViewMode(next);
  };

  const { primaryGroups, foldedGroups } = partitionIssueGroups(groups);
  const allPrimaryRows = primaryGroups.flatMap((group) => group.rows);
  const scopeCounts = extractScopeCounts(allPrimaryRows);
  const effectiveScope =
    viewMode === "workspace" ? resolveEffectiveIssueScope(scopeCounts, activeScope) : null;
  const scopedRows =
    effectiveScope !== null
      ? filterRowsByFacets(allPrimaryRows, { scope: effectiveScope })
      : allPrimaryRows;
  const statusCounts = extractStatusCounts(scopedRows);
  const priorityCounts = extractPriorityCounts(scopedRows);
  const effectiveStatus =
    viewMode === "workspace" ? resolveEffectiveFacet(statusCounts, activeStatus) : null;
  const effectivePriority =
    viewMode === "workspace" ? resolveEffectiveFacet(priorityCounts, activePriority) : null;

  const hasWorkspaceFilter =
    viewMode === "workspace" &&
    (effectiveScope !== null || effectiveStatus !== null || effectivePriority !== null);
  const filteredGroups = hasWorkspaceFilter
    ? primaryGroups.map((group) => ({
        ...group,
        rows: filterRowsByFacets(group.rows, {
          scope: effectiveScope,
          status: effectiveStatus,
          priority: effectivePriority,
        }),
      }))
    : primaryGroups;
  const nonEmptyFilteredGroups = filteredGroups.filter((group) => group.rows.length > 0);
  const visibleGroups =
    hasWorkspaceFilter && nonEmptyFilteredGroups.length > 0
      ? nonEmptyFilteredGroups
      : filteredGroups;

  const containerProps =
    viewMode === "workspace"
      ? ({ "data-cn-issue-polish": "true", "data-cn-issue-workspace": "true" } as const)
      : ({ "data-cn-issue-polish": "true" } as const);

  const scopeBarProps = {
    visible: viewMode === "workspace",
    scopes: scopeCounts,
    activeScope: effectiveScope,
    onSelectScope: setActiveScope,
    statuses: statusCounts,
    activeStatus: effectiveStatus,
    onSelectStatus: setActiveStatus,
    priorities: priorityCounts,
    activePriority: effectivePriority,
    onSelectPriority: setActivePriority,
  };

  return {
    viewMode,
    setViewMode,
    activeScope: effectiveScope,
    setActiveScope,
    foldedGroups,
    scopeCounts,
    visibleGroups,
    containerProps,
    scopeBarProps,
  };
}

export function IssueViewModeToggle({
  value,
  onChange,
}: {
  readonly value: IssueViewMode;
  readonly onChange: (mode: IssueViewMode) => void;
}) {
  return (
    <div
      role="group"
      aria-label="视图模式"
      data-cn-issue-mode-toggle="true"
      className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-border/60 bg-input/40 p-1"
    >
      {VIEW_MODE_OPTIONS.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "inline-flex h-7 cursor-pointer items-center justify-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:h-6",
              active
                ? "bg-background text-foreground shadow-xs/10 dark:bg-input/72"
                : "text-muted-foreground hover:bg-background/55 hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export function IssueRowStatusPriorityBadges({
  state,
  labels,
}: {
  readonly state: { readonly category: string; readonly name: string };
  readonly labels: ReadonlyArray<{ readonly name: string }>;
}) {
  const statusName = state.name.trim();
  const statusTone = issueStatusTone(state);
  const priority = extractIssuePriority(labels);
  const priorityTone = priority ? issuePriorityTone(priority) : null;

  return (
    <>
      {statusName ? (
        <span data-cn-issue-pill="status" data-tone={statusTone}>
          {statusName}
        </span>
      ) : null}
      {priority && priorityTone ? (
        <span data-cn-issue-pill="priority" data-tone={priorityTone}>
          <span data-cn-issue-pill-dot="true" aria-hidden />
          {priority}
        </span>
      ) : null}
    </>
  );
}

export function IssueScopeTabsBar({
  scopes,
  activeScope,
  onSelectScope,
  statuses = [],
  activeStatus = null,
  onSelectStatus,
  priorities = [],
  activePriority = null,
  onSelectPriority,
  visible = true,
}: {
  readonly scopes: ReadonlyArray<IssueScopeCount>;
  readonly activeScope: string | null;
  readonly onSelectScope: (scope: string | null) => void;
  readonly statuses?: ReadonlyArray<IssueFacetCount>;
  readonly activeStatus?: string | null;
  readonly onSelectStatus?: (status: string | null) => void;
  readonly priorities?: ReadonlyArray<IssueFacetCount>;
  readonly activePriority?: string | null;
  readonly onSelectPriority?: (priority: string | null) => void;
  readonly visible?: boolean;
}) {
  const showScopes = scopes.length > 1;
  const showStatuses = statuses.length > 1 && onSelectStatus !== undefined;
  const showPriorities = priorities.length > 1 && onSelectPriority !== undefined;
  if (!visible || (!showScopes && !showStatuses && !showPriorities)) return null;

  const totalCount = scopes.reduce((sum, item) => sum + item.count, 0);

  return (
    <div data-cn-issue-workspace-facets="true">
      {showScopes ? (
        <div role="group" aria-label="按项目筛选" data-cn-issue-scope-bar="true">
          <button
            type="button"
            aria-pressed={activeScope === null}
            onClick={() => onSelectScope(null)}
            data-cn-issue-scope-tab="true"
            data-active={activeScope === null ? "true" : undefined}
          >
            <span>全部</span>
            <span data-cn-issue-scope-count="true">{totalCount}</span>
          </button>
          {scopes.map((item) => {
            const active = activeScope === item.scope;
            return (
              <button
                key={item.scope}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectScope(item.scope)}
                data-cn-issue-scope-tab="true"
                data-active={active ? "true" : undefined}
              >
                <span className="truncate">{item.scope}</span>
                <span data-cn-issue-scope-count="true">{item.count}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      {showStatuses || showPriorities ? (
        <div data-cn-issue-facet-row="true">
          {showStatuses ? (
            <div role="group" aria-label="按状态筛选" data-cn-issue-facet-group="true">
              <span data-cn-issue-facet-label="true">状态</span>
              {statuses.map((item) => {
                const active = activeStatus === item.value;
                const tone = item.tone ?? issueStatusTone({ category: "open", name: item.value });
                return (
                  <button
                    key={item.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onSelectStatus(active ? null : item.value)}
                    data-cn-issue-facet-chip="true"
                    data-tone={tone}
                    data-active={active ? "true" : undefined}
                  >
                    <span>{item.value}</span>
                    <span data-cn-issue-scope-count="true">{item.count}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
          {showPriorities ? (
            <div role="group" aria-label="按优先级筛选" data-cn-issue-facet-group="true">
              <span data-cn-issue-facet-label="true">优先级</span>
              {priorities.map((item) => {
                const active = activePriority === item.value;
                const tone = item.tone ?? issuePriorityTone(item.value);
                return (
                  <button
                    key={item.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onSelectPriority(active ? null : item.value)}
                    data-cn-issue-facet-chip="true"
                    data-tone={tone}
                    data-active={active ? "true" : undefined}
                  >
                    <span data-cn-issue-pill-dot="true" aria-hidden />
                    <span>{item.value}</span>
                    <span data-cn-issue-scope-count="true">{item.count}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function FoldedUnconfiguredTrackers<
  Row extends IssueWorkspaceRowShape,
  Group extends IssueGroupView<Row>,
>({
  groups,
  resolve,
}: {
  readonly groups: ReadonlyArray<Group>;
  readonly resolve: MessageResolver;
}) {
  const [expanded, setExpanded] = useState(false);

  if (groups.length === 0) return null;

  const providerNames = [
    ...new Set(groups.map((group) => issueTrackerPresentation(group.tracker.tracker).providerName)),
  ].join("、");

  return (
    <div data-cn-issue-folded="true">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
        data-cn-issue-folded-trigger="true"
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 transition-transform", expanded && "rotate-90")}
        />
        <span className="min-w-0 truncate">
          已折叠 {groups.length} 个未配置来源：{providerNames}
        </span>
      </button>
      {expanded ? (
        <div data-cn-issue-folded-details="true">
          {groups.map((group) => {
            const presentation = issueTrackerPresentation(group.tracker.tracker);
            const detailText =
              group.tracker.detail === null
                ? "此来源当前不可读取。"
                : issueTrackerDetailText(group.tracker.detail, resolve);
            return (
              <div key={issueTrackerKey(group.tracker)} data-cn-issue-folded-item="true">
                <div data-cn-issue-folded-title="true">
                  <presentation.Icon aria-hidden className="size-3.5 shrink-0" />
                  <span>{presentation.providerName}</span>
                  {presentation.providerName.toLowerCase() !== group.tracker.host ? (
                    <span className="text-muted-foreground">({group.tracker.host})</span>
                  ) : null}
                </div>
                <p data-cn-issue-folded-message="true">{detailText}</p>
                {group.errors.map((error) => (
                  <p
                    key={`${error.environmentId}:${error.projectTitle}`}
                    data-cn-issue-folded-error="true"
                  >
                    {error.projectTitle}: {error.message}
                  </p>
                ))}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
