export const ISSUE_VIEW_MODE_STORAGE_KEY = "t3code:cn:issue-view-mode";

export type IssueViewMode = "workspace" | "native";

export interface IssueScopeCount {
  readonly scope: string;
  readonly count: number;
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
