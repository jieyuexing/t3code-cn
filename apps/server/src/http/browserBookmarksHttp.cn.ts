import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { authenticateMediaRequest } from "../auth/http.ts";
import * as ServerConfig from "../config.ts";

export const BROWSER_BOOKMARKS_PATH = "/api/cn/browser/bookmarks";
export const BROWSER_BOOKMARKS_FILE = "cn-browser-bookmarks.json";

export const MAX_BOOKMARKS_BODY_BYTES = 64 * 1024;
export const MAX_BOOKMARKS_COUNT = 100;
const MAX_BOOKMARK_ID_CHARS = 64;
const MAX_BOOKMARK_TITLE_CHARS = 60;
const MAX_BOOKMARK_URL_CHARS = 2048;
const MAX_BOOKMARK_PROFILE_ID_CHARS = 128;

const NO_STORE = { "cache-control": "no-store" };

export interface BrowserBookmark {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly hosts: ReadonlyArray<string>;
  readonly profileId?: string | undefined;
  readonly pinToSidebar?: boolean | undefined;
}

export interface BrowserBookmarksDocument {
  readonly version: 1;
  readonly items: ReadonlyArray<BrowserBookmark>;
}

export const DEFAULT_BROWSER_BOOKMARKS: ReadonlyArray<BrowserBookmark> = [
  {
    id: "cn-x",
    title: "X",
    url: "https://x.com/home",
    hosts: ["x.com", "twitter.com"],
    pinToSidebar: true,
  },
];

const RawBookmarkSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  url: Schema.String,
  hosts: Schema.Array(Schema.String),
  profileId: Schema.optional(Schema.String),
  pinToSidebar: Schema.optional(Schema.Boolean),
});

const RawBookmarksDocumentSchema = Schema.Struct({
  version: Schema.Literal(1),
  items: Schema.Array(RawBookmarkSchema),
});

const decodeRawDocument = Schema.decodeUnknownOption(RawBookmarksDocumentSchema);
const UnknownJson = Schema.fromJsonString(Schema.Unknown);
const decodeUnknownJson = Schema.decodeUnknownOption(UnknownJson);
const encodeDocumentJson = Schema.encodeEffect(Schema.fromJsonString(RawBookmarksDocumentSchema));

const isAsciiControl = (value: string): boolean => /[\u0000-\u001f\u007f]/.test(value);

function normalizeBookmarkUrlValue(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_BOOKMARK_URL_CHARS) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.hostname.trim().length === 0) return null;
  return parsed.href.length <= MAX_BOOKMARK_URL_CHARS ? parsed.href : null;
}

function normalizeBookmarkHostValue(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase().replace(/\.+$/, "");
  if (trimmed.length === 0 || trimmed.length > 253) return null;
  if (
    /[\s/?#@*\\]/.test(trimmed) ||
    isAsciiControl(trimmed) ||
    (trimmed.includes(":") && !(trimmed.startsWith("[") && trimmed.endsWith("]")))
  ) {
    return null;
  }
  try {
    const parsed = new URL(`https://${trimmed}`);
    if (parsed.hostname.toLowerCase() !== trimmed) return null;
    return trimmed;
  } catch {
    return null;
  }
}

function normalizeBrowserBookmarksDocument(
  candidate: unknown,
): Option.Option<BrowserBookmarksDocument> {
  const raw = decodeRawDocument(candidate);
  if (Option.isNone(raw)) return Option.none();
  if (raw.value.items.length > MAX_BOOKMARKS_COUNT) return Option.none();

  const seenIds = new Set<string>();
  const items: Array<BrowserBookmark> = [];

  for (const entry of raw.value.items) {
    const id = entry.id.trim();
    if (
      id.length === 0 ||
      id.length > MAX_BOOKMARK_ID_CHARS ||
      isAsciiControl(id) ||
      seenIds.has(id)
    ) {
      return Option.none();
    }
    seenIds.add(id);

    const title = entry.title.trim();
    if (title.length === 0 || title.length > MAX_BOOKMARK_TITLE_CHARS || isAsciiControl(title)) {
      return Option.none();
    }

    const url = normalizeBookmarkUrlValue(entry.url);
    if (url === null) return Option.none();

    const hostSet = new Set<string>();
    const hosts: Array<string> = [];
    for (const rawHost of entry.hosts) {
      const normalizedHost = normalizeBookmarkHostValue(rawHost);
      if (normalizedHost === null) return Option.none();
      if (!hostSet.has(normalizedHost)) {
        hostSet.add(normalizedHost);
        hosts.push(normalizedHost);
      }
    }
    if (hosts.length === 0) {
      const fallbackHost = normalizeBookmarkHostValue(new URL(url).hostname);
      if (fallbackHost === null) return Option.none();
      hosts.push(fallbackHost);
    }

    let profileId: string | undefined;
    if (entry.profileId !== undefined) {
      const trimmedProfile = entry.profileId.trim();
      if (
        trimmedProfile.length === 0 ||
        trimmedProfile.length > MAX_BOOKMARK_PROFILE_ID_CHARS ||
        isAsciiControl(trimmedProfile)
      ) {
        return Option.none();
      }
      profileId = trimmedProfile;
    }

    items.push({
      id,
      title,
      url,
      hosts,
      ...(profileId === undefined ? {} : { profileId }),
      ...(entry.pinToSidebar === undefined ? {} : { pinToSidebar: entry.pinToSidebar }),
    });
  }

  return Option.some({ version: 1, items });
}

export interface BrowserBookmarksLoadResult {
  readonly document: BrowserBookmarksDocument;
  readonly degraded: boolean;
}

const loadBrowserBookmarksDocument = Effect.fn("BrowserBookmarks.load")(function* (
  filePath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const exists = yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => true));
  if (!exists) {
    return {
      document: { version: 1, items: DEFAULT_BROWSER_BOOKMARKS },
      degraded: false,
    } satisfies BrowserBookmarksLoadResult;
  }

  const rawText = yield* fs.readFileString(filePath).pipe(Effect.result);
  if (rawText._tag === "Failure") {
    yield* Effect.logWarning("Failed to read browser bookmarks file; falling back to defaults", {
      filePath,
      cause: rawText.failure,
    });
    return {
      document: { version: 1, items: DEFAULT_BROWSER_BOOKMARKS },
      degraded: true,
    } satisfies BrowserBookmarksLoadResult;
  }

  const parsedJson = decodeUnknownJson(rawText.success);
  if (Option.isNone(parsedJson)) {
    yield* Effect.logWarning("Browser bookmarks file has invalid JSON; falling back to defaults", {
      filePath,
    });
    return {
      document: { version: 1, items: DEFAULT_BROWSER_BOOKMARKS },
      degraded: true,
    } satisfies BrowserBookmarksLoadResult;
  }

  const normalized = normalizeBrowserBookmarksDocument(parsedJson.value);
  if (Option.isNone(normalized)) {
    yield* Effect.logWarning(
      "Browser bookmarks file failed validation; falling back to defaults without overwriting",
      { filePath },
    );
    return {
      document: { version: 1, items: DEFAULT_BROWSER_BOOKMARKS },
      degraded: true,
    } satisfies BrowserBookmarksLoadResult;
  }

  return {
    document: normalized.value,
    degraded: false,
  } satisfies BrowserBookmarksLoadResult;
});

const saveBrowserBookmarksDocument = Effect.fn("BrowserBookmarks.save")(function* (
  filePath: string,
  document: BrowserBookmarksDocument,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp`;
  const payload = `${yield* encodeDocumentJson(document)}\n`;
  yield* fs.writeFileString(temporary, payload).pipe(
    Effect.andThen(fs.rename(temporary, filePath)),
    Effect.onError(() => fs.remove(temporary, { force: true }).pipe(Effect.ignore)),
  );
});

const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

const readJsonBody = Effect.fn("BrowserBookmarksHttp.readBody")(function* (limit: number) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const declared = request.headers["content-length"];
  if (declared !== undefined) {
    const bytes = Number(declared);
    if (!Number.isFinite(bytes) || bytes < 0 || bytes > limit) return Option.none();
  }
  const text = yield* request.text.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(limit)),
    Effect.option,
  );
  if (Option.isNone(text)) return Option.none();
  if (Buffer.byteLength(text.value, "utf8") > limit) return Option.none();
  return decodeUnknownJson(text.value);
});

const handleGet = Effect.fn("BrowserBookmarksHttp.get")(function* (
  filePath: string,
  ioLock: Semaphore.Semaphore,
) {
  yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
  const loaded = yield* ioLock.withPermits(1)(loadBrowserBookmarksDocument(filePath));
  return HttpServerResponse.jsonUnsafe(
    {
      version: loaded.document.version,
      items: loaded.document.items,
      degraded: loaded.degraded,
    },
    { headers: NO_STORE },
  );
});

const handlePut = Effect.fn("BrowserBookmarksHttp.put")(function* (
  filePath: string,
  ioLock: Semaphore.Semaphore,
) {
  yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
  const body = yield* readJsonBody(MAX_BOOKMARKS_BODY_BYTES);
  const normalized = Option.flatMap(body, normalizeBrowserBookmarksDocument);
  if (Option.isNone(normalized)) {
    return refusal(400, "The browser bookmarks payload is not valid.");
  }

  const saved = yield* ioLock.withPermits(1)(
    saveBrowserBookmarksDocument(filePath, normalized.value).pipe(Effect.result),
  );
  if (saved._tag === "Failure") {
    return refusal(500, "Could not save the browser bookmarks.");
  }

  return HttpServerResponse.jsonUnsafe(
    {
      version: normalized.value.version,
      items: normalized.value.items,
      degraded: false,
    },
    { headers: NO_STORE },
  );
});

export const browserBookmarksRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const filePath = path.join(stateDir, BROWSER_BOOKMARKS_FILE);
    const ioLock = yield* Semaphore.make(1);
    return Layer.mergeAll(
      HttpRouter.add("GET", BROWSER_BOOKMARKS_PATH, handleGet(filePath, ioLock)),
      HttpRouter.add("PUT", BROWSER_BOOKMARKS_PATH, handlePut(filePath, ioLock)),
    );
  }),
);
