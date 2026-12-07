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
  extractScopeCounts,
  filterRowsByScope,
  partitionIssueGroups,
  readIssueViewMode,
  resolveEffectiveIssueScope,
  writeIssueViewMode,
  type IssueScopeCount,
  type IssueViewMode,
} from "./issueWorkspace.cn";

export interface IssueGroupView<Row extends { readonly scope: string }> {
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
  Row extends { readonly scope: string },
  Group extends IssueGroupView<Row>,
>(groups: ReadonlyArray<Group>) {
  const [viewMode, setViewModeState] = useState<IssueViewMode>(readIssueViewMode);
  const [activeScope, setActiveScope] = useState<string | null>(null);

  const setViewMode = (next: IssueViewMode) => {
    setViewModeState(next);
    writeIssueViewMode(next);
  };

  const { primaryGroups, foldedGroups } = partitionIssueGroups(groups);
  const scopeCounts = extractScopeCounts(primaryGroups.flatMap((group) => group.rows));
  const effectiveScope =
    viewMode === "workspace" ? resolveEffectiveIssueScope(scopeCounts, activeScope) : null;
  const visibleGroups =
    viewMode === "workspace" && effectiveScope !== null
      ? primaryGroups
          .map((group) => ({ ...group, rows: filterRowsByScope(group.rows, effectiveScope) }))
          .filter((group) => group.rows.length > 0)
      : primaryGroups;

  const containerProps =
    viewMode === "workspace"
      ? ({ "data-cn-issue-polish": "true", "data-cn-issue-workspace": "true" } as const)
      : ({ "data-cn-issue-polish": "true" } as const);

  const scopeBarProps = {
    visible: viewMode === "workspace",
    scopes: scopeCounts,
    activeScope: effectiveScope,
    onSelectScope: setActiveScope,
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

export function IssueScopeTabsBar({
  scopes,
  activeScope,
  onSelectScope,
  visible = true,
}: {
  readonly scopes: ReadonlyArray<IssueScopeCount>;
  readonly activeScope: string | null;
  readonly onSelectScope: (scope: string | null) => void;
  readonly visible?: boolean;
}) {
  if (!visible || scopes.length <= 1) return null;

  const totalCount = scopes.reduce((sum, item) => sum + item.count, 0);

  return (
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
  );
}

export function FoldedUnconfiguredTrackers<
  Row extends { readonly scope: string },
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
