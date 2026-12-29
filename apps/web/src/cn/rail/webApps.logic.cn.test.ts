import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { describe, expect, it } from "vite-plus/test";

import { reorderPinnedBookmarks, type BrowserBookmark } from "~/browser/bookmarks/bookmarkLogic.cn";

import {
  jiraHostsOf,
  listTabOwners,
  listWebApps,
  moveWebApp,
  resolveWebAppTabs,
  type WebAppClaim,
} from "./webApps.logic.cn";

const bookmark = (id: string, url: string, extra: Partial<BrowserBookmark> = {}) => ({
  id,
  title: id,
  url,
  hosts: [new URL(url).hostname],
  pinToSidebar: true,
  ...extra,
});

const work = bookmark("work", "https://mail.example.test/", { profileId: "work" });
const home = bookmark("home", "https://mail.example.test/");
const docs = bookmark("docs", "https://docs.example.test/a");
const wiki = bookmark("wiki", "https://docs.example.test/b");
const loose = bookmark("loose", "https://loose.example.test/", { pinToSidebar: false });

const JIRA_ON = { available: true, pinned: true, before: null };
const keys = (apps: ReturnType<typeof listWebApps>) => apps.map((app) => app.key);

function preview(
  tabs: Record<string, string | { url: string; profileId?: string; hidden?: boolean }>,
) {
  const sessions = Object.fromEntries(
    Object.entries(tabs).map(([tabId, value]) => {
      const tab = typeof value === "string" ? { url: value } : value;
      return [
        tabId,
        {
          tabId,
          runtime: tab.hidden ? "server" : "desktop",
          ...(tab.hidden ? { reveal: false } : {}),
          ...(tab.profileId ? { profileId: tab.profileId } : {}),
          navStatus: tab.url ? { _tag: "Success", url: tab.url, title: tabId } : { _tag: "Idle" },
        } as PreviewSessionSnapshot,
      ];
    }),
  );
  return { sessions, desktopByTabId: {}, activeTabId: null, closingTabIds: new Set<string>() };
}

const claim = (appKey: string, tabId: string, url = "", profileId = ""): WebAppClaim => ({
  threadKey: "env:thread",
  appKey,
  tabId,
  url,
  profileId,
});

const resolve = (
  bookmarks: ReadonlyArray<BrowserBookmark>,
  tabs: Parameters<typeof preview>[0],
  claims: ReadonlyArray<WebAppClaim> = [],
  jiraHosts: ReadonlyArray<string> = ["jira.example.test"],
) =>
  Object.fromEntries(
    resolveWebAppTabs({
      apps: listTabOwners(bookmarks),
      preview: preview(tabs),
      claims,
      threadKey: "env:thread",
      defaultProfileId: "default",
      jiraHosts,
    }),
  );

describe("web app list", () => {
  it("shows pinned bookmarks in order, with Jira where it was placed", () => {
    expect(keys(listWebApps([home, loose, docs], JIRA_ON))).toEqual([
      "site:home",
      "site:docs",
      "jira",
    ]);
    expect(keys(listWebApps([home, docs], { ...JIRA_ON, before: "site:docs" }))).toEqual([
      "site:home",
      "jira",
      "site:docs",
    ]);
    expect(keys(listWebApps([home], { ...JIRA_ON, before: "site:gone" }))).toEqual([
      "site:home",
      "jira",
    ]);
    // Unpinning the site Jira stood before leaves Jira where it was.
    const unpinnedDocs = { ...docs, pinToSidebar: false };
    expect(
      keys(listWebApps([home, unpinnedDocs, wiki], { ...JIRA_ON, before: "site:docs" })),
    ).toEqual(["site:home", "jira", "site:wiki"]);
    expect(keys(listWebApps([home], { ...JIRA_ON, pinned: false }))).toEqual(["site:home"]);
    expect(keys(listWebApps([home], { ...JIRA_ON, available: false }))).toEqual(["site:home"]);
  });

  it("drags sites and Jira without moving unpinned bookmarks", () => {
    const apps = listWebApps([home, loose, docs], JIRA_ON);
    expect(moveWebApp(apps, "jira", "site:home")).toEqual({
      bookmarkIds: null,
      jiraBefore: "site:home",
    });
    const moved = moveWebApp(apps, "site:docs", "site:home");
    expect(moved).toEqual({ bookmarkIds: ["docs", "home"], jiraBefore: null });
    expect(reorderPinnedBookmarks([home, loose, docs], moved!.bookmarkIds!)).toEqual([
      docs,
      loose,
      home,
    ]);
    expect(moveWebApp(apps, "site:home", "site:home")).toBeNull();
  });
});

describe("web app tabs", () => {
  it("keeps accounts and pages of one site in their own tabs", () => {
    expect(
      resolve([home, work], {
        a: { url: "https://mail.example.test/", profileId: "work" },
        b: { url: "https://mail.example.test/", profileId: "default" },
      }),
    ).toEqual({ "site:home": "b", "site:work": "a" });
    expect(resolve([docs, wiki], { b: "https://docs.example.test/b" })).toEqual({
      "site:wiki": "b",
    });
    expect(
      resolve([docs, wiki], {
        x: "https://docs.example.test/other",
      }),
    ).toEqual({});
  });

  it("keeps an unpinned bookmark's claimed tab out of another app's reach", () => {
    const unpinned = { ...docs, pinToSidebar: false };
    const claims = [claim("site:docs", "a", docs.url, "default")];
    expect(resolve([unpinned, wiki], { a: wiki.url }, claims)).toEqual({ "site:docs": "a" });
    expect(resolve([loose], { l: loose.url })).toEqual({});
  });

  it("never adopts an unrelated or background tab", () => {
    expect(
      resolve([home], {
        other: "https://pages.example.test/",
        agent: { url: "https://mail.example.test/", hidden: true },
        jiraLike: "https://jira.example.test/browse/DEMO-1",
      }),
    ).toEqual({});
  });

  it("returns to a claimed site tab wherever it went, until the bookmark changes", () => {
    const tabs = { a: "https://login.example.test/sso" };
    expect(resolve([home], tabs, [claim("site:home", "a", home.url, "default")])).toEqual({
      "site:home": "a",
    });
    expect(
      resolve([home], tabs, [claim("site:home", "a", "https://old.example.test/", "default")]),
    ).toEqual({});
  });

  it("holds Jira's claimed tab while blank or on Jira, and lets go once it shows another site", () => {
    const claims = [claim("jira", "j")];
    expect(resolve([home], { j: "" }, claims)).toEqual({ jira: "j" });
    expect(resolve([], { j: "https://jira.example.test/browse/DEMO-1" }, claims)).toEqual({
      jira: "j",
    });
    expect(resolve([], { j: "https://pages.example.test/" }, claims)).toEqual({});
    // Before any issue was read, no site is known to be Jira.
    expect(resolve([], { j: "" }, claims, [])).toEqual({ jira: "j" });
    expect(resolve([], { j: "https://pages.example.test/" }, claims, [])).toEqual({});
    expect(resolve([], { j: "file:///tmp/a.html" }, claims)).toEqual({});
  });

  it("collects Jira's hosts from both the tracker and the issue address", () => {
    expect(
      jiraHostsOf([{ host: "jira.example.test", url: "https://bridge.example.test/i/1" }]),
    ).toEqual(["jira.example.test", "bridge.example.test"]);
  });
});
