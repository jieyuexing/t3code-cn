/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import {
  type DeviceHubAccess,
  resolveDeviceHubAccess,
} from "@t3tools/client-runtime/state/deviceHubAccess";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { connectionAtomRuntime } from "~/connection/runtime";
/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { appAtomRegistry } from "~/rpc/atomRegistry";
/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { environmentSession } from "~/state/session";

/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import {
  bookmarksFailureMessage,
  BROWSER_BOOKMARKS_HUB_BASE_PATH,
  browserBookmarksUrl,
  parseBrowserBookmarksPayload,
  type BrowserBookmark,
  type BrowserBookmarksPayload,
} from "./bookmarkLogic.cn";

const bookmarksAccessAtom = Atom.family((environmentId: EnvironmentId) =>
  connectionAtomRuntime
    .atom((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(environmentId)),
      );
      if (prepared === null) return Effect.never;
      return resolveDeviceHubAccess({
        prepared,
        hubBasePath: BROWSER_BOOKMARKS_HUB_BASE_PATH,
      });
    })
    .pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`browser-bookmarks-access:${environmentId}`)),
);

function readBookmarksAccess(
  environmentId: EnvironmentId,
  refresh: boolean,
): Promise<DeviceHubAccess | null> {
  const atom = bookmarksAccessAtom(environmentId);
  if (refresh) appAtomRegistry.refresh(atom);
  return Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, atom, { suspendOnWaiting: true }).pipe(
      Effect.timeout("10 seconds"),
      Effect.orElseSucceed(() => null),
    ),
  );
}

export type BrowserBookmarksOutcome =
  | { readonly ok: true; readonly payload: BrowserBookmarksPayload }
  | { readonly ok: false; readonly message: string };

async function callBookmarksEndpoint(
  environmentId: EnvironmentId,
  request:
    | { readonly method: "GET" }
    | { readonly method: "PUT"; readonly items: ReadonlyArray<BrowserBookmark> },
  signal?: AbortSignal,
): Promise<BrowserBookmarksOutcome> {
  for (const renew of [false, true]) {
    const access = await readBookmarksAccess(environmentId, renew);
    if (access === null) {
      return { ok: false, message: "尚未连接到环境，请稍后再试。" };
    }
    const response = await fetch(browserBookmarksUrl(access), {
      method: request.method,
      ...(request.method === "PUT"
        ? {
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ version: 1, items: request.items }),
          }
        : {}),
      credentials: access.credentials ? "include" : "same-origin",
      ...(signal ? { signal } : {}),
    }).catch((cause: unknown) => {
      if (signal?.aborted) throw cause;
      return null;
    });

    if (response === null) {
      return { ok: false, message: "无法连接到服务端，请检查网络后重试。" };
    }
    if (response.status === 401 && !renew) continue;

    const json = (await response.json().catch(() => null)) as { readonly error?: unknown } | null;
    if (!response.ok) {
      const serverError = typeof json?.error === "string" ? json.error : null;
      return { ok: false, message: bookmarksFailureMessage(response.status, serverError) };
    }

    const payload = parseBrowserBookmarksPayload(json);
    if (payload === null) {
      return { ok: false, message: "服务端返回的书签格式无法识别。" };
    }
    return { ok: true, payload };
  }

  return { ok: false, message: bookmarksFailureMessage(401) };
}

export const fetchBrowserBookmarks = (
  environmentId: EnvironmentId,
  signal?: AbortSignal,
): Promise<BrowserBookmarksOutcome> =>
  callBookmarksEndpoint(environmentId, { method: "GET" }, signal);

export const saveBrowserBookmarks = (
  environmentId: EnvironmentId,
  items: ReadonlyArray<BrowserBookmark>,
  signal?: AbortSignal,
): Promise<BrowserBookmarksOutcome> =>
  callBookmarksEndpoint(environmentId, { method: "PUT", items }, signal);
