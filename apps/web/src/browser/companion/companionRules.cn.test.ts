import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { deriveDefaultPattern, findMatchingRule, matchCompanionUrl } from "./companionRules.cn";
import type { CompanionRule } from "./types.cn";

function rule(id: string, urlPattern: string, autoOpen = true): CompanionRule {
  return {
    id,
    title: id,
    urlPattern,
    autoOpen,
    target: { kind: "plugin-view", pluginId: "demo.tracker", viewId: id },
  };
}

describe("matchCompanionUrl", () => {
  it("matches wildcard patterns against the whole address", () => {
    const pattern = "https://*.example.com/sites/*";
    expect(matchCompanionUrl("https://team.example.com/sites/a/b?x=1", pattern)).toBe(true);
    expect(matchCompanionUrl("https://example.com/sites/a", pattern)).toBe(false);
    expect(matchCompanionUrl("http://team.example.com/sites/a", pattern)).toBe(false);
    expect(matchCompanionUrl("https://team.example.com/other/a", pattern)).toBe(false);
  });

  it("matches a wildcard pattern without a scheme on any scheme", () => {
    expect(matchCompanionUrl("https://x.test/My-Tracker/1", "*tracker*")).toBe(true);
    expect(matchCompanionUrl("http://x.test/my-tracker/1", "*tracker*")).toBe(true);
    expect(matchCompanionUrl("https://x.test/other", "*tracker*")).toBe(false);
    expect(matchCompanionUrl("https://a.example.com/x", "*.example.com/*")).toBe(true);
  });

  it("matches a domain or path prefix at a path boundary", () => {
    expect(matchCompanionUrl("https://example.com/tracker", "example.com/tracker")).toBe(true);
    expect(matchCompanionUrl("https://example.com/tracker/1", "example.com/tracker")).toBe(true);
    expect(matchCompanionUrl("https://example.com/tracker?a=1", "example.com/tracker")).toBe(true);
    expect(matchCompanionUrl("https://example.com/tracker#top", "example.com/tracker")).toBe(true);
    expect(matchCompanionUrl("https://example.com/trackers", "example.com/tracker")).toBe(false);
    expect(matchCompanionUrl("https://sub.example.com/tracker", "example.com/tracker")).toBe(false);
    expect(matchCompanionUrl("https://example.com:8080/a", "example.com")).toBe(false);
    expect(matchCompanionUrl("https://example.com:8080/a", "example.com:8080")).toBe(true);
    expect(matchCompanionUrl("https://example.com/tracker/1", "example.com/tracker/")).toBe(true);
  });

  it("keeps the scheme of a pattern that names one", () => {
    expect(matchCompanionUrl("https://example.com/a/b", "https://example.com/a")).toBe(true);
    expect(matchCompanionUrl("http://example.com/a/b", "https://example.com/a")).toBe(false);
  });

  it("ignores case in both the address and the pattern", () => {
    expect(matchCompanionUrl("HTTPS://Example.COM/Tracker/1", "EXAMPLE.com/TRACKER")).toBe(true);
  });

  it("treats regular expression characters in a pattern literally", () => {
    expect(matchCompanionUrl("https://example.com/a+b(1)x", "https://example.com/a+b(1)*")).toBe(
      true,
    );
    expect(matchCompanionUrl("https://exampleXcom/x", "example.com/*")).toBe(false);
    expect(matchCompanionUrl("https://example.com/aab", "example.com/a+b*")).toBe(false);
    expect(matchCompanionUrl("https://example.com/a", "[*")).toBe(false);
    expect(matchCompanionUrl("https://example.com/a", "(*")).toBe(false);
  });

  it("never matches or throws on an empty or invalid address or pattern", () => {
    for (const url of [
      "",
      "   ",
      "not a url",
      "ftp://example.com/a",
      "file:///tmp/a",
      "about:blank",
    ]) {
      expect(matchCompanionUrl(url, "*")).toBe(false);
    }
    expect(matchCompanionUrl("https://example.com/a", "")).toBe(false);
    expect(matchCompanionUrl("https://example.com/a", "   ")).toBe(false);
    expect(matchCompanionUrl("https://example.com/a", "*".repeat(5000))).toBe(false);
    expect(() => matchCompanionUrl(undefined as never, "*")).not.toThrow();
  });

  it("stays fast on a pattern with many wildcards", () => {
    const url = `https://example.com/${"a".repeat(200)}b`;
    expect(matchCompanionUrl(url, "*a*a*a*a*a*a*a*a*c")).toBe(false);
  });
});

describe("deriveDefaultPattern", () => {
  it("keeps origin and path without trailing slash or wildcard, dropping query and fragment", () => {
    expect(deriveDefaultPattern("https://example.com/sheets/tracker?x=1#top")).toBe(
      "https://example.com/sheets/tracker",
    );
    expect(deriveDefaultPattern("http://localhost:3000/app/")).toBe("http://localhost:3000/app");
    expect(deriveDefaultPattern("https://example.com")).toBe("https://example.com");
  });

  it("returns an empty pattern for anything but an http address", () => {
    expect(deriveDefaultPattern("")).toBe("");
    expect(deriveDefaultPattern("not a url")).toBe("");
    expect(deriveDefaultPattern("file:///tmp/a")).toBe("");
  });

  it("derives a pattern that matches query variants without matching sibling path prefixes", () => {
    const url = "https://example.com/sheets/Doc.aspx?doc=1";
    const pattern = deriveDefaultPattern(url);
    expect(matchCompanionUrl(url, pattern)).toBe(true);
    expect(matchCompanionUrl("https://example.com/sheets/Doc.aspx?doc=2#row", pattern)).toBe(true);
    expect(matchCompanionUrl("https://example.com/sheets/Doc.aspxBAD", pattern)).toBe(false);
    expect(matchCompanionUrl("https://example.com/sheets/other", pattern)).toBe(false);
  });
});

describe("findMatchingRule", () => {
  const rules = [rule("broad", "example.com/*"), rule("specific", "example.com/a/sub")];

  it("prefers the more specific matching rule regardless of insertion order", () => {
    expect(findMatchingRule("https://example.com/a/sub/1", rules)?.id).toBe("specific");
    expect(findMatchingRule("https://example.com/b", rules)?.id).toBe("broad");
  });

  it("returns null when nothing matches or the address is invalid", () => {
    expect(findMatchingRule("https://other.test/", rules)).toBeNull();
    expect(findMatchingRule("", rules)).toBeNull();
    expect(findMatchingRule("https://example.com/a", [])).toBeNull();
  });
});

describe("companion store", () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    storage.clear();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => void storage.set(key, value),
        removeItem: (key: string) => void storage.delete(key),
      },
    });
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const load = () => import("./companionStore.cn");

  it("adds, replaces and removes rules", async () => {
    const { useCompanionStore } = await load();
    const { addRule, removeRule } = useCompanionStore.getState();
    addRule(rule("a", "example.com/a"));
    addRule(rule("b", "example.com/b"));
    addRule(rule("a2", "example.com/a"));
    expect(useCompanionStore.getState().rules.map((entry) => entry.id)).toEqual(["b", "a2"]);
    removeRule("b");
    expect(useCompanionStore.getState().rules.map((entry) => entry.id)).toEqual(["a2"]);
  });

  it("persists rules, width and narrow mode and restores them", async () => {
    const first = await load();
    first.useCompanionStore.getState().addRule(rule("a", "example.com/a"));
    first.useCompanionStore.getState().setWidth(420);
    first.useCompanionStore.getState().setNarrowMode("split");
    first.useCompanionStore.getState().toggleTab("thread:tab", {
      open: false,
      target: null,
      rule: null,
      ruleKey: undefined,
    });
    const saved = JSON.parse(storage.get(first.COMPANION_STORAGE_KEY)!);
    expect(saved.state).toEqual({
      rules: [rule("a", "example.com/a")],
      width: 420,
      narrowMode: "split",
    });

    vi.resetModules();
    const second = await load();
    expect(second.useCompanionStore.getState()).toMatchObject({
      rules: [rule("a", "example.com/a")],
      width: 420,
      narrowMode: "split",
      tabs: {},
    });
  });

  it("falls back to defaults and drops malformed rules from stored data", async () => {
    storage.set(
      "t3code-cn:browser-companion:v1",
      JSON.stringify({
        state: {
          rules: [
            rule("ok", "example.com/ok"),
            { id: 1 },
            { ...rule("bad", "x"), target: { kind: "nope" } },
          ],
          width: 9999,
          narrowMode: "sideways",
        },
        version: 1,
      }),
    );
    const { useCompanionStore } = await load();
    expect(useCompanionStore.getState()).toMatchObject({
      rules: [rule("ok", "example.com/ok")],
      width: 560,
      narrowMode: "swap",
    });
  });

  it("starts from the defaults and clamps the width", async () => {
    const { useCompanionStore, COMPANION_DEFAULT_WIDTH } = await load();
    expect(useCompanionStore.getState()).toMatchObject({
      rules: [],
      width: COMPANION_DEFAULT_WIDTH,
      narrowMode: "swap",
    });
    useCompanionStore.getState().setWidth(100);
    expect(useCompanionStore.getState().width).toBe(280);
    useCompanionStore.getState().setWidth(900);
    expect(useCompanionStore.getState().width).toBe(560);
    useCompanionStore.getState().setWidth(Number.NaN);
    expect(useCompanionStore.getState().width).toBe(360);
  });

  it("opens on a matching auto-open rule and stays closed once the user closed it", async () => {
    const { useCompanionStore, resolveCompanionView } = await load();
    const tracker = rule("tracker", "example.com/tracker*");
    const other = rule("other", "example.com/other*");
    const rules = [tracker, other];
    const url = "https://example.com/tracker/1";
    const state = () => useCompanionStore.getState();

    expect(resolveCompanionView(state().tabs.t, rules, url)).toMatchObject({
      open: true,
      target: tracker.target,
    });
    state().closeTab("t", tracker.urlPattern);
    expect(resolveCompanionView(state().tabs.t, rules, url).open).toBe(false);
    expect(resolveCompanionView(state().tabs.t, rules, "https://example.com/tracker/2").open).toBe(
      false,
    );
    expect(
      resolveCompanionView(state().tabs.t, rules, "https://example.com/other/1"),
    ).toMatchObject({
      open: true,
      target: other.target,
    });
    expect(resolveCompanionView(state().tabs.u, rules, url).open).toBe(true);
  });

  it("does not auto-open a rule that is not auto-open, but marks the match", async () => {
    const { useCompanionStore, resolveCompanionView } = await load();
    const quiet = rule("quiet", "example.com/*", false);
    const view = resolveCompanionView(undefined, [quiet], "https://example.com/a");
    expect(view).toMatchObject({ open: false, rule: quiet, target: quiet.target });
    useCompanionStore.getState().toggleTab("t", view);
    expect(
      resolveCompanionView(useCompanionStore.getState().tabs.t, [quiet], "https://example.com/a")
        .open,
    ).toBe(true);
  });

  it("keeps a sidebar the user opened or pinned when the address or the rule goes away", async () => {
    const { useCompanionStore, resolveCompanionView } = await load();
    const tracker = rule("tracker", "example.com/tracker*");
    const state = () => useCompanionStore.getState();
    state().openTabWithTarget("t", tracker.target, tracker.urlPattern);
    expect(resolveCompanionView(state().tabs.t, [], "https://elsewhere.test/").open).toBe(true);
    expect(resolveCompanionView(state().tabs.t, [], "https://elsewhere.test/").target).toEqual(
      tracker.target,
    );
    state().toggleTab(
      "t",
      resolveCompanionView(state().tabs.t, [tracker], "https://example.com/tracker"),
    );
    expect(
      resolveCompanionView(state().tabs.t, [tracker], "https://example.com/tracker").open,
    ).toBe(false);
  });

  it("derives no open sidebar for a tab with no address", async () => {
    const { resolveCompanionView } = await load();
    expect(resolveCompanionView(undefined, [rule("a", "*")], "")).toMatchObject({
      open: false,
      target: null,
      rule: null,
    });
  });

  it("builds the tab key from the thread and the tab", async () => {
    const { companionTabKey } = await load();
    const key = companionTabKey(
      { environmentId: "env-1" as never, threadId: "thread-1" as never },
      "tab-1",
    );
    expect(key.endsWith(":tab-1")).toBe(true);
    expect(key).toContain("thread-1");
  });
});
