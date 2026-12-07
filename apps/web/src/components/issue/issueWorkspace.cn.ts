export const ISSUE_VIEW_MODE_STORAGE_KEY = "t3code:cn:issue-view-mode";

export type IssueViewMode = "workspace" | "native";

export interface IssueScopeCount {
  readonly scope: string;
  readonly count: number;
}

export interface IssueFacetCount {
  readonly value: string;
  readonly count: number;
  readonly tone?: IssueSemanticTone;
}

export type IssueSemanticTone = "danger" | "warning" | "success" | "info" | "neutral";

const PRIORITY_PREFIX = "priority:";
const PRIORITY_RANK: Readonly<Record<string, number>> = {
  blocker: 0,
  critical: 1,
  highest: 1,
  high: 2,
  major: 2,
  medium: 3,
  normal: 3,
  minor: 4,
  low: 4,
  trivial: 5,
  lowest: 5,
};

export function extractIssuePriority(
  labels: ReadonlyArray<{ readonly name: string }>,
): string | null {
  for (const label of labels) {
    if (label.name.toLowerCase().startsWith(PRIORITY_PREFIX)) {
      const value = label.name.slice(PRIORITY_PREFIX.length).trim();
      if (value.length > 0) return value;
    }
  }
  return null;
}

export function isPriorityLabelName(name: string): boolean {
  return name.toLowerCase().startsWith(PRIORITY_PREFIX);
}

export function nonPriorityLabels<T extends { readonly name: string }>(
  labels: ReadonlyArray<T>,
): ReadonlyArray<T> {
  return labels.filter((label) => !isPriorityLabelName(label.name));
}

export function issuePriorityTone(priority: string): IssueSemanticTone {
  const low = priority.trim().toLowerCase();
  if (low === "blocker" || low === "critical" || low === "highest") return "danger";
  if (low === "major" || low === "high") return "warning";
  if (low === "medium" || low === "normal") return "info";
  return "neutral";
}

export function issueStatusTone(state: {
  readonly category: string;
  readonly name: string;
}): IssueSemanticTone {
  const low = state.name.trim().toLowerCase();
  if (low === "reopened" || low === "blocked") return "warning";
  if (low === "in progress" || low === "in review") return "info";
  if (state.category === "closed" || low === "resolved" || low === "closed" || low === "done") {
    return "neutral";
  }
  return "success";
}

export function extractStatusCounts(
  rows: ReadonlyArray<{ readonly state: { readonly category: string; readonly name: string } }>,
): ReadonlyArray<IssueFacetCount> {
  const counts = new Map<string, { count: number; tone: IssueSemanticTone }>();
  for (const row of rows) {
    const name = row.state.name.trim();
    if (!name) continue;
    const existing = counts.get(name);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(name, { count: 1, tone: issueStatusTone(row.state) });
    }
  }
  return [...counts.entries()]
    .map(([value, entry]) => ({ value, count: entry.count, tone: entry.tone }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

export function extractPriorityCounts(
  rows: ReadonlyArray<{ readonly labels: ReadonlyArray<{ readonly name: string }> }>,
): ReadonlyArray<IssueFacetCount> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const priority = extractIssuePriority(row.labels);
    if (!priority) continue;
    counts.set(priority, (counts.get(priority) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count, tone: issuePriorityTone(value) }))
    .sort((a, b) => {
      const rankA = PRIORITY_RANK[a.value.toLowerCase()] ?? 99;
      const rankB = PRIORITY_RANK[b.value.toLowerCase()] ?? 99;
      return rankA - rankB || b.count - a.count || a.value.localeCompare(b.value);
    });
}

export function resolveEffectiveFacet(
  facets: ReadonlyArray<IssueFacetCount>,
  active: string | null,
): string | null {
  if (active === null || facets.length <= 1) return null;
  return facets.some((item) => item.value === active) ? active : null;
}

export function filterRowsByFacets<
  T extends {
    readonly scope: string;
    readonly state: { readonly name: string };
    readonly labels: ReadonlyArray<{ readonly name: string }>;
  },
>(
  rows: ReadonlyArray<T>,
  filters: {
    readonly scope?: string | null;
    readonly status?: string | null;
    readonly priority?: string | null;
  },
): ReadonlyArray<T> {
  return rows.filter((row) => {
    if (filters.scope && row.scope !== filters.scope) return false;
    if (filters.status && row.state.name.trim() !== filters.status) return false;
    if (filters.priority && extractIssuePriority(row.labels) !== filters.priority) return false;
    return true;
  });
}

export interface IssueGroupPartitionable {
  readonly tracker: {
    readonly configured: boolean;
  };
  readonly rows: ReadonlyArray<unknown>;
}

export function readIssueViewMode(): IssueViewMode {
  if (typeof window === "undefined") return "workspace";
  try {
    const raw = window.localStorage.getItem(ISSUE_VIEW_MODE_STORAGE_KEY);
    return raw === "native" ? "native" : "workspace";
  } catch {
    return "workspace";
  }
}

export function writeIssueViewMode(mode: IssueViewMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ISSUE_VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota or private-browsing access errors.
  }
}

export function shouldShowGroupEnvironmentLabel(
  rows: ReadonlyArray<{ readonly environmentId: string }>,
): boolean {
  if (rows.length <= 1) return false;
  const first = rows[0]?.environmentId;
  for (let index = 1; index < rows.length; index += 1) {
    if (rows[index]?.environmentId !== first) return true;
  }
  return false;
}

export function partitionIssueGroups<T extends IssueGroupPartitionable>(
  groups: ReadonlyArray<T>,
): {
  readonly primaryGroups: ReadonlyArray<T>;
  readonly foldedGroups: ReadonlyArray<T>;
} {
  const hasConfigured = groups.some((group) => group.tracker.configured);
  if (!hasConfigured) {
    return { primaryGroups: groups, foldedGroups: [] };
  }
  const primaryGroups: T[] = [];
  const foldedGroups: T[] = [];
  for (const group of groups) {
    if (!group.tracker.configured && group.rows.length === 0) {
      foldedGroups.push(group);
    } else {
      primaryGroups.push(group);
    }
  }
  return { primaryGroups, foldedGroups };
}

export function extractScopeCounts(
  rows: ReadonlyArray<{ readonly scope: string }>,
): ReadonlyArray<IssueScopeCount> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const scope = row.scope.trim();
    if (scope.length === 0) continue;
    counts.set(scope, (counts.get(scope) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([scope, count]) => ({ scope, count }))
    .sort((a, b) => b.count - a.count || a.scope.localeCompare(b.scope));
}

export function filterRowsByScope<T extends { readonly scope: string }>(
  rows: ReadonlyArray<T>,
  activeScope: string | null | undefined,
): ReadonlyArray<T> {
  if (!activeScope) return rows;
  return rows.filter((row) => row.scope === activeScope);
}

export function resolveEffectiveIssueScope(
  scopeCounts: ReadonlyArray<IssueScopeCount>,
  activeScope: string | null,
): string | null {
  if (activeScope === null || scopeCounts.length <= 1) return null;
  return scopeCounts.some((item) => item.scope === activeScope) ? activeScope : null;
}
