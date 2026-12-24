// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import { assert, describe, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

const { liveWebContents } = vi.hoisted(() => ({ liveWebContents: [] as Array<unknown> }));
vi.mock("electron", () => ({
  webContents: { getAllWebContents: () => liveWebContents },
}));

import { resolvePartitionScope } from "../ipc/methods/preview.ts";
import * as BrowserPrivacy from "./BrowserPrivacy.cn.ts";

const fakeSession = (persistent = true) => ({
  isPersistent: () => persistent,
  clearStorageData: vi.fn(() => Promise.resolve()),
  clearCache: vi.fn(() => Promise.resolve()),
  webRequest: { onHeadersReceived: vi.fn() },
});

const fakeGuest = (browserSession: ReturnType<typeof fakeSession>, url = "") => {
  const destroyed: Array<() => void> = [];
  return {
    session: browserSession,
    isDestroyed: () => false,
    getURL: () => url,
    setWebRTCIPHandlingPolicy: vi.fn(),
    once: (_event: "destroyed", listener: () => void) => destroyed.push(listener),
    destroy: () => destroyed.forEach((listener) => listener()),
  };
};

const register = (profileId: string) => {
  const browserSession = fakeSession(profileId !== INCOGNITO_BROWSER_PROFILE_ID);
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

  it("wires a strict session's request and response hooks to the page's account", () => {
    const incognito = register(INCOGNITO_BROWSER_PROFILE_ID);
    const tab = fakeGuest(incognito, "https://news.example.com/story");
    const details = {
      url: "https://ads.example/pixel",
      resourceType: "subFrame",
      webContents: tab as never,
    };
    assert.deepStrictEqual(
      BrowserPrivacy.requestHeaders(incognito as never, details, {
        Cookie: "id=1",
        "sec-ch-ua": '"Chromium";v="152"',
      }),
      { "sec-ch-ua": '"Chromium";v="152"', "Sec-GPC": "1", DNT: "1" },
    );
    const [, onHeadersReceived] = incognito.webRequest.onHeadersReceived.mock.calls[0] ?? [];
    let response: unknown;
    onHeadersReceived(
      { ...details, responseHeaders: { "Set-Cookie": ["id=1"], Vary: ["Origin"] } },
      (next: unknown) => {
        response = next;
      },
    );
    assert.deepStrictEqual(response, { responseHeaders: { Vary: ["Origin"] } });
  });

  it("hides local IPs from WebRTC and wipes incognito only when its last page closes", () => {
    const incognito = register(INCOGNITO_BROWSER_PROFILE_ID);
    const first = fakeGuest(incognito);
    const second = fakeGuest(incognito);
    BrowserPrivacy.prepareGuest(first as never);
    BrowserPrivacy.prepareGuest(second as never);
    assert.deepStrictEqual(first.setWebRTCIPHandlingPolicy.mock.calls, [
      ["default_public_interface_only"],
    ]);
    liveWebContents.splice(0, liveWebContents.length, first, second);
    first.destroy();
    assert.strictEqual(incognito.clearStorageData.mock.calls.length, 0);
    liveWebContents.splice(0, liveWebContents.length, second);
    second.destroy();
    assert.strictEqual(incognito.clearStorageData.mock.calls.length, 1);
    assert.strictEqual(incognito.clearCache.mock.calls.length, 1);

    const persistent = register("profile-x1");
    const kept = fakeGuest(persistent);
    BrowserPrivacy.prepareGuest(kept as never);
    liveWebContents.splice(0);
    kept.destroy();
    assert.strictEqual(persistent.clearStorageData.mock.calls.length, 0);
  });
});
