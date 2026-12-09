import { DEFAULT_BROWSER_PROFILE_ID, INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

const { liveWebContents } = vi.hoisted(() => ({ liveWebContents: [] as Array<unknown> }));
vi.mock("electron", () => ({
  webContents: { getAllWebContents: () => liveWebContents },
}));

import { resolvePartitionScope } from "../ipc/methods/preview.ts";
import * as BrowserPrivacy from "./BrowserPrivacy.cn.ts";

const fakeSession = () => ({
  isPersistent: () => true,
  webRequest: { onHeadersReceived: vi.fn() },
});

const fakeGuest = (browserSession: ReturnType<typeof fakeSession>) => ({
  session: browserSession,
  isDestroyed: () => false,
  debugger: {
    isAttached: () => true,
    sendCommand: vi.fn((_method: string, _params: object) => Promise.resolve()),
  },
});

const register = (profileId: string) => {
  const browserSession = fakeSession();
  const { scope, namespace } = resolvePartitionScope("environment-1", profileId);
  BrowserPrivacy.registerPreviewSession(browserSession as never, scope, namespace);
  return browserSession;
};

const STRICT = { "profile-x2": { level: "strict" as const } };
const subFrame = (url: string, topUrl: string) => ({ url, resourceType: "subFrame", topUrl });

describe("BrowserPrivacy", () => {
  it("gives every profile its own partition scope and maps it back to the profile", () => {
    const profiles = [
      DEFAULT_BROWSER_PROFILE_ID,
      INCOGNITO_BROWSER_PROFILE_ID,
      "profile-x1",
      "profile-x2",
    ];
    const scopes = profiles.map((profileId) => resolvePartitionScope("environment-1", profileId));
    // Cookies live per partition, so distinct scopes are what keeps two accounts apart.
    assert.strictEqual(new Set(scopes.map(({ scope }) => scope)).size, profiles.length);
    assert.deepStrictEqual(
      scopes.map(({ scope, namespace }) => BrowserPrivacy.profileIdForScope(scope, namespace)),
      profiles,
    );
    assert.isFalse(scopes[1]?.persistent);
    assert.strictEqual(
      resolvePartitionScope("environment-1", "profile-x1").scope,
      resolvePartitionScope("environment-1", "profile-x1").scope,
    );
  });

  it("compares sites by registrable domain, including private suffixes", () => {
    for (const [url, site] of [
      ["https://accounts.google.com/signin", "google.com"],
      ["https://www.bbc.co.uk/news", "bbc.co.uk"],
      ["https://alice.github.io/blog", "alice.github.io"],
      ["http://127.0.0.1:3000/", "127.0.0.1"],
      ["http://localhost:5173/", "localhost"],
      ["http://[::1]:8080/", "[::1]"],
    ] as const) {
      assert.strictEqual(BrowserPrivacy.siteForUrl(url), site, url);
    }
    assert.isFalse(BrowserPrivacy.isThirdPartyRequest("https://abs.twimg.com/x", undefined));
    assert.isFalse(BrowserPrivacy.isThirdPartyRequest("https://api.x.com/1", "https://x.com/home"));
    assert.isTrue(
      BrowserPrivacy.isThirdPartyRequest("https://bob.github.io/", "https://alice.github.io/"),
    );
    assert.isTrue(BrowserPrivacy.isThirdPartyRequest("http://localhost/", "http://127.0.0.1/"));
  });

  it("adds GPC and DNT at every level without dropping injected client hints", () => {
    const headers = { "sec-ch-ua": '"Chromium";v="152"', Cookie: "auth=1" };
    const standard = BrowserPrivacy.privacyRequestHeaders(
      {},
      "profile-x2",
      subFrame("https://ads.example/", "https://x.com/"),
      headers,
    );
    assert.deepStrictEqual(standard, { ...headers, "Sec-GPC": "1", DNT: "1" });
    const strictFirstParty = BrowserPrivacy.privacyRequestHeaders(
      STRICT,
      "profile-x2",
      subFrame("https://api.x.com/", "https://x.com/"),
      headers,
    );
    assert.strictEqual(strictFirstParty["sec-ch-ua"], headers["sec-ch-ua"]);
    assert.strictEqual(strictFirstParty.Cookie, "auth=1");
    assert.deepStrictEqual(
      BrowserPrivacy.privacyRequestHeaders({}, "p", subFrame("https://a.example/", ""), {
        "sec-gpc": "1",
        dnt: "1",
      }),
      { "sec-gpc": "1", dnt: "1" },
    );
  });

  it("blocks third-party cookies only for strict profiles, until the top site is exempted", () => {
    const request = subFrame("https://ads.example/pixel", "https://news.example.co.uk/story");
    const responseHeaders = { "Set-Cookie": ["id=1"], "Content-Type": ["text/html"] };
    assert.isFalse(BrowserPrivacy.blocksThirdPartyCookies({}, "profile-x2", request));
    assert.isTrue(BrowserPrivacy.blocksThirdPartyCookies(STRICT, "profile-x2", request));
    assert.isTrue(
      BrowserPrivacy.blocksThirdPartyCookies({}, INCOGNITO_BROWSER_PROFILE_ID, request),
    );
    assert.isFalse(
      BrowserPrivacy.blocksThirdPartyCookies(STRICT, "profile-x2", {
        ...request,
        resourceType: "mainFrame",
      }),
    );
    assert.notProperty(
      BrowserPrivacy.privacyRequestHeaders(STRICT, "profile-x2", request, { Cookie: "id=1" }),
      "Cookie",
    );
    assert.deepStrictEqual(
      BrowserPrivacy.privacyResponseHeaders(STRICT, "profile-x2", request, responseHeaders),
      { "Content-Type": ["text/html"] },
    );
    assert.isUndefined(
      BrowserPrivacy.privacyResponseHeaders({}, "profile-x2", request, responseHeaders),
    );
    const exempt = {
      "profile-x2": { level: "strict" as const, cookieExemptSites: ["www.example.co.uk"] },
    };
    assert.isFalse(BrowserPrivacy.blocksThirdPartyCookies(exempt, "profile-x2", request));
  });

  it("keeps one timezone per strict profile across its tabs and resets it when turned off", async () => {
    const x1Session = register("profile-x1");
    const x2Session = register("profile-x2");
    const tabs = [fakeGuest(x1Session), fakeGuest(x1Session), fakeGuest(x2Session)];
    liveWebContents.splice(0, liveWebContents.length, ...tabs);
    const timezoneSent = (tab: (typeof tabs)[number]) =>
      tab.debugger.sendCommand.mock.calls.at(-1)?.[1];

    BrowserPrivacy.updateSettings({
      "profile-x1": { level: "strict", timezone: "America/New_York" },
      "profile-x2": { level: "standard", timezone: "Asia/Tokyo" },
    });
    assert.deepStrictEqual(timezoneSent(tabs[0]!), { timezoneId: "America/New_York" });
    assert.deepStrictEqual(timezoneSent(tabs[1]!), { timezoneId: "America/New_York" });
    // A standard profile keeps the system zone even when a zone is stored for later.
    assert.deepStrictEqual(timezoneSent(tabs[2]!), { timezoneId: "" });

    const replayed = fakeGuest(x1Session);
    await BrowserPrivacy.applyTimezone(replayed as never);
    assert.deepStrictEqual(replayed.debugger.sendCommand.mock.calls, [
      ["Emulation.setTimezoneOverride", { timezoneId: "America/New_York" }],
    ]);

    BrowserPrivacy.updateSettings(undefined);
    assert.deepStrictEqual(timezoneSent(tabs[0]!), { timezoneId: "" });
    liveWebContents.splice(0);
  });
});
