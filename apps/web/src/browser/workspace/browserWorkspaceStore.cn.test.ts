import { describe, expect, it } from "vite-plus/test";

import { restorableWorkspaceUrl, restoreBrowserWorkspaces } from "./browserWorkspaceStore.cn";

describe("桌面浏览器工作区恢复", () => {
  it("仅接受没有访问凭据和私有网络标记的安全网址", () => {
    expect(restorableWorkspaceUrl("https://example.com/docs/start")).toBe(
      "https://example.com/docs/start",
    );
    for (const url of [
      "https://example.com/docs?token=fixture",
      "https://example.com/docs#fixture",
      "https://example.com/%6cogin/reset",
      "https://example.com/1234567890abcdef1234567890ab",
      "https://name:password@example.com/docs",
      "https://staging.internal.example.com/docs",
      "https://fixture.local/docs",
      "https://192.168.10.11/docs",
      "https://[::1]/docs",
      "https://example.com:8443/docs",
      "http://example.com/docs",
      "file:///demo.html",
    ])
      expect(restorableWorkspaceUrl(url), url).toBeNull();
  });

  it("按环境保留标签身份、顺序和选中项，去掉重复与无痕标签", () => {
    const tab = {
      url: "https://example.com/docs/a",
      pinned: true,
      keepRunning: false,
      restoreBlank: false,
      profileId: "work",
    };
    const state = JSON.stringify({
      version: 1,
      environments: {
        local: {
          tabs: [
            { ...tab, id: "one" },
            { ...tab, id: "one", url: "https://example.com/docs/b" },
            { ...tab, id: "duplicate-url", profileId: "default" },
            { ...tab, id: "private", profileId: "incognito" },
            { ...tab, id: "secret", url: "https://example.com/docs?fixture" },
            { ...tab, id: "jira", url: null, restoreBlank: true },
          ],
          selected: "jira",
        },
        other: {
          tabs: [{ ...tab, id: "one", url: "https://example.com/docs/other" }],
          selected: "gone",
        },
      },
    });
    const restored = restoreBrowserWorkspaces(state);
    expect(
      restored.local?.tabs.map(({ id, url, profileId, loaded }) => [id, url, profileId, loaded]),
    ).toEqual([
      ["one", tab.url, "work", false],
      ["duplicate-url", tab.url, "default", false],
      ["jira", null, "work", false],
    ]);
    expect(restored.local?.selected).toBe("jira");
    expect(restored.other?.selected).toBe("one");
    expect(restored.other?.tabs[0]?.url).toBe("https://example.com/docs/other");
  });
});
