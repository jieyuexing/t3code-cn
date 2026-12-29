import { mSource } from "gt-react";
import type { IssueComment, IssueListResult } from "@t3tools/contracts/issue";
import { describe, expect, it } from "vite-plus/test";

import {
  commentSnippet,
  formatCommentAge,
  jiraListReport,
  jiraReadKey,
  latestComment,
  nextToRead,
} from "./jiraFeed.logic";

const comment = (id: string, createdAt: string, body: string, login = "alice"): IssueComment =>
  ({ id, author: { login, name: null, avatarUrl: null }, body, createdAt, url: null }) as never;

describe("jiraFeed.logic", () => {
  it("takes the newest comment whatever the order", () => {
    const latest = latestComment([
      comment("0", "unknown", "missing date"),
      comment("2", "2026-01-03T00:00:00.000Z", "newest", "bob"),
      comment("1", "2026-01-01T00:00:00.000Z", "oldest"),
    ]);
    expect(latest).toMatchObject({ author: "bob", snippet: "newest" });
    expect(latestComment([])).toBeNull();
  });

  it("flattens markdown into one short line", () => {
    expect(
      commentSnippet("## 标题\n\n看 [链接](http://x.test) 与 `code`\n```\nblock\n```\n结束"),
    ).toBe("标题 看 链接 与 code 结束");
    expect(commentSnippet("file_01.js")).toBe("file_01.js");
    const long = commentSnippet("字".repeat(200));
    expect(Array.from(long)).toHaveLength(91);
    expect(long.endsWith("…")).toBe(true);
  });

  it("formats age in Chinese", () => {
    const now = Date.parse("2026-01-10T00:00:00.000Z");
    expect(formatCommentAge("2026-01-09T23:59:50.000Z", now, mSource)).toBe("Just now");
    expect(formatCommentAge("2026-01-09T22:00:00.000Z", now, mSource)).toBe("2 hours ago");
    expect(formatCommentAge("2025-01-11T00:00:00.000Z", now, mSource)).toBe("12 months ago");
    expect(formatCommentAge("2026-01-07T00:00:00.000Z", now, mSource)).toBe("3 days ago");
  });

  it("schedules unread rows only, within free slots", () => {
    const rows = ["a", "b", "c", "d"].map((key) => ({ key }));
    const reads = { a: { status: "done", latest: null } } as const;
    expect(nextToRead(rows, reads, new Set(["b"]), 2).map((row) => row.key)).toEqual(["c", "d"]);
    expect(nextToRead(rows, reads, new Set(), 0)).toEqual([]);
  });

  it("a changed updatedAt gives a new read key", () => {
    expect(jiraReadKey("e", "k", "1")).not.toBe(jiraReadKey("e", "k", "2"));
  });

  describe("jiraListReport", () => {
    const tracker = { tracker: "jira", host: "h", projectCount: 1, configured: true, detail: null };
    const jiraScope = { projectId: "p1", tracker: "jira", scope: "A" };
    const result = (parts: object) =>
      ({
        viewers: {},
        trackers: [tracker],
        entries: [],
        errors: [],
        nextCursors: {},
        ...parts,
      }) as never as IssueListResult;
    const failure = (projectId: string, message: string) => ({
      projectId,
      projectTitle: "T",
      message,
    });

    it("is silent only when Jira answered and nothing is assigned", () => {
      expect(jiraListReport(result({ scopes: [jiraScope] }))).toEqual({
        problem: null,
        failures: [],
      });
    });

    it("reports Jira's own failure instead of an empty list", () => {
      const report = jiraListReport(
        result({ scopes: [jiraScope], errors: [failure("p1", "401"), failure("p1", "401")] }),
      );
      expect(report.problem).toEqual({ kind: "failed", messages: ["401"] });
    });

    it("ignores another tracker's failure, but falls back to all errors when scopes are unknown", () => {
      const other = { projectId: "p2", tracker: "github", scope: "o/r" };
      const errors = [failure("p2", "limit")];
      expect(jiraListReport(result({ scopes: [jiraScope, other], errors })).problem).toBeNull();
      expect(jiraListReport(result({ errors })).problem?.kind).toBe("failed");
    });

    it("tells an unconfigured or missing Jira from an empty one", () => {
      const down = { ...tracker, configured: false, detail: "no login" };
      expect(jiraListReport(result({ trackers: [down], scopes: [jiraScope] })).problem).toEqual({
        kind: "unconfigured",
        messages: ["no login"],
      });
      expect(jiraListReport(result({ trackers: [] })).problem?.kind).toBe("absent");
    });

    it("keeps Jira's failures as a partial notice once tickets are shown", () => {
      const entries = [{ tracker: "jira" }];
      const report = jiraListReport(
        result({ entries, scopes: [jiraScope], errors: [failure("p1", "slow")] }),
      );
      expect(report).toEqual({ problem: null, failures: ["slow"] });
    });
  });
});
