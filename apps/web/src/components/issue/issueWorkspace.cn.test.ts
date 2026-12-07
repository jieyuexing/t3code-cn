import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  ISSUE_VIEW_MODE_STORAGE_KEY,
  extractScopeCounts,
  filterRowsByScope,
  partitionIssueGroups,
  readIssueViewMode,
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
      { id: "1", scope: "GWH" },
      { id: "2", scope: "GSCATS" },
      { id: "3", scope: "GWH" },
      { id: "4", scope: "OSN" },
      { id: "5", scope: "GWH" },
      { id: "6", scope: "NSNET" },
      { id: "7", scope: "GSCATS" },
    ];

    it("counts scopes sorted by count descending then alphabetically", () => {
      expect(extractScopeCounts(rows)).toEqual([
        { scope: "GWH", count: 3 },
        { scope: "GSCATS", count: 2 },
        { scope: "NSNET", count: 1 },
        { scope: "OSN", count: 1 },
      ]);
    });

    it("filters rows by active scope and returns all when null or empty", () => {
      expect(filterRowsByScope(rows, null)).toEqual(rows);
      expect(filterRowsByScope(rows, undefined)).toEqual(rows);
      expect(filterRowsByScope(rows, "")).toEqual(rows);
      expect(filterRowsByScope(rows, "GSCATS").map((row) => row.id)).toEqual(["2", "7"]);
    });

    it("resolves effective scope safely against available scopes", () => {
      const counts = extractScopeCounts(rows);
      expect(resolveEffectiveIssueScope(counts, "GWH")).toBe("GWH");
      expect(resolveEffectiveIssueScope(counts, "MISSING")).toBeNull();
      expect(resolveEffectiveIssueScope([{ scope: "GWH", count: 3 }], "GWH")).toBeNull();
    });
  });
});
