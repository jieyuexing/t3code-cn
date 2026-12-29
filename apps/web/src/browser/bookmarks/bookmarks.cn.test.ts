// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { DesktopPreviewOverlay } from "~/previewStateStore";

const mocks = vi.hoisted(() => ({
  fetchBrowserBookmarks: vi.fn(),
  saveBrowserBookmarks: vi.fn(),
  toastAdd: vi.fn(),
}));

vi.mock(import("./bookmarksClient.cn"), async (original) => ({
  ...(await original()),
  fetchBrowserBookmarks: mocks.fetchBrowserBookmarks as never,
  saveBrowserBookmarks: mocks.saveBrowserBookmarks as never,
}));

vi.mock(import("~/components/ui/toast"), () => ({
  toastManager: { add: mocks.toastAdd } as never,
}));

import {
  bookmarkMatchesUrl,
  DEFAULT_BROWSER_BOOKMARKS,
  deriveBookmarkTitle,
  findBookmarkForUrl,
  findBookmarkTab,
  hostsForUrl,
  isXBookmark,
  normalizeBookmarkUrl,
  parseBookmarkHostsInput,
  type BrowserBookmark,
} from "./bookmarkLogic.cn";
import { EMPTY_BOOKMARK_LIST, useBrowserBookmarksStore } from "./bookmarksStore.cn";

const X_BOOKMARK: BrowserBookmark = DEFAULT_BROWSER_BOOKMARKS[0]!;
const GITHUB_BOOKMARK: BrowserBookmark = {
  id: "gh",
  title: "GitHub",
  url: "https://github.com/t3tools",
  hosts: ["github.com"],
  pinToSidebar: true,
};

const session = (url: string | null) =>
  ({
    navStatus: url === null ? { _tag: "Idle" } : { _tag: "Success", url, title: "" },
  }) as unknown as PreviewSessionSnapshot;

const overlay = (url: string) =>
  ({ navStatus: { _tag: "Success", url, title: "" } }) as unknown as DesktopPreviewOverlay;

describe("bookmarkLogic.cn", () => {
  it("accepts only http(s) URLs up to 2048 chars", () => {
    expect(normalizeBookmarkUrl(" https://example.com ")).toBe("https://example.com/");
    expect(normalizeBookmarkUrl("http://localhost:3000/app")).toBe("http://localhost:3000/app");
    expect(normalizeBookmarkUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeBookmarkUrl("file:///etc/hosts")).toBeNull();
    expect(normalizeBookmarkUrl("ftp://example.com/a")).toBeNull();
    expect(normalizeBookmarkUrl("")).toBeNull();
    expect(normalizeBookmarkUrl(`https://example.com/${"a".repeat(2040)}`)).toBeNull();
  });

  it("extracts and normalizes hosts and rejects invalid host tokens", () => {
    expect(hostsForUrl("https://Docs.Example.com/guide")).toEqual(["docs.example.com"]);
    expect(hostsForUrl("not-a-url")).toEqual([]);
    expect(parseBookmarkHostsInput("", "https://Docs.Example.com/guide")).toEqual([
      "docs.example.com",
    ]);
    expect(parseBookmarkHostsInput(" X.COM, twitter.com , x.com ", "https://x.com/home")).toEqual([
      "x.com",
      "twitter.com",
    ]);
    expect(parseBookmarkHostsInput("https://x.com", "https://x.com/home")).toBeNull();
    expect(parseBookmarkHostsInput("*.x.com", "https://x.com/home")).toBeNull();
    expect(parseBookmarkHostsInput("bad host", "https://x.com/home")).toBeNull();
  });

  it("matches exact page URLs (ignoring trailing slash) without matching unrelated paths on the same host", () => {
    expect(bookmarkMatchesUrl(X_BOOKMARK, "https://X.COM/home/")).toBe(true);
    expect(bookmarkMatchesUrl(X_BOOKMARK, "https://x.com/explore")).toBe(false);
    expect(
      findBookmarkForUrl([X_BOOKMARK, GITHUB_BOOKMARK], "https://github.com/t3tools/"),
    ).toEqual(GITHUB_BOOKMARK);
    expect(
      findBookmarkForUrl([X_BOOKMARK, GITHUB_BOOKMARK], "https://github.com/other"),
    ).toBeNull();
  });

  it("identifies x.com and twitter.com hosts without misclassifying unrelated domains", () => {
    expect(isXBookmark(X_BOOKMARK)).toBe(true);
    expect(
      isXBookmark({ url: "https://mobile.twitter.com/home", hosts: ["mobile.twitter.com"] }),
    ).toBe(true);
    expect(isXBookmark(GITHUB_BOOKMARK)).toBe(false);
    expect(isXBookmark({ url: "https://notx.com/", hosts: ["notx.com"] })).toBe(false);
    expect(isXBookmark({ url: "https://x.com.evil.example/", hosts: ["x.com.evil.example"] })).toBe(
      false,
    );
  });

  it("derives clean titles with fallback to host", () => {
    expect(deriveBookmarkTitle("  My Page  ", "https://example.com")).toBe("My Page");
    expect(deriveBookmarkTitle("   ", "https://docs.example.com/a")).toBe("docs.example.com");
  });

  it("finds matching open tabs preferring active tab and desktop live URL over stale snapshot", () => {
    const preview = {
      activeTabId: "b",
      sessions: {
        a: session("https://x.com/home"),
        b: session("https://x.com/explore"),
      },
      desktopByTabId: {},
    };
    expect(findBookmarkTab(preview, X_BOOKMARK)).toBe("b");

    expect(
      findBookmarkTab(
        {
          activeTabId: null,
          sessions: { a: session("https://example.com/") },
          desktopByTabId: { a: overlay("https://x.com/home") },
        },
        X_BOOKMARK,
      ),
    ).toBe("a");

    expect(
      findBookmarkTab(
        {
          activeTabId: null,
          sessions: { a: session("https://x.com/home") },
          desktopByTabId: { a: overlay("https://example.com/") },
        },
        X_BOOKMARK,
      ),
    ).toBeNull();
  });

  it("keeps same-site bookmarks and tabs of different accounts apart", () => {
    const second: BrowserBookmark = { ...X_BOOKMARK, id: "x-2", profileId: "profile-x2" };
    const preview = {
      activeTabId: "main",
      sessions: {
        main: session("https://x.com/home"),
        alt: {
          ...session("https://x.com/home"),
          profileId: "profile-x2",
        } as PreviewSessionSnapshot,
      },
      desktopByTabId: {},
    };
    expect(findBookmarkTab(preview, X_BOOKMARK)).toBe("main");
    expect(findBookmarkTab(preview, second)).toBe("alt");
    // A bookmark without its own account opens in whatever new tabs default to.
    expect(findBookmarkTab(preview, X_BOOKMARK, "profile-x2")).toBe("alt");
    const both = [X_BOOKMARK, second];
    const account = (profileId: string) => ({ profileId, defaultProfileId: "default" });
    expect(findBookmarkForUrl(both, "https://x.com/home", account("default"))).toEqual(X_BOOKMARK);
    expect(findBookmarkForUrl(both, "https://x.com/home", account("profile-x2"))).toEqual(second);
    expect(findBookmarkForUrl(both, "https://x.com/home", account("profile-x3"))).toBeNull();
  });
});

describe("useBrowserBookmarksStore", () => {
  const env = EnvironmentId.make("env-main");
  const envE = EnvironmentId.make("env-e");
  const envF = EnvironmentId.make("env-f");
  const store = () => useBrowserBookmarksStore.getState();
  const listIn = (environmentId: EnvironmentId = env) =>
    store().byEnvironmentId[environmentId] ?? EMPTY_BOOKMARK_LIST;
  beforeEach(() => {
    vi.clearAllMocks();
    store().resetForTest();
  });

  it("loads once from the target environment and caches result", async () => {
    mocks.fetchBrowserBookmarks.mockResolvedValue({
      ok: true,
      payload: { version: 1, items: [X_BOOKMARK], degraded: true },
    });

    await store().ensureLoaded(env);
    await store().ensureLoaded(env);

    expect(mocks.fetchBrowserBookmarks).toHaveBeenCalledTimes(1);
    const state = listIn();
    expect(state.loaded).toBe(true);
    expect(state.degraded).toBe(true);
    expect(state.items).toEqual([X_BOOKMARK]);
  });

  it("updates optimistically on save and rolls back with toast on failure", async () => {
    mocks.fetchBrowserBookmarks.mockResolvedValue({
      ok: true,
      payload: { version: 1, items: [X_BOOKMARK], degraded: false },
    });
    await store().ensureLoaded(env);

    mocks.saveBrowserBookmarks.mockResolvedValueOnce({
      ok: true,
      payload: { version: 1, items: [X_BOOKMARK, GITHUB_BOOKMARK], degraded: false },
    });
    const added = await store().addBookmark(env, GITHUB_BOOKMARK);
    expect(added).toBe(true);
    expect(listIn().items).toEqual([X_BOOKMARK, GITHUB_BOOKMARK]);

    mocks.saveBrowserBookmarks.mockResolvedValueOnce({
      ok: false,
      message: "保存失败（400）",
    });
    const removed = await store().removeBookmark(env, "gh");
    expect(removed).toBe(false);
    expect(listIn().items).toEqual([X_BOOKMARK, GITHUB_BOOKMARK]);
    expect(mocks.toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        title: "Could not save bookmarks",
        description: "保存失败（400）",
      }),
    );
  });

  it("toggles URL bookmark via star action", async () => {
    mocks.fetchBrowserBookmarks.mockResolvedValue({
      ok: true,
      payload: { version: 1, items: [X_BOOKMARK], degraded: false },
    });
    await store().ensureLoaded(env);

    mocks.saveBrowserBookmarks.mockImplementation(async (_env, items) => ({
      ok: true,
      payload: { version: 1, items, degraded: false },
    }));

    const starOn = await store().toggleUrlBookmark(env, {
      url: "https://github.com/t3tools",
      title: "GitHub T3",
    });
    expect(starOn).toEqual({ ok: true, bookmarked: true, title: "GitHub T3" });
    expect(listIn().items).toHaveLength(2);

    const starOff = await store().toggleUrlBookmark(env, {
      url: "https://github.com/t3tools/",
      title: "GitHub T3",
    });
    expect(starOff).toEqual({ ok: true, bookmarked: false, title: "GitHub T3" });
    expect(listIn().items).toEqual([X_BOOKMARK]);
  });

  const bookmark = (id: string): BrowserBookmark => ({
    id,
    title: id.toUpperCase(),
    url: `https://${id}.example.test/`,
    hosts: [`${id}.example.test`],
    pinToSidebar: true,
  });
  const answer = (items: ReadonlyArray<BrowserBookmark>) => ({
    ok: true as const,
    payload: { version: 1 as const, items, degraded: false },
  });
  const failure = { ok: false as const, message: "保存失败（500）" };
  const pinned = (environmentId?: EnvironmentId) =>
    listIn(environmentId).items.map((item) => `${item.id}${item.pinToSidebar ? "*" : ""}`);

  /** Requests stay open until the test answers them, oldest first. */
  function holdRequests() {
    const saves: Array<{
      readonly env: string;
      readonly items: ReadonlyArray<BrowserBookmark>;
      readonly reply: (outcome: unknown) => void;
    }> = [];
    const loads: Array<{ readonly env: string; readonly reply: (outcome: unknown) => void }> = [];
    mocks.saveBrowserBookmarks.mockImplementation(
      (env: string, items: ReadonlyArray<BrowserBookmark>) =>
        new Promise((reply) => saves.push({ env, items, reply })),
    );
    mocks.fetchBrowserBookmarks.mockImplementation(
      (env: string) => new Promise((reply) => loads.push({ env, reply })),
    );
    const nextSave = async (index: number) => {
      await vi.waitFor(() => expect(saves.length).toBeGreaterThan(index));
      return saves[index]!;
    };
    return { saves, loads, nextSave };
  }

  it("keeps a later change when the save before it answers", async () => {
    const requests = holdRequests();
    const loading = store().ensureLoaded(env);
    requests.loads[0]!.reply(answer([bookmark("a"), bookmark("b")]));
    await loading;

    const moved = store().reorderPinned(env, ["b", "a"]);
    const first = await requests.nextSave(0);
    const unpinned = store().togglePinBookmark(env, "a");
    first.reply(answer(first.items));
    await moved;
    expect(pinned()).toEqual(["b*", "a"]);
    const second = await requests.nextSave(1);
    second.reply(answer(second.items));
    await unpinned;

    expect(second.items.map((item) => [item.id, item.pinToSidebar])).toEqual([
      ["b", true],
      ["a", false],
    ]);
    expect(pinned()).toEqual(["b*", "a"]);
  });

  it("rolls back only the change whose save failed", async () => {
    const requests = holdRequests();
    const loading = store().ensureLoaded(env);
    requests.loads[0]!.reply(answer([bookmark("a"), bookmark("b")]));
    await loading;

    const moved = store().reorderPinned(env, ["b", "a"]);
    const unpinned = store().togglePinBookmark(env, "a");
    (await requests.nextSave(0)).reply(failure);
    expect(await moved).toBe(false);
    expect(pinned()).toEqual(["a", "b*"]);
    const second = await requests.nextSave(1);
    second.reply(answer(second.items));
    expect(await unpinned).toBe(true);
    expect(pinned()).toEqual(["a", "b*"]);
  });

  it("keeps each environment's list apart while the next one loads", async () => {
    const requests = holdRequests();
    const loadingE = store().ensureLoaded(envE);
    requests.loads[0]!.reply(answer([bookmark("a")]));
    await loadingE;

    const loadingF = store().ensureLoaded(envF);
    expect(pinned(envF)).toEqual([]);
    expect(listIn(envF).loaded).toBe(false);
    expect(await store().togglePinBookmark(envF, "a")).toBe(false);
    expect(requests.saves).toEqual([]);

    // Back on E its list is there at once, refreshed, and F's late answer stays F's.
    const again = store().ensureLoaded(envE);
    expect(pinned(envE)).toEqual(["a*"]);
    expect(requests.loads.map((load) => load.env)).toEqual([envE, envF, envE]);
    requests.loads[1]!.reply(answer([bookmark("f")]));
    await loadingF;
    requests.loads[2]!.reply(answer([bookmark("a"), bookmark("b")]));
    await again;
    expect(pinned(envE)).toEqual(["a*", "b*"]);
    expect(pinned(envF)).toEqual(["f*"]);
  });

  it("saves one environment's change to it alone, whatever another is waiting for", async () => {
    const requests = holdRequests();
    for (const [index, environmentId] of [envE, envF].entries()) {
      const loading = store().ensureLoaded(environmentId);
      requests.loads[index]!.reply(answer([bookmark("a")]));
      await loading;
    }
    const unpinnedE = store().togglePinBookmark(envE, "a");
    await requests.nextSave(0);
    const removedF = store().removeBookmark(envF, "a");
    const saveF = await requests.nextSave(1);
    expect(requests.saves.map((save) => save.env)).toEqual([envE, envF]);
    saveF.reply(answer(saveF.items));
    expect(await removedF).toBe(true);
    requests.saves[0]!.reply(failure);
    expect(await unpinnedE).toBe(false);
    expect(pinned(envE)).toEqual(["a*"]);
    expect(pinned(envF)).toEqual([]);
  });

  it("saves over a list being refreshed only once the refresh is in", async () => {
    const requests = holdRequests();
    const loading = store().ensureLoaded(env);
    requests.loads[0]!.reply(answer([bookmark("a")]));
    await loading;

    const reloading = store().reload(env);
    const unpinned = store().togglePinBookmark(env, "a");
    expect(pinned()).toEqual(["a"]);
    // Another device added b meanwhile; the save must not drop it.
    requests.loads[1]!.reply(answer([bookmark("a"), bookmark("b")]));
    await reloading;
    const save = await requests.nextSave(0);
    expect(save.items.map((item) => item.id)).toEqual(["a", "b"]);
    // A read overlapping the save may predate it.
    const overlapping = store().reload(env);
    save.reply(answer(save.items));
    await unpinned;
    requests.loads[2]!.reply(answer([bookmark("a"), bookmark("b")]));
    await overlapping;
    expect(pinned()).toEqual(["a", "b*"]);
  });

  it("never saves over a list whose refresh failed, until one succeeds", async () => {
    const [a, b, c] = [bookmark("a"), bookmark("b"), bookmark("c")];
    const requests = holdRequests();
    for (const [index, environmentId] of [envE, envF].entries()) {
      const loading = store().ensureLoaded(environmentId);
      requests.loads[index]!.reply(answer([a, b]));
      await loading;
    }
    // Another device adds c to E's list while F is on screen.
    let server = [a, b, c];
    mocks.saveBrowserBookmarks.mockImplementation(async (_env, items) => {
      server = items;
      return answer(items);
    });
    const saved = () => server.map((item) => item.id);

    const returning = store().ensureLoaded(envE);
    const waiting = store().reorderPinned(envE, ["b", "a"]);
    expect(pinned(envE)).toEqual(["b*", "a*"]);
    requests.loads[2]!.reply(failure);
    await returning;
    expect(await waiting).toBe(false);
    expect(saved()).toEqual(["a", "b", "c"]);
    expect(pinned(envE)).toEqual(["a*", "b*"]);
    expect(mocks.toastAdd).toHaveBeenLastCalledWith(
      expect.objectContaining({
        title: "Could not save bookmarks",
        description: "Bookmarks are still loading. Try again.",
      }),
    );

    // The refusal asked for the list again. That fails too, and only then the user drags.
    const retried = store().reload(envE);
    requests.loads[3]!.reply(failure);
    await retried;
    expect(listIn(envE)).toMatchObject({ loaded: true, error: failure.message });
    expect(await store().reorderPinned(envE, ["b", "a"])).toBe(false);
    expect(saved()).toEqual(["a", "b", "c"]);
    expect(pinned(envE)).toEqual(["a*", "b*"]);
    expect(mocks.toastAdd).toHaveBeenCalledTimes(2);

    const refreshed = store().reload(envE);
    requests.loads[4]!.reply(answer(server));
    await refreshed;
    // Nothing refused is sent by itself; asked for again, it keeps c.
    expect(mocks.saveBrowserBookmarks).not.toHaveBeenCalled();
    expect(pinned(envE)).toEqual(["a*", "b*", "c*"]);
    expect(await store().reorderPinned(envE, ["b", "a", "c"])).toBe(true);
    expect(saved()).toEqual(["b", "a", "c"]);
  });

  it("does not take an older save's answer for the refresh that failed meanwhile", async () => {
    const requests = holdRequests();
    const loading = store().ensureLoaded(env);
    requests.loads[0]!.reply(answer([bookmark("a"), bookmark("b")]));
    await loading;

    const moved = store().reorderPinned(env, ["b", "a"]);
    const first = await requests.nextSave(0);
    const failing = store().reload(env);
    const queued = store().togglePinBookmark(env, "a");
    requests.loads[1]!.reply(failure);
    await failing;
    // Whatever else is sent succeeds, so a wrongly sent change shows instead of hanging.
    mocks.saveBrowserBookmarks.mockImplementation(async (_env, items) => answer(items));
    first.reply(answer(first.items));
    expect(await moved).toBe(true);
    expect(await queued).toBe(false);
    expect(mocks.saveBrowserBookmarks).toHaveBeenCalledTimes(1);
    expect(pinned()).toEqual(["b*", "a*"]);
  });

  it("still knows the refresh failed when the older save answers with nothing queued", async () => {
    const requests = holdRequests();
    const loading = store().ensureLoaded(env);
    requests.loads[0]!.reply(answer([bookmark("a"), bookmark("b")]));
    await loading;

    const moved = store().reorderPinned(env, ["b", "a"]);
    const first = await requests.nextSave(0);
    const failing = store().reload(env);
    requests.loads[1]!.reply(failure);
    await failing;
    mocks.saveBrowserBookmarks.mockImplementation(async (_env, items) => answer(items));
    first.reply(answer(first.items));
    expect(await moved).toBe(true);
    expect(await store().togglePinBookmark(env, "a")).toBe(false);
    expect(mocks.saveBrowserBookmarks).toHaveBeenCalledTimes(1);
    expect(pinned()).toEqual(["b*", "a*"]);
  });

  it("refuses a change queued before a failed refresh even once a later one succeeds", async () => {
    const requests = holdRequests();
    const loading = store().ensureLoaded(env);
    requests.loads[0]!.reply(answer([bookmark("a"), bookmark("b")]));
    await loading;

    const moved = store().reorderPinned(env, ["b", "a"]);
    const first = await requests.nextSave(0);
    const failing = store().reload(env);
    const queued = store().togglePinBookmark(env, "a");
    requests.loads[1]!.reply(failure);
    await failing;
    const retried = store().reload(env);
    requests.loads[2]!.reply(answer([bookmark("a"), bookmark("b")]));
    await retried;
    // Made after the list was read again, so this one stands.
    const later = store().togglePinBookmark(env, "b");
    mocks.saveBrowserBookmarks.mockImplementation(async (_env, items) => answer(items));
    first.reply(answer(first.items));
    expect(await moved).toBe(true);
    expect(await queued).toBe(false);
    requests.loads[3]?.reply(answer(first.items));
    expect(await later).toBe(true);
    expect(pinned()).toEqual(["b", "a*"]);
  });

  it.each(["before", "after"])(
    "keeps a recovered bookmark when retrying %s an older save answers",
    async (timing) => {
      const [a, b, c] = [bookmark("a"), bookmark("b"), bookmark("c")];
      const requests = holdRequests();
      const loading = store().ensureLoaded(envE);
      requests.loads[0]!.reply(answer([b, a]));
      await loading;
      const moved = store().reorderPinned(envE, ["a", "b"]);
      const first = await requests.nextSave(0);
      const away = store().ensureLoaded(envF);
      requests.loads[1]!.reply(answer([]));
      await away;

      // The first save has reached the server and another device has added c.
      const returning = store().ensureLoaded(envE);
      requests.loads[2]!.reply(failure);
      await returning;
      expect(await store().reorderPinned(envE, ["b", "a"])).toBe(false);
      const recovery = store().reload(envE);
      requests.loads[3]!.reply(answer([a, b, c]));
      await recovery;
      expect(pinned(envE)).toEqual(["a*", "b*", "c*"]);

      const retry = () => store().reorderPinned(envE, ["b", "a", "c"]);
      const queued = timing === "before" ? retry() : undefined;
      first.reply(answer(first.items));
      expect(await moved).toBe(true);
      const retried = queued ?? retry();
      expect(pinned(envE)).toEqual(["b*", "a*", "c*"]);
      expect(requests.saves).toHaveLength(1);
      requests.loads[4]!.reply(answer([a, b, c]));
      const second = await requests.nextSave(1);
      expect(second.items).toEqual([b, a, c]);
      second.reply(answer(second.items));
      expect(await retried).toBe(true);
    },
  );

  it("reads again when a save finished during the read, so nothing it saw is lost", async () => {
    const [a, b, c] = [bookmark("a"), bookmark("b"), bookmark("c")];
    const requests = holdRequests();
    const loading = store().ensureLoaded(env);
    requests.loads[0]!.reply(answer([a, b]));
    await loading;

    const moved = store().reorderPinned(env, ["b", "a"]);
    const first = await requests.nextSave(0);
    const reading = store().reload(env);
    first.reply(answer(first.items));
    await moved;
    // Another device added c between the save and this read.
    requests.loads[1]!.reply(answer([b, a, c]));
    await reading;
    expect(pinned()).toEqual(["b*", "a*"]);
    const unpinned = store().togglePinBookmark(env, "a");
    requests.loads[2]?.reply(answer([b, a, c]));
    const second = await requests.nextSave(1);
    expect(second.items.map((item) => item.id)).toEqual(["b", "a", "c"]);
    second.reply(answer(second.items));
    await unpinned;
    expect(pinned()).toEqual(["b*", "a", "c*"]);
  });

  /** 切走再切回，刷新结果先于保存回执返回。 */
  async function readDuringSave(change: () => Promise<unknown>) {
    const requests = holdRequests();
    const loading = store().ensureLoaded(envE);
    requests.loads[0]!.reply(answer([bookmark("a"), bookmark("b")]));
    await loading;
    const changed = change();
    const save = await requests.nextSave(0);
    const away = store().ensureLoaded(envF);
    requests.loads[1]!.reply(answer([]));
    await away;
    const returning = store().ensureLoaded(envE);
    return {
      requests,
      changed,
      save,
      readAnswers: async (items: ReadonlyArray<BrowserBookmark>, degraded = false) => {
        requests.loads[2]!.reply({ ok: true, payload: { version: 1, items, degraded } });
        await returning;
      },
    };
  }

  it.each(["读取", "保存"])("%s先返回时，旧的损坏警告不覆盖已修复的清单", async (first) => {
    const { requests, save, changed, readAnswers } = await readDuringSave(() =>
      store().addBookmark(envE, bookmark("d")),
    );
    const read = () => readAnswers([bookmark("a"), bookmark("b")], true);
    if (first === "读取") await read();
    save.reply(answer(save.items));
    await changed;
    if (first === "保存") await read();
    requests.loads[3]!.reply(failure);
    await vi.waitFor(() => expect(listIn(envE).error).toBe(failure.message));
    expect(listIn(envE).items).toEqual(save.items);
    expect(listIn(envE).degraded).toBe(false);
  });

  const starred = "https://d.example.test/";
  it.each([
    ["an order", () => store().reorderPinned(envE, ["b", "a"])],
    ["a new bookmark", () => store().addBookmark(envE, bookmark("d"))],
    ["a star", () => store().toggleUrlBookmark(envE, { url: starred })],
    ["an edit", () => store().updateBookmark(envE, "a", { ...bookmark("a"), title: "New" })],
    ["an unpinning", () => store().togglePinBookmark(envE, "a")],
    ["a removal", () => store().removeBookmark(envE, "a")],
  ])("keeps %s that was saved while the list was being read", async (_name, change) => {
    // 服务端先读后写，后续重读失败。
    const older = await readDuringSave(change);
    const { items } = older.save;
    await older.readAnswers([bookmark("a"), bookmark("b")]);
    older.save.reply(answer(items));
    await older.changed;
    expect(listIn(envE).items).toEqual(items);
    older.requests.loads[3]!.reply(failure);
    await vi.waitFor(() => expect(listIn(envE).error).toBe(failure.message));
    expect(listIn(envE).items).toEqual(items);
    // 只供显示，不能据此保存。
    expect(await store().addBookmark(envE, bookmark("e"))).toBe(false);
    expect(older.requests.saves).toHaveLength(1);
    expect(listIn(envE).items).toEqual(items);
    older.requests.loads[4]!.reply(answer([...items, bookmark("c")]));
    await vi.waitFor(() => expect(listIn(envE).items).toEqual([...items, bookmark("c")]));

    // 服务端先保存，另一端新增 c 后才读取。
    store().resetForTest();
    const newer = await readDuringSave(change);
    const withC = [...newer.save.items, bookmark("c")];
    await newer.readAnswers(withC);
    expect(listIn(envE).items).toEqual(withC);
    newer.save.reply(answer(newer.save.items));
    await newer.changed;
    expect(listIn(envE).items).toEqual(withC);
    newer.requests.loads[3]!.reply(failure);
    await vi.waitFor(() => expect(listIn(envE).error).toBe(failure.message));
    expect(listIn(envE).items).toEqual(withC);
  });

  it("takes a star back, rather than adding a second one, while the list is read again", async () => {
    const { requests, changed, save, readAnswers } = await readDuringSave(() =>
      store().toggleUrlBookmark(envE, { url: starred }),
    );
    await readAnswers([bookmark("a"), bookmark("b")]);
    save.reply(answer(save.items));
    await changed;
    const again = store().toggleUrlBookmark(envE, { url: starred });
    requests.loads[3]!.reply(answer([...save.items, bookmark("c")]));
    const second = await requests.nextSave(1);
    second.reply(answer(second.items));
    expect(await again).toMatchObject({ ok: true, bookmarked: false });
    expect(pinned(envE)).toEqual(["a*", "b*", "c*"]);
  });

  it("取消星标时保留刷新后已换网址或账号的同编号书签", async () => {
    const requests = holdRequests();
    const loading = store().ensureLoaded(env);
    const a = bookmark("a");
    const b = bookmark("b");
    requests.loads[0]!.reply(answer([a, b]));
    await loading;
    const profile = { profileId: "default", defaultProfileId: "default" };
    const reading = store().reload(env);
    const removeA = store().toggleUrlBookmark(env, { url: a.url, profile });
    const removeB = store().toggleUrlBookmark(env, { url: b.url, profile });
    const refreshed = [
      { ...bookmark("c"), id: a.id },
      { ...b, profileId: "work" },
    ];
    mocks.saveBrowserBookmarks.mockImplementation(async (_env, items) => answer(items));
    requests.loads[1]!.reply(answer(refreshed));
    await reading;
    await Promise.all([removeA, removeB]);
    expect(listIn().items).toEqual(refreshed);
    expect(mocks.saveBrowserBookmarks).not.toHaveBeenCalled();
  });

  it("取消的书签已在另一端消失时不报告删除成功", async () => {
    const requests = holdRequests();
    const loading = store().ensureLoaded(env);
    requests.loads[0]!.reply(answer([bookmark("d")]));
    await loading;
    const reading = store().reload(env);
    const removed = store().toggleUrlBookmark(env, { url: starred });
    requests.loads[1]!.reply(answer([]));
    await reading;
    expect(await removed).toMatchObject({ ok: false, bookmarked: false });
    expect(requests.saves).toHaveLength(0);
  });

  it("取消星标只移除原书签，保留同网址副本和刷新中新出现的书签", async () => {
    const requests = holdRequests();
    const loading = store().ensureLoaded(env);
    const original = bookmark("d");
    const copy = { ...original, id: "copy" };
    requests.loads[0]!.reply(answer([original, copy]));
    await loading;
    const removed = store().toggleUrlBookmark(env, { url: starred });
    const save = await requests.nextSave(0);
    expect(save.items).toEqual([copy]);
    const reading = store().reload(env);
    const synced = [copy, bookmark("c")];
    requests.loads[1]!.reply(answer(synced));
    await reading;
    expect(listIn().items).toEqual(synced);
    save.reply(answer(save.items));
    await removed;
    requests.loads[2]!.reply(failure);
    await vi.waitFor(() => expect(listIn().error).toBe(failure.message));
    expect(listIn().items).toEqual(synced);
  });

  it("does not star a page twice when the list being read already has it", async () => {
    const requests = holdRequests();
    const loading = store().ensureLoaded(env);
    requests.loads[0]!.reply(answer([bookmark("a")]));
    await loading;
    const account = (profileId: string) => ({ profileId, defaultProfileId: "default" });

    // 另一端已用默认账号收藏 d。
    const reading = store().reload(env);
    const star = store().toggleUrlBookmark(env, { url: starred, profile: account("default") });
    const otherAccount = store().toggleUrlBookmark(env, { url: starred, profile: account("work") });
    const otherPage = store().toggleUrlBookmark(env, { url: `${starred}page` });
    mocks.saveBrowserBookmarks.mockImplementation(async (_env, items) => answer(items));
    requests.loads[1]!.reply(answer([bookmark("a"), bookmark("d")]));
    await reading;
    expect(await star).toMatchObject({ ok: true, bookmarked: true });
    expect(await otherAccount).toMatchObject({ ok: true, bookmarked: true });
    expect(await otherPage).toMatchObject({ ok: true, bookmarked: true });
    expect(mocks.saveBrowserBookmarks).toHaveBeenCalledTimes(2);
    expect(listIn().items.map((item) => [item.url, item.profileId])).toEqual([
      ["https://a.example.test/", undefined],
      [starred, undefined],
      [starred, "work"],
      [`${starred}page`, undefined],
    ]);

    expect(
      await store().toggleUrlBookmark(env, { url: starred, profile: account("default") }),
    ).toMatchObject({ ok: true, bookmarked: false });
    expect(listIn().items.map((item) => item.url)).toEqual([
      "https://a.example.test/",
      starred,
      `${starred}page`,
    ]);
  });
});
