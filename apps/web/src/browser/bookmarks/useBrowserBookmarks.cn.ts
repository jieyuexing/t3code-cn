import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { usePreparedConnection } from "~/state/session";

import {
  EMPTY_BOOKMARK_LIST,
  useBrowserBookmarksStore,
  type BookmarkList,
} from "./bookmarksStore.cn";

/**
 * The bookmarks a browser of `environmentId` works with, and `owner`, the environment they belong
 * to: this computer's when it has one, shared by all its browsers, or else that environment's own.
 * Until the owner has answered the list is empty, never the one shown before.
 */
export function useBrowserBookmarks(
  environmentId: EnvironmentId,
): BookmarkList & { readonly owner: EnvironmentId } {
  const owner = useAtomValue(localEnvironmentIdAtom) ?? environmentId;
  const connected = usePreparedConnection(owner)._tag === "Some";
  const list =
    useBrowserBookmarksStore((state) => state.byEnvironmentId[owner]) ?? EMPTY_BOOKMARK_LIST;
  const ensureLoaded = useBrowserBookmarksStore((state) => state.ensureLoaded);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the owner's saved bookmarks, again once it connects
  useEffect(() => {
    void ensureLoaded(owner);
  }, [
    ensureLoaded,
    owner,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A fetch that failed while offline is retried on connecting.
    connected,
  ]);

  return { ...list, owner };
}

/** The same list read once, for a handler that needs no updates. */
export function readBrowserBookmarks(environmentId: EnvironmentId): BookmarkList {
  const owner = appAtomRegistry.get(localEnvironmentIdAtom) ?? environmentId;
  return useBrowserBookmarksStore.getState().byEnvironmentId[owner] ?? EMPTY_BOOKMARK_LIST;
}
