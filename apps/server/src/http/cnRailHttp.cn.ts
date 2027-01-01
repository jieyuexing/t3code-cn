import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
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

export const CN_RAIL_PATH = "/api/cn/rail";
export const CN_RAIL_FILE = "cn-rail.json";
export const LEGACY_CN_RAIL_RELATIVE_PATH = "plugins/rail.json";

export const MAX_RAIL_BODY_BYTES = 16 * 1024;
const MAX_RAIL_ITEMS = 64;

const NO_STORE = { "cache-control": "no-store" };

const RAIL_BUILTIN_IDS = [
  "browser",
  "terminal",
  "files",
  "diff",
  "pullRequest",
  "pullRequests",
  "device",
  "sideChat",
] as const;

export type RailBuiltinId = (typeof RAIL_BUILTIN_IDS)[number];

const RAIL_BUILTIN_ID_SET: ReadonlySet<string> = new Set(RAIL_BUILTIN_IDS);

export interface CnRailItem {
  readonly _tag: "builtin";
  readonly id: RailBuiltinId;
}

export interface CnRailDocument {
  readonly version: 1;
  readonly enabled: boolean;
  readonly items: ReadonlyArray<CnRailItem>;
}

export const DEFAULT_CN_RAIL_DOCUMENT: CnRailDocument = {
  version: 1,
  enabled: true,
  items: [
    { _tag: "builtin", id: "browser" },
    { _tag: "builtin", id: "terminal" },
    { _tag: "builtin", id: "files" },
    { _tag: "builtin", id: "diff" },
  ],
};

const RawRailItemSchema = Schema.TaggedStruct("builtin", {
  id: Schema.Literals(RAIL_BUILTIN_IDS),
});

const RawCnRailDocumentSchema = Schema.Struct({
  version: Schema.Literal(1),
  enabled: Schema.Boolean,
  items: Schema.Array(RawRailItemSchema),
});

const decodeRawDocument = Schema.decodeUnknownOption(RawCnRailDocumentSchema);
const UnknownJson = Schema.fromJsonString(Schema.Unknown);
const decodeUnknownJson = Schema.decodeUnknownOption(UnknownJson);
const encodeDocumentJson = Schema.encodeEffect(Schema.fromJsonString(RawCnRailDocumentSchema));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeStrictRailDocument(candidate: unknown): Option.Option<CnRailDocument> {
  const raw = decodeRawDocument(candidate);
  if (Option.isNone(raw)) return Option.none();
  if (raw.value.items.length > MAX_RAIL_ITEMS) return Option.none();

  const seenIds = new Set<RailBuiltinId>();
  const items: Array<CnRailItem> = [];
  for (const item of raw.value.items) {
    if (seenIds.has(item.id)) return Option.none();
    seenIds.add(item.id);
    items.push({ _tag: "builtin", id: item.id });
  }

  return Option.some({
    version: 1,
    enabled: raw.value.enabled,
    items,
  });
}

/**
 * Decodes a legacy `<stateDir>/plugins/rail.json` file in read-only fallback mode,
 * dropping retired `_tag: "plugin"`, `_tag: "web"`, and `id: "needsYou"` entries.
 */
function normalizeLegacyRailDocument(candidate: unknown): Option.Option<CnRailDocument> {
  if (!isRecord(candidate)) return Option.none();
  if (typeof candidate.enabled !== "boolean" || !Array.isArray(candidate.items)) {
    return Option.none();
  }
  if (candidate.items.length > MAX_RAIL_ITEMS) return Option.none();

  const seenIds = new Set<RailBuiltinId>();
  const items: Array<CnRailItem> = [];

  for (const entry of candidate.items) {
    if (!isRecord(entry) || typeof entry._tag !== "string") return Option.none();
    if (entry._tag === "plugin" || entry._tag === "web") {
      continue;
    }
    if (entry._tag !== "builtin" || typeof entry.id !== "string") {
      return Option.none();
    }
    if (entry.id === "needsYou") {
      continue;
    }
    if (!RAIL_BUILTIN_ID_SET.has(entry.id)) {
      return Option.none();
    }
    const id = entry.id as RailBuiltinId;
    if (!seenIds.has(id)) {
      seenIds.add(id);
      items.push({ _tag: "builtin", id });
    }
  }

  return Option.some({
    version: 1,
    enabled: candidate.enabled,
    items,
  });
}

export interface CnRailLoadResult {
  readonly document: CnRailDocument;
  readonly degraded: boolean;
}

const loadCnRailDocument = Effect.fn("CnRail.load")(function* (
  filePath: string,
  legacyFilePath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const primaryExists = yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => true));

  if (primaryExists) {
    const rawText = yield* fs.readFileString(filePath).pipe(Effect.result);
    if (rawText._tag === "Failure") {
      yield* Effect.logWarning("Failed to read rail config file; falling back to defaults", {
        filePath,
        cause: rawText.failure,
      });
      return {
        document: DEFAULT_CN_RAIL_DOCUMENT,
        degraded: true,
      } satisfies CnRailLoadResult;
    }

    const parsedJson = decodeUnknownJson(rawText.success);
    if (Option.isNone(parsedJson)) {
      yield* Effect.logWarning("Rail config file has invalid JSON; falling back to defaults", {
        filePath,
      });
      return {
        document: DEFAULT_CN_RAIL_DOCUMENT,
        degraded: true,
      } satisfies CnRailLoadResult;
    }

    const normalized = normalizeStrictRailDocument(parsedJson.value);
    if (Option.isNone(normalized)) {
      yield* Effect.logWarning(
        "Rail config file failed validation; falling back to defaults without overwriting",
        { filePath },
      );
      return {
        document: DEFAULT_CN_RAIL_DOCUMENT,
        degraded: true,
      } satisfies CnRailLoadResult;
    }

    return {
      document: normalized.value,
      degraded: false,
    } satisfies CnRailLoadResult;
  }

  const legacyExists = yield* fs.exists(legacyFilePath).pipe(Effect.orElseSucceed(() => false));
  if (!legacyExists) {
    return {
      document: DEFAULT_CN_RAIL_DOCUMENT,
      degraded: false,
    } satisfies CnRailLoadResult;
  }

  const legacyText = yield* fs.readFileString(legacyFilePath).pipe(Effect.result);
  if (legacyText._tag === "Failure") {
    yield* Effect.logWarning("Failed to read legacy rail file; falling back to defaults", {
      filePath: legacyFilePath,
      cause: legacyText.failure,
    });
    return {
      document: DEFAULT_CN_RAIL_DOCUMENT,
      degraded: true,
    } satisfies CnRailLoadResult;
  }

  const legacyJson = decodeUnknownJson(legacyText.success);
  if (Option.isNone(legacyJson)) {
    yield* Effect.logWarning("Legacy rail file has invalid JSON; falling back to defaults", {
      filePath: legacyFilePath,
    });
    return {
      document: DEFAULT_CN_RAIL_DOCUMENT,
      degraded: true,
    } satisfies CnRailLoadResult;
  }

  const migrated = normalizeLegacyRailDocument(legacyJson.value);
  if (Option.isNone(migrated)) {
    yield* Effect.logWarning(
      "Legacy rail file failed validation; falling back to defaults without overwriting",
      { filePath: legacyFilePath },
    );
    return {
      document: DEFAULT_CN_RAIL_DOCUMENT,
      degraded: true,
    } satisfies CnRailLoadResult;
  }

  return {
    document: migrated.value,
    degraded: false,
  } satisfies CnRailLoadResult;
});

const saveCnRailDocument = Effect.fn("CnRail.save")(function* (
  filePath: string,
  document: CnRailDocument,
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

export const readJsonBody = Effect.fn("CnRailHttp.readBody")(function* (limit: number) {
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

const handleGet = Effect.fn("CnRailHttp.get")(function* (
  filePath: string,
  legacyFilePath: string,
  ioLock: Semaphore.Semaphore,
) {
  yield* authenticateMediaRequest(AuthOrchestrationReadScope);
  const loaded = yield* ioLock.withPermits(1)(loadCnRailDocument(filePath, legacyFilePath));
  return HttpServerResponse.jsonUnsafe(
    {
      version: loaded.document.version,
      enabled: loaded.document.enabled,
      items: loaded.document.items,
      degraded: loaded.degraded,
    },
    { headers: NO_STORE },
  );
});

const handlePut = Effect.fn("CnRailHttp.put")(function* (
  filePath: string,
  ioLock: Semaphore.Semaphore,
) {
  yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
  const body = yield* readJsonBody(MAX_RAIL_BODY_BYTES);
  const normalized = Option.flatMap(body, normalizeStrictRailDocument);
  if (Option.isNone(normalized)) {
    return refusal(400, "The rail configuration payload is not valid.");
  }

  const saved = yield* ioLock.withPermits(1)(
    saveCnRailDocument(filePath, normalized.value).pipe(Effect.result),
  );
  if (saved._tag === "Failure") {
    return refusal(500, "Could not save the rail configuration.");
  }

  return HttpServerResponse.jsonUnsafe(
    {
      version: normalized.value.version,
      enabled: normalized.value.enabled,
      items: normalized.value.items,
      degraded: false,
    },
    { headers: NO_STORE },
  );
});

export const cnRailRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const filePath = path.join(stateDir, CN_RAIL_FILE);
    const legacyFilePath = path.join(stateDir, LEGACY_CN_RAIL_RELATIVE_PATH);
    const ioLock = yield* Semaphore.make(1);
    return Layer.mergeAll(
      HttpRouter.add("GET", CN_RAIL_PATH, handleGet(filePath, legacyFilePath, ioLock)),
      HttpRouter.add("PUT", CN_RAIL_PATH, handlePut(filePath, ioLock)),
    );
  }),
);
