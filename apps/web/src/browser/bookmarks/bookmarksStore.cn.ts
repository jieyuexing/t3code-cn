import { getMessages, msg } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Equal from "effect/Equal";
import { create } from "zustand";

import { toastManager } from "~/components/ui/toast";
import { randomUUID } from "~/lib/utils";

import {
  deriveBookmarkTitle,
  findBookmarkForUrl,
  hostsForUrl,
  normalizeBookmarkHosts,
  normalizeBookmarkUrl,
  reorderPinnedBookmarks,
  type BrowserBookmark,
} from "./bookmarkLogic.cn";
import { fetchBrowserBookmarks, saveBrowserBookmarks } from "./bookmarksClient.cn";

/** One environment's bookmarks as shown: its server's last answer plus the changes being saved. */
export interface BookmarkList {
  readonly items: ReadonlyArray<BrowserBookmark>;
  readonly degraded: boolean;
  readonly loaded: boolean;
  readonly loading: boolean;
  readonly saving: boolean;
  /** Why the last read failed. The list can still be used, but is too old to save over. */
  readonly error: string | null;
}

export const EMPTY_BOOKMARK_LIST: BookmarkList = {
  items: [],
  degraded: false,
  loaded: false,
  loading: false,
  saving: false,
  error: null,
};

interface BookmarkInput {
  readonly title: string;
  readonly url: string;
  readonly hosts?: ReadonlyArray<string>;
  readonly profileId?: string | undefined;
  readonly pinToSidebar?: boolean | undefined;
}

/**
 * Bookmarks kept apart per environment, so no list can be read or written as another's. Every
 * method takes the environment the list belongs to; `useBrowserBookmarks` says which one that is.
 */
export interface BrowserBookmarksState {
  readonly byEnvironmentId: Readonly<Record<string, BookmarkList>>;
  /** Fetches the list the first time, after a failure, and on coming back from another one. */
  readonly ensureLoaded: (environmentId: EnvironmentId) => Promise<void>;
  readonly reload: (environmentId: EnvironmentId) => Promise<void>;
  readonly addBookmark: (
    environmentId: EnvironmentId,
    input: BookmarkInput & { readonly id?: string },
  ) => Promise<boolean>;
  readonly updateBookmark: (
    environmentId: EnvironmentId,
    id: string,
    input: BookmarkInput,
  ) => Promise<boolean>;
  readonly removeBookmark: (environmentId: EnvironmentId, id: string) => Promise<boolean>;
  readonly togglePinBookmark: (environmentId: EnvironmentId, id: string) => Promise<boolean>;
  /** Saves the pinned bookmarks in this order, leaving the unpinned ones where they are. */
  readonly reorderPinned: (
    environmentId: EnvironmentId,
    orderedIds: ReadonlyArray<string>,
  ) => Promise<boolean>;
  readonly toggleUrlBookmark: (
    environmentId: EnvironmentId,
    input: {
      readonly url: string;
      readonly title?: string | null;
      /** The tab's account; a bookmark made from a non-default account opens in it. */
      readonly profile?: { readonly profileId: string; readonly defaultProfileId: string };
    },
  ) => Promise<{ readonly ok: boolean; readonly bookmarked: boolean; readonly title: string }>;
  readonly resetForTest: () => void;
}

/**
 * 同一改动可用于显示和保存。已生效的改动应保持清单不变，目标失效时返回 null。
 */
type Change = (items: ReadonlyArray<BrowserBookmark>) => ReadonlyArray<BrowserBookmark> | null;

/** What saving one environment's list needs beyond what is shown. */
interface Ledger {
  /** 服务端已确认的清单，作为保存的依据。 */
  confirmed: ReadonlyArray<BrowserBookmark>;
  /** 重读成功前的临时显示，不能据此保存。 */
  provisional: ReadonlyArray<BrowserBookmark> | null;
  pending: ReadonlyArray<{ readonly change: Change }>;
  /** 同一环境的读取和保存共用计数，响应先后不能说明服务端写入顺序。 */
  revision: number;
  /** Failed reads, so a change that was waiting for one is not saved over the older list. */
  failedLoads: number;
  load: Promise<void> | null;
  queue: Promise<unknown>;
}

const ledgers = new Map<EnvironmentId, Ledger>();
let lastRequested: EnvironmentId | null = null;

function ledgerOf(environmentId: EnvironmentId): Ledger {
  const existing = ledgers.get(environmentId);
  if (existing) return existing;
  const ledger = {
    confirmed: [],
    provisional: null,
    pending: [],
    revision: 0,
    failedLoads: 0,
    load: null,
    queue: Promise.resolve(),
  };
  ledgers.set(environmentId, ledger);
  return ledger;
}

const listOf = (environmentId: EnvironmentId): BookmarkList =>
  useBrowserBookmarksStore.getState().byEnvironmentId[environmentId] ?? EMPTY_BOOKMARK_LIST;

function updateList(environmentId: EnvironmentId, patch: Partial<BookmarkList>) {
  const list = { ...listOf(environmentId), ...patch };
  useBrowserBookmarksStore.setState((state) => ({
    byEnvironmentId: { ...state.byEnvironmentId, [environmentId]: list },
  }));
}

/** 在当前显示的清单上叠加尚未保存的改动。 */
function showLedger(environmentId: EnvironmentId, patch: Partial<BookmarkList> = {}) {
  const { confirmed, provisional, pending } = ledgerOf(environmentId);
  updateList(environmentId, {
    ...patch,
    items: pending.reduce((items, { change }) => change(items) ?? items, provisional ?? confirmed),
    saving: pending.length > 0,
  });
}

/** 请求期间已有其他成功响应时，保留当前清单并在交错结束后重读。 */
function acceptList(
  ledger: Ledger,
  startedAt: number,
  items: ReadonlyArray<BrowserBookmark>,
): boolean {
  const current = startedAt === ledger.revision;
  ledger.revision += 1;
  if (current) {
    ledger.confirmed = items;
    ledger.provisional = null;
  }
  return current;
}

/** 判断读到的清单是否已含这项改动，删除后找不到目标也算已生效。 */
function hasChange(
  change: Change,
  read: ReadonlyArray<BrowserBookmark>,
  saved: ReadonlyArray<BrowserBookmark>,
): boolean {
  const again = change(read);
  return again === null ? change(saved) === null : Equal.equals(again, read);
}

function load(environmentId: EnvironmentId): Promise<void> {
  const ledger = ledgerOf(environmentId);
  if (ledger.load) return ledger.load;
  updateList(environmentId, { loading: true, error: null });
  const startedAt = ledger.revision;
  let overtaken = false;
  const promise = fetchBrowserBookmarks(environmentId)
    .then((outcome) => {
      if (!outcome.ok) {
        ledger.failedLoads += 1;
        updateList(environmentId, { loading: false, error: outcome.message });
        return;
      }
      overtaken = !acceptList(ledger, startedAt, outcome.payload.items);
      showLedger(environmentId, {
        ...(!overtaken ? { degraded: outcome.payload.degraded } : {}),
        loaded: true,
        loading: false,
        error: null,
      });
    })
    .finally(() => {
      ledger.load = null;
      // It may be older than that save or hold what another device added after it: ask again.
      if (overtaken) void load(environmentId);
    });
  ledger.load = promise;
  return promise;
}

function buildNormalizedBookmark(
  input: BookmarkInput & { readonly id: string },
): BrowserBookmark | null {
  const normalizedUrl = normalizeBookmarkUrl(input.url);
  const title = input.title.trim();
  if (normalizedUrl === null || title.length === 0) return null;
  const hosts = normalizeBookmarkHosts(input.hosts ?? [], normalizedUrl);
  if (hosts === null) return null;
  const profileId = input.profileId?.trim() || undefined;
  return {
    id: input.id,
    title,
    url: normalizedUrl,
    hosts,
    ...(profileId === undefined ? {} : { profileId }),
    ...(input.pinToSidebar === undefined ? {} : { pinToSidebar: input.pinToSidebar }),
  };
}

async function reportSaveFailure(description: string) {
  const resolve = await getMessages();
  toastManager.add({
    type: "error",
    title: resolve(msg("Could not save bookmarks")),
    description,
  });
}

/** Turns a change down for want of the server's current list, and asks for that list again. */
async function refuseChange(environmentId: EnvironmentId): Promise<false> {
  void load(environmentId);
  const resolve = await getMessages();
  await reportSaveFailure(resolve(msg("Bookmarks are still loading. Try again.")));
  return false;
}

/**
 * Changes the list on screen and saves it to its environment. Saves of one environment run one at
 * a time, each sending the server's own list plus its change, so a failure undoes only itself. A
 * save replaces the whole list, so none is sent after a failed read until another one succeeds.
 */
async function commitChange(environmentId: EnvironmentId, change: Change): Promise<boolean> {
  const list = listOf(environmentId);
  if (!list.loaded || list.error !== null) return refuseChange(environmentId);
  if (change(list.items) === null) return false;

  const ledger = ledgerOf(environmentId);
  const entry = { change };
  const { failedLoads } = ledger;
  ledger.pending = [...ledger.pending, entry];
  showLedger(environmentId);
  const settle = (patch?: Partial<BookmarkList>) => {
    ledger.pending = ledger.pending.filter((other) => other !== entry);
    showLedger(environmentId, patch);
  };

  const saved = ledger.queue.then(async () => {
    // A list still being refreshed may miss what another device saved.
    while (ledger.load !== null && ledger.failedLoads === failedLoads) await ledger.load;
    if (ledger.failedLoads !== failedLoads) {
      settle();
      return refuseChange(environmentId);
    }
    const next = change(ledger.confirmed);
    // An earlier save this change built on failed.
    if (next === null) {
      settle();
      return false;
    }
    // 刷新后的清单已符合用户意图，无需再写。
    if (next === ledger.confirmed) {
      settle();
      return true;
    }
    const startedAt = ledger.revision;
    const outcome = await saveBrowserBookmarks(environmentId, next);
    if (!outcome.ok) {
      await reportSaveFailure(outcome.message);
      settle();
      return false;
    }
    const { items } = outcome.payload;
    const current = acceptList(ledger, startedAt, items);
    // 读取和保存交错时，先显示已保存的改动，重读后再确认最新状态。
    const showSaved = current || !hasChange(change, ledger.confirmed, items);
    if (!current && showSaved) ledger.provisional = items;
    settle(showSaved ? { degraded: outcome.payload.degraded } : undefined);
    if (!current) void load(environmentId);
    return true;
  });
  ledger.queue = saved.catch(() => undefined);
  return saved;
}

export const useBrowserBookmarksStore = create<BrowserBookmarksState>()((set) => ({
  byEnvironmentId: {},
  ensureLoaded: async (environmentId) => {
    const { loaded, error } = listOf(environmentId);
    const cameBack = lastRequested !== environmentId;
    lastRequested = environmentId;
    if (loaded && error === null && !cameBack) return;
    await load(environmentId);
  },
  reload: load,
  addBookmark: async (environmentId, input) => {
    const bookmark = buildNormalizedBookmark({ ...input, id: input.id?.trim() || randomUUID() });
    if (bookmark === null) return false;
    return commitChange(environmentId, (current) =>
      current.some((item) => Equal.equals(item, bookmark))
        ? current
        : [...current.filter((item) => item.id !== bookmark.id), bookmark],
    );
  },
  updateBookmark: async (environmentId, id, input) => {
    const updated = buildNormalizedBookmark({ ...input, id });
    if (updated === null) return false;
    return commitChange(environmentId, (current) =>
      current.some((item) => item.id === id)
        ? current.map((item) => (item.id === id ? updated : item))
        : null,
    );
  },
  removeBookmark: (environmentId, id) =>
    commitChange(environmentId, (current) =>
      current.some((item) => item.id === id) ? current.filter((item) => item.id !== id) : null,
    ),
  togglePinBookmark: (environmentId, id) => {
    // Decided now, so replaying over a list where an earlier save failed cannot flip it back.
    const pinToSidebar =
      listOf(environmentId).items.find((item) => item.id === id)?.pinToSidebar !== true;
    return commitChange(environmentId, (current) =>
      current.some((item) => item.id === id)
        ? current.map((item) => (item.id === id ? { ...item, pinToSidebar } : item))
        : null,
    );
  },
  reorderPinned: (environmentId, orderedIds) =>
    commitChange(environmentId, (current) => reorderPinnedBookmarks(current, orderedIds)),
  toggleUrlBookmark: async (environmentId, { url, title, profile }) => {
    const normalizedUrl = normalizeBookmarkUrl(url);
    if (normalizedUrl === null) {
      return { ok: false, bookmarked: false, title: "" };
    }
    // 等待刷新期间，同一编号的书签可能已换网址或账号。保存时重新匹配。
    const starOf = (items: ReadonlyArray<BrowserBookmark>) =>
      findBookmarkForUrl(items, normalizedUrl, profile);
    const existing = starOf(listOf(environmentId).items);
    if (existing !== null) {
      const ok = await commitChange(environmentId, (current) => {
        // 手动添加的同网址副本是独立书签，不能在重放时改删另一条。
        const target = current.find((item) => item.id === existing.id);
        if (!target || !starOf([target])) return null;
        return current.filter((item) => item !== target);
      });
      return {
        ok,
        bookmarked: !ok && starOf(listOf(environmentId).items) !== null,
        title: existing.title,
      };
    }
    const resolvedTitle = deriveBookmarkTitle(title, normalizedUrl);
    const added = buildNormalizedBookmark({
      id: randomUUID(),
      title: resolvedTitle,
      url: normalizedUrl,
      hosts: hostsForUrl(normalizedUrl),
      ...(profile && profile.profileId !== profile.defaultProfileId
        ? { profileId: profile.profileId }
        : {}),
      pinToSidebar: false,
    });
    if (added === null) return { ok: false, bookmarked: false, title: resolvedTitle };
    const ok = await commitChange(environmentId, (current) =>
      starOf(current) === null ? [...current, added] : current,
    );
    return { ok, bookmarked: ok, title: resolvedTitle };
  },
  resetForTest: () => {
    ledgers.clear();
    lastRequested = null;
    set({ byEnvironmentId: {} });
  },
}));
