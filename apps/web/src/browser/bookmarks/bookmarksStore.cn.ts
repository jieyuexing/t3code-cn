import { getMessages, msg } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { create } from "zustand";

import { toastManager } from "~/components/ui/toast";
import { environmentCatalog } from "~/connection/catalog";
import { randomUUID } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { readPreparedConnection } from "~/state/session";

import {
  deriveBookmarkTitle,
  findBookmarkForUrl,
  hostsForUrl,
  normalizeBookmarkHosts,
  normalizeBookmarkUrl,
  type BrowserBookmark,
} from "./bookmarkLogic.cn";
import { fetchBrowserBookmarks, saveBrowserBookmarks } from "./bookmarksClient.cn";

export interface BrowserBookmarksState {
  readonly environmentId: EnvironmentId | null;
  readonly items: ReadonlyArray<BrowserBookmark>;
  readonly confirmedItems: ReadonlyArray<BrowserBookmark>;
  readonly degraded: boolean;
  readonly loaded: boolean;
  readonly loading: boolean;
  readonly saving: boolean;
  readonly error: string | null;
  readonly ensureLoaded: (preferredEnvironmentId?: EnvironmentId | null) => Promise<void>;
  readonly reload: (preferredEnvironmentId?: EnvironmentId | null) => Promise<void>;
  readonly addBookmark: (
    input: {
      readonly id?: string;
      readonly title: string;
      readonly url: string;
      readonly hosts?: ReadonlyArray<string>;
      readonly profileId?: string | undefined;
      readonly pinToSidebar?: boolean | undefined;
    },
    preferredEnvironmentId?: EnvironmentId | null,
  ) => Promise<boolean>;
  readonly updateBookmark: (
    id: string,
    patch: {
      readonly title: string;
      readonly url: string;
      readonly hosts?: ReadonlyArray<string>;
      readonly profileId?: string | undefined;
      readonly pinToSidebar?: boolean | undefined;
    },
    preferredEnvironmentId?: EnvironmentId | null,
  ) => Promise<boolean>;
  readonly removeBookmark: (
    id: string,
    preferredEnvironmentId?: EnvironmentId | null,
  ) => Promise<boolean>;
  readonly togglePinBookmark: (
    id: string,
    preferredEnvironmentId?: EnvironmentId | null,
  ) => Promise<boolean>;
  readonly toggleUrlBookmark: (input: {
    readonly url: string;
    readonly title?: string | null;
    readonly preferredEnvironmentId?: EnvironmentId | null;
    /** The tab's account; a bookmark made from a non-default account opens in it. */
    readonly profile?: { readonly profileId: string; readonly defaultProfileId: string };
  }) => Promise<{ readonly ok: boolean; readonly bookmarked: boolean; readonly title: string }>;
  readonly resetForTest: () => void;
}

function resolveBookmarksEnvironmentId(
  preferredEnvironmentId?: EnvironmentId | null,
): EnvironmentId | null {
  const localEnvironmentId = appAtomRegistry.get(localEnvironmentIdAtom);
  if (localEnvironmentId !== null) return localEnvironmentId;
  if (preferredEnvironmentId && readPreparedConnection(preferredEnvironmentId) !== null) {
    return preferredEnvironmentId;
  }
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  for (const environmentId of catalog.entries.keys()) {
    if (readPreparedConnection(environmentId) !== null) return environmentId;
  }
  return preferredEnvironmentId ?? null;
}

let inFlightLoad: {
  readonly environmentId: EnvironmentId;
  readonly promise: Promise<void>;
} | null = null;
let writeQueue: Promise<void> = Promise.resolve();
let pendingWrites = 0;
let envSubscribed = false;
let lastPreferredEnv: EnvironmentId | null = null;

function ensureEnvironmentSubscription() {
  if (envSubscribed || typeof window === "undefined") return;
  envSubscribed = true;
  const triggerRefresh = () => {
    const target = resolveBookmarksEnvironmentId(lastPreferredEnv);
    if (target === null) return;
    const state = useBrowserBookmarksStore.getState();
    if (state.environmentId !== target && (!state.loaded || state.environmentId === null)) {
      void state.ensureLoaded(lastPreferredEnv);
    }
  };
  appAtomRegistry.subscribe(localEnvironmentIdAtom, triggerRefresh);
  appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, triggerRefresh);
}

async function loadForEnvironment(
  environmentId: EnvironmentId,
  options: { readonly force?: boolean } = {},
): Promise<void> {
  const state = useBrowserBookmarksStore.getState();
  if (!options.force && state.loaded && state.environmentId === environmentId && !state.error) {
    return;
  }
  if (inFlightLoad && inFlightLoad.environmentId === environmentId) {
    return inFlightLoad.promise;
  }

  useBrowserBookmarksStore.setState({ loading: true, error: null });
  const promise = (async () => {
    const outcome = await fetchBrowserBookmarks(environmentId);
    if (!outcome.ok) {
      useBrowserBookmarksStore.setState({
        environmentId,
        loading: false,
        error: outcome.message,
      });
      return;
    }
    useBrowserBookmarksStore.setState({
      environmentId,
      items: outcome.payload.items,
      confirmedItems: outcome.payload.items,
      degraded: outcome.payload.degraded,
      loaded: true,
      loading: false,
      error: null,
    });
  })().finally(() => {
    if (inFlightLoad?.promise === promise) inFlightLoad = null;
  });

  inFlightLoad = { environmentId, promise };
  return promise;
}

function buildNormalizedBookmark(input: {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly hosts?: ReadonlyArray<string>;
  readonly profileId?: string | undefined;
  readonly pinToSidebar?: boolean | undefined;
}): BrowserBookmark | null {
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

function commitBookmarksMutation(
  computeNext: (current: ReadonlyArray<BrowserBookmark>) => ReadonlyArray<BrowserBookmark> | null,
  preferredEnvironmentId?: EnvironmentId | null,
): Promise<boolean> {
  if (preferredEnvironmentId) lastPreferredEnv = preferredEnvironmentId;
  ensureEnvironmentSubscription();

  const previousItems = useBrowserBookmarksStore.getState().items;
  const optimistic = computeNext(previousItems);
  if (optimistic === null) return Promise.resolve(false);

  pendingWrites += 1;
  useBrowserBookmarksStore.setState({ items: optimistic, saving: true });

  const task = writeQueue.then(async () => {
    const resolve = await getMessages();
    const targetEnvironmentId =
      resolveBookmarksEnvironmentId(preferredEnvironmentId) ??
      useBrowserBookmarksStore.getState().environmentId;

    if (targetEnvironmentId === null) {
      pendingWrites = Math.max(0, pendingWrites - 1);
      useBrowserBookmarksStore.setState((state) => ({
        items: pendingWrites === 0 ? state.confirmedItems : state.items,
        saving: pendingWrites > 0,
      }));
      toastManager.add({
        type: "error",
        title: resolve(msg("Could not save bookmarks")),
        description: resolve(msg("No connected environment is available.")),
      });
      return false;
    }

    const latestItems = useBrowserBookmarksStore.getState().items;
    const outcome = await saveBrowserBookmarks(targetEnvironmentId, latestItems);
    pendingWrites = Math.max(0, pendingWrites - 1);

    if (!outcome.ok) {
      useBrowserBookmarksStore.setState((state) => ({
        items: pendingWrites === 0 ? state.confirmedItems : state.items,
        saving: pendingWrites > 0,
      }));
      toastManager.add({
        type: "error",
        title: resolve(msg("Could not save bookmarks")),
        description: outcome.message,
      });
      return false;
    }

    useBrowserBookmarksStore.setState({
      environmentId: targetEnvironmentId,
      items: outcome.payload.items,
      confirmedItems: outcome.payload.items,
      degraded: outcome.payload.degraded,
      loaded: true,
      error: null,
      saving: pendingWrites > 0,
    });
    return true;
  });

  writeQueue = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}

const INITIAL_STATE = {
  environmentId: null as EnvironmentId | null,
  items: [] as ReadonlyArray<BrowserBookmark>,
  confirmedItems: [] as ReadonlyArray<BrowserBookmark>,
  degraded: false,
  loaded: false,
  loading: false,
  saving: false,
  error: null as string | null,
};

export const useBrowserBookmarksStore = create<BrowserBookmarksState>()((set, get) => ({
  ...INITIAL_STATE,
  ensureLoaded: async (preferredEnvironmentId) => {
    if (preferredEnvironmentId) lastPreferredEnv = preferredEnvironmentId;
    ensureEnvironmentSubscription();
    const target = resolveBookmarksEnvironmentId(preferredEnvironmentId);
    if (target === null) return;
    await loadForEnvironment(target);
  },
  reload: async (preferredEnvironmentId) => {
    if (preferredEnvironmentId) lastPreferredEnv = preferredEnvironmentId;
    ensureEnvironmentSubscription();
    const target = resolveBookmarksEnvironmentId(preferredEnvironmentId);
    if (target === null) return;
    await loadForEnvironment(target, { force: true });
  },
  addBookmark: async (input, preferredEnvironmentId) => {
    const bookmark = buildNormalizedBookmark({
      id: input.id?.trim() || randomUUID(),
      title: input.title,
      url: input.url,
      ...(input.hosts === undefined ? {} : { hosts: input.hosts }),
      ...(input.profileId === undefined ? {} : { profileId: input.profileId }),
      ...(input.pinToSidebar === undefined ? {} : { pinToSidebar: input.pinToSidebar }),
    });
    if (bookmark === null) return false;
    return commitBookmarksMutation(
      (current) => [...current.filter((item) => item.id !== bookmark.id), bookmark],
      preferredEnvironmentId,
    );
  },
  updateBookmark: async (id, patch, preferredEnvironmentId) => {
    const updated = buildNormalizedBookmark({
      id,
      title: patch.title,
      url: patch.url,
      ...(patch.hosts === undefined ? {} : { hosts: patch.hosts }),
      ...(patch.profileId === undefined ? {} : { profileId: patch.profileId }),
      ...(patch.pinToSidebar === undefined ? {} : { pinToSidebar: patch.pinToSidebar }),
    });
    if (updated === null) return false;
    return commitBookmarksMutation((current) => {
      if (!current.some((item) => item.id === id)) return null;
      return current.map((item) => (item.id === id ? updated : item));
    }, preferredEnvironmentId);
  },
  removeBookmark: async (id, preferredEnvironmentId) =>
    commitBookmarksMutation(
      (current) =>
        current.some((item) => item.id === id) ? current.filter((item) => item.id !== id) : null,
      preferredEnvironmentId,
    ),
  togglePinBookmark: async (id, preferredEnvironmentId) =>
    commitBookmarksMutation((current) => {
      if (!current.some((item) => item.id === id)) return null;
      return current.map((item) =>
        item.id === id ? { ...item, pinToSidebar: item.pinToSidebar !== true } : item,
      );
    }, preferredEnvironmentId),
  toggleUrlBookmark: async ({ url, title, preferredEnvironmentId, profile }) => {
    const normalizedUrl = normalizeBookmarkUrl(url);
    if (normalizedUrl === null) {
      return { ok: false, bookmarked: false, title: "" };
    }
    const current = get().items;
    const existing = findBookmarkForUrl(current, normalizedUrl, profile);
    if (existing !== null) {
      const ok = await get().removeBookmark(existing.id, preferredEnvironmentId);
      return { ok, bookmarked: !ok, title: existing.title };
    }
    const resolvedTitle = deriveBookmarkTitle(title, normalizedUrl);
    const ok = await get().addBookmark(
      {
        title: resolvedTitle,
        url: normalizedUrl,
        hosts: hostsForUrl(normalizedUrl),
        ...(profile && profile.profileId !== profile.defaultProfileId
          ? { profileId: profile.profileId }
          : {}),
        pinToSidebar: false,
      },
      preferredEnvironmentId,
    );
    return { ok, bookmarked: ok, title: resolvedTitle };
  },
  resetForTest: () => {
    inFlightLoad = null;
    writeQueue = Promise.resolve();
    pendingWrites = 0;
    lastPreferredEnv = null;
    set(INITIAL_STATE);
  },
}));
