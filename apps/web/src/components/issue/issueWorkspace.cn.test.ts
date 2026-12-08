import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  ISSUE_VIEW_MODE_STORAGE_KEY,
  extractIssuePriority,
  extractPriorityCounts,
  extractScopeCounts,
  extractStatusCounts,
  filterRowsByFacets,
  filterRowsByScope,
  isPriorityLabelName,
  issuePriorityTone,
  issueStatusTone,
  nonPriorityLabels,
  partitionIssueGroups,
  readIssueViewMode,
  resolveEffectiveFacet,
  resolveEffectiveIssueScope,
  shouldShowGroupEnvironmentLabel,
  writeIssueViewMode,
} from "./issueWorkspace.cn";

describe("issueWorkspace.cn", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("view mode storage", () => {
    it("defaults to workspace when window is unavailable", () => {
      vi.stubGlobal("window", undefined);
      expect(readIssueViewMode()).toBe("workspace");
      expect(() => writeIssueViewMode("native")).not.toThrow();
    });

    it("persists and reads workspace/native modes safely", () => {
      const store = new Map<string, string>();
      vi.stubGlobal("window", {
        localStorage: {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, value: string) => {
            store.set(key, value);
          },
        },
      });

      expect(readIssueViewMode()).toBe("workspace");
      writeIssueViewMode("native");
      expect(store.get(ISSUE_VIEW_MODE_STORAGE_KEY)).toBe("native");
      expect(readIssueViewMode()).toBe("native");

      store.set(ISSUE_VIEW_MODE_STORAGE_KEY, "unexpected");
      expect(readIssueViewMode()).toBe("workspace");

      writeIssueViewMode("workspace");
      expect(readIssueViewMode()).toBe("workspace");
    });

    it("falls back safely when localStorage throws", () => {
      vi.stubGlobal("window", {
        localStorage: {
          getItem: () => {
            throw new Error("denied");
          },
          setItem: () => {
            throw new Error("denied");
          },
        },
      });

      expect(readIssueViewMode()).toBe("workspace");
      expect(() => writeIssueViewMode("native")).not.toThrow();
    });
  });

  describe("shouldShowGroupEnvironmentLabel", () => {
    it("returns false for empty or single-environment rows", () => {
      expect(shouldShowGroupEnvironmentLabel([])).toBe(false);
      expect(shouldShowGroupEnvironmentLabel([{ environmentId: "env-1" }])).toBe(false);
      expect(
        shouldShowGroupEnvironmentLabel([
          { environmentId: "env-1" },
          { environmentId: "env-1" },
          { environmentId: "env-1" },
        ]),
      ).toBe(false);
    });

    it("returns true when rows span multiple environments", () => {
      expect(
        shouldShowGroupEnvironmentLabel([{ environmentId: "env-1" }, { environmentId: "env-2" }]),
      ).toBe(true);
    });
  });

  describe("partitionIssueGroups", () => {
    it("folds unconfigured empty groups when at least one configured tracker exists", () => {
      const jira = { tracker: { configured: true, name: "jira" }, rows: [{ id: 1 }] };
      const github = { tracker: { configured: false, name: "github" }, rows: [] };
      const unconfiguredWithRows = {
        tracker: { configured: false, name: "gitlab" },
        rows: [{ id: 2 }],
      };

      const result = partitionIssueGroups([github, jira, unconfiguredWithRows]);
      expect(result.primaryGroups).toEqual([jira, unconfiguredWithRows]);
      expect(result.foldedGroups).toEqual([github]);
    });

    it("keeps all groups in primaryGroups when no tracker is configured", () => {
      const github = { tracker: { configured: false, name: "github" }, rows: [] };
      const jira = { tracker: { configured: false, name: "jira" }, rows: [] };

      const result = partitionIssueGroups([github, jira]);
      expect(result.primaryGroups).toEqual([github, jira]);
      expect(result.foldedGroups).toEqual([]);
    });
  });

  describe("extractScopeCounts and filterRowsByScope", () => {
    const rows = [
      { id: "1", scope: "ALPHA" },
      { id: "2", scope: "BETA" },
      { id: "3", scope: "ALPHA" },
      { id: "4", scope: "OMEGA" },
      { id: "5", scope: "ALPHA" },
      { id: "6", scope: "GAMMA" },
      { id: "7", scope: "BETA" },
    ];

    it("counts scopes sorted by count descending then alphabetically", () => {
      expect(extractScopeCounts(rows)).toEqual([
        { scope: "ALPHA", count: 3 },
        { scope: "BETA", count: 2 },
        { scope: "GAMMA", count: 1 },
        { scope: "OMEGA", count: 1 },
      ]);
    });

    it("filters rows by active scope and returns all when null or empty", () => {
      expect(filterRowsByScope(rows, null)).toEqual(rows);
      expect(filterRowsByScope(rows, undefined)).toEqual(rows);
      expect(filterRowsByScope(rows, "")).toEqual(rows);
      expect(filterRowsByScope(rows, "BETA").map((row) => row.id)).toEqual(["2", "7"]);
    });

    it("resolves effective scope safely against available scopes", () => {
      const counts = extractScopeCounts(rows);
      expect(resolveEffectiveIssueScope(counts, "ALPHA")).toBe("ALPHA");
      expect(resolveEffectiveIssueScope(counts, "MISSING")).toBeNull();
      expect(resolveEffectiveIssueScope([{ scope: "ALPHA", count: 3 }], "ALPHA")).toBeNull();
    });
  });

  describe("status and priority extraction, tones, and multi-facet filtering", () => {
    const rows = [
      {
        id: "1",
        scope: "ALPHA",
        state: { category: "open", name: "Open" },
        labels: [{ name: "type:Sub-task" }, { name: "priority:Major" }],
      },
      {
        id: "2",
        scope: "ALPHA",
        state: { category: "open", name: "Reopened" },
        labels: [{ name: "priority:Critical" }, { name: "type:Bug" }],
      },
      {
        id: "3",
        scope: "BETA",
        state: { category: "closed", name: "完了" },
        labels: [{ name: "priority:Minor" }],
      },
      {
        id: "4",
        scope: "ALPHA",
        state: { category: "open", name: "Open" },
        labels: [{ name: "priority:Blocker" }],
      },
      {
        id: "5",
        scope: "BETA",
        state: { category: "closed", name: "Resolved" },
        labels: [{ name: "type:Task" }],
      },
    ];

    it("extracts and strips priority:* labels case-insensitively", () => {
      expect(extractIssuePriority([{ name: "type:Bug" }, { name: "Priority:Critical" }])).toBe(
        "Critical",
      );
      expect(extractIssuePriority([{ name: "priority:  " }])).toBeNull();
      expect(isPriorityLabelName("PRIORITY:Major")).toBe(true);
      expect(isPriorityLabelName("type:Bug")).toBe(false);
      expect(nonPriorityLabels(rows[0]!.labels)).toEqual([{ name: "type:Sub-task" }]);
    });

    it("maps status and priority tones consistently", () => {
      expect(issuePriorityTone("Blocker")).toBe("danger");
      expect(issuePriorityTone("Critical")).toBe("danger");
      expect(issuePriorityTone("Major")).toBe("warning");
      expect(issuePriorityTone("Medium")).toBe("info");
      expect(issuePriorityTone("Minor")).toBe("neutral");

      expect(issueStatusTone({ category: "open", name: "Open" })).toBe("success");
      expect(issueStatusTone({ category: "open", name: "Reopened" })).toBe("warning");
      expect(issueStatusTone({ category: "open", name: "In Progress" })).toBe("info");
      expect(issueStatusTone({ category: "closed", name: "Resolved" })).toBe("neutral");
      expect(issueStatusTone({ category: "closed", name: "完了" })).toBe("neutral");
    });

    it("counts statuses with tone and sorts priorities by severity rank", () => {
      expect(extractStatusCounts(rows)).toEqual([
        { value: "Open", count: 2, tone: "success" },
        { value: "Reopened", count: 1, tone: "warning" },
        { value: "Resolved", count: 1, tone: "neutral" },
        { value: "完了", count: 1, tone: "neutral" },
      ]);

      expect(extractPriorityCounts(rows)).toEqual([
        { value: "Blocker", count: 1, tone: "danger" },
        { value: "Critical", count: 1, tone: "danger" },
        { value: "Major", count: 1, tone: "warning" },
        { value: "Minor", count: 1, tone: "neutral" },
      ]);
    });

    it("resolves effective facet and combines scope, status, and priority filters", () => {
      const statuses = extractStatusCounts(rows);
      expect(resolveEffectiveFacet(statuses, "Reopened")).toBe("Reopened");
      expect(resolveEffectiveFacet(statuses, "Unknown")).toBeNull();
      expect(resolveEffectiveFacet([{ value: "Open", count: 2 }], "Open")).toBeNull();

      expect(
        filterRowsByFacets(rows, { scope: "ALPHA", status: "Open", priority: "Major" }).map(
          (r) => r.id,
        ),
      ).toEqual(["1"]);
      expect(
        filterRowsByFacets(rows, { scope: "ALPHA", status: "Reopened" }).map((r) => r.id),
      ).toEqual(["2"]);
      expect(filterRowsByFacets(rows, { status: "Reopened", priority: "Minor" })).toEqual([]);
    });
  });
});
