import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import type { AcpRegistryAgent, AcpRegistryIndex } from "./AcpRegistrySupport.ts";

const ENV_REGISTRY_FILE = "T3_CN_ACP_REGISTRY_FILE";
const DEFAULT_REGISTRY_FILENAME = "cn-acp-registry.json";
const MAX_CN_REGISTRY_BYTES = 512 * 1024;
const MAX_CN_REGISTRY_BYTE_SIZE = BigInt(MAX_CN_REGISTRY_BYTES);

// Omit `icon` so upstream AcpRegistryIcon falls back cleanly instead of blocking non-CDN URLs.
export const CN_DEFAULT_ACP_AGENT_RECORDS: ReadonlyArray<AcpRegistryAgent> = [
  {
    id: "deepseek-harness",
    name: "DeepSeek Harness",
    version: "0.2.2-rc.5",
    description: "DeepSeek official coding agent harness (dsh). Launches via dsh --profile acp.",
    authors: ["DeepSeek"],
    license: "MIT",
    website: "https://github.com/deepseek-ai/deepseek-harness",
    repository: "https://github.com/deepseek-ai/deepseek-harness",
    distribution: {
      npx: {
        package: "@deepseek-ai/dsh@0.2.2-rc.5",
        args: ["--profile", "acp"],
      },
    },
  },
];

export type CnAcpAgentDecoder = (candidate: unknown) => Option.Option<AcpRegistryAgent>;

export interface ApplyCnAcpRegistryOverlayOptions {
  readonly stateDir: string;
  readonly useBuiltInDefaults: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly decodeAgent: CnAcpAgentDecoder;
}

interface ParsedExternalOverlay {
  readonly agents: ReadonlyArray<AcpRegistryAgent>;
  readonly disabledIds: ReadonlySet<string>;
}

interface CachedExternalOverlay {
  readonly filePath: string;
  readonly mtimeMs: number;
  readonly size: bigint;
  readonly ino: bigint | undefined;
  readonly decodeAgent: CnAcpAgentDecoder;
  readonly overlay: ParsedExternalOverlay;
}

const EMPTY_DISABLED_IDS: ReadonlySet<string> = new Set();
const EMPTY_OVERLAY: ParsedExternalOverlay = {
  agents: [],
  disabledIds: EMPTY_DISABLED_IDS,
};

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const decodeUnknownJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const externalOverlayCache = new Map<string, CachedExternalOverlay>();

function resolveExternalRegistryPath(
  path: Path.Path,
  stateDir: string,
  env: NodeJS.ProcessEnv | undefined,
): string {
  const override = env?.[ENV_REGISTRY_FILE]?.trim();
  return override && override.length > 0
    ? override
    : path.join(stateDir, DEFAULT_REGISTRY_FILENAME);
}

function isMissingFileError(error: PlatformError.PlatformError): boolean {
  return error.reason._tag === "NotFound";
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const parseExternalOverlay = Effect.fn("CnAcpRegistryOverlay.parseExternal")(function* (
  filePath: string,
  rawBytes: Uint8Array,
  decodeAgent: CnAcpAgentDecoder,
) {
  const decodedText = yield* Effect.try({
    try: () => utf8Decoder.decode(rawBytes),
    catch: (cause) => String(cause),
  }).pipe(
    Effect.map((text) => ({ _tag: "ok" as const, text })),
    Effect.catch((error) => Effect.succeed({ _tag: "err" as const, error })),
  );
  if (decodedText._tag === "err") {
    yield* Effect.logWarning("ignored non-UTF-8 CN supplemental ACP registry file", {
      filePath,
      error: decodedText.error,
    });
    return EMPTY_OVERLAY;
  }

  const parsedJson = yield* decodeUnknownJson(decodedText.text).pipe(
    Effect.map((value) => ({ _tag: "ok" as const, value })),
    Effect.catch((error) => Effect.succeed({ _tag: "err" as const, error: error.message })),
  );
  if (parsedJson._tag === "err") {
    yield* Effect.logWarning("ignored invalid JSON in CN supplemental ACP registry file", {
      filePath,
      error: parsedJson.error,
    });
    return EMPTY_OVERLAY;
  }

  const parsed = parsedJson.value;
  if (!isPlainRecord(parsed)) {
    yield* Effect.logWarning("ignored non-object CN supplemental ACP registry file", {
      filePath,
    });
    return EMPTY_OVERLAY;
  }

  if (parsed.agents === undefined && parsed.disabledIds === undefined) {
    yield* Effect.logWarning(
      "CN supplemental ACP registry file defines neither agents nor disabledIds",
      { filePath, keys: Object.keys(parsed).slice(0, 16) },
    );
    return EMPTY_OVERLAY;
  }

  const disabledIds = new Set<string>();
  if (parsed.disabledIds !== undefined) {
    if (!Array.isArray(parsed.disabledIds)) {
      yield* Effect.logWarning("ignored invalid disabledIds in CN supplemental ACP registry file", {
        filePath,
      });
    } else {
      let invalidDisabled = 0;
      for (const item of parsed.disabledIds) {
        if (typeof item === "string" && item.trim().length > 0) {
          disabledIds.add(item.trim());
        } else {
          invalidDisabled += 1;
        }
      }
      if (invalidDisabled > 0) {
        yield* Effect.logWarning(
          "ignored non-string disabledIds entries in CN supplemental ACP registry file",
          { filePath, invalidDisabled },
        );
      }
    }
  }

  const agents: Array<AcpRegistryAgent> = [];
  if (parsed.agents !== undefined) {
    if (!Array.isArray(parsed.agents)) {
      yield* Effect.logWarning(
        "ignored invalid agents array in CN supplemental ACP registry file",
        {
          filePath,
        },
      );
    } else {
      let discarded = 0;
      const discardedSamples: Array<string> = [];
      for (const [index, candidate] of parsed.agents.entries()) {
        const decoded = decodeAgent(candidate);
        if (Option.isSome(decoded)) {
          agents.push(decoded.value);
        } else {
          discarded += 1;
          if (discardedSamples.length < 8) {
            const rawId =
              isPlainRecord(candidate) && typeof candidate.id === "string" && candidate.id.trim()
                ? candidate.id.trim()
                : `#${index}`;
            discardedSamples.push(rawId);
          }
        }
      }
      if (discarded > 0) {
        yield* Effect.logWarning("ignored invalid entries in CN supplemental ACP registry file", {
          filePath,
          discarded,
          samples: discardedSamples,
        });
      }
    }
  }

  return { agents, disabledIds } satisfies ParsedExternalOverlay;
});

const readExternalOverlay = Effect.fn("CnAcpRegistryOverlay.readExternal")(function* (
  filePath: string,
  decodeAgent: CnAcpAgentDecoder,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const statOutcome = yield* fileSystem.stat(filePath).pipe(
    Effect.map((info) => ({ _tag: "ok" as const, info })),
    Effect.catch((error) => Effect.succeed({ _tag: "err" as const, error })),
  );

  if (statOutcome._tag === "err") {
    externalOverlayCache.delete(filePath);
    if (!isMissingFileError(statOutcome.error)) {
      yield* Effect.logWarning("failed to stat CN supplemental ACP registry file", {
        filePath,
        error: statOutcome.error.message,
      });
    }
    return EMPTY_OVERLAY;
  }

  const { info } = statOutcome;
  if (info.type !== "File") {
    externalOverlayCache.delete(filePath);
    yield* Effect.logWarning("CN supplemental ACP registry path is not a regular file", {
      filePath,
    });
    return EMPTY_OVERLAY;
  }

  if (info.size > MAX_CN_REGISTRY_BYTE_SIZE) {
    externalOverlayCache.delete(filePath);
    yield* Effect.logWarning("ignored oversized CN supplemental ACP registry file", {
      filePath,
      bytes: Number(info.size),
      maxBytes: MAX_CN_REGISTRY_BYTES,
    });
    return EMPTY_OVERLAY;
  }

  const mtimeMs = Option.isSome(info.mtime) ? info.mtime.value.getTime() : undefined;
  const ino = Option.isSome(info.ino) ? info.ino.value : undefined;
  const cached = externalOverlayCache.get(filePath);
  if (
    cached !== undefined &&
    mtimeMs !== undefined &&
    cached.filePath === filePath &&
    cached.mtimeMs === mtimeMs &&
    cached.size === info.size &&
    cached.ino === ino &&
    cached.decodeAgent === decodeAgent
  ) {
    return cached.overlay;
  }

  const readOutcome = yield* fileSystem.readFile(filePath).pipe(
    Effect.map((bytes) => ({ _tag: "ok" as const, bytes })),
    Effect.catch((error) => Effect.succeed({ _tag: "err" as const, error })),
  );

  if (readOutcome._tag === "err") {
    externalOverlayCache.delete(filePath);
    if (!isMissingFileError(readOutcome.error)) {
      yield* Effect.logWarning("failed to read CN supplemental ACP registry file", {
        filePath,
        error: readOutcome.error.message,
      });
    }
    return EMPTY_OVERLAY;
  }

  if (readOutcome.bytes.byteLength > MAX_CN_REGISTRY_BYTES) {
    externalOverlayCache.delete(filePath);
    yield* Effect.logWarning("ignored oversized CN supplemental ACP registry file", {
      filePath,
      bytes: readOutcome.bytes.byteLength,
      maxBytes: MAX_CN_REGISTRY_BYTES,
    });
    return EMPTY_OVERLAY;
  }

  const overlay = yield* parseExternalOverlay(filePath, readOutcome.bytes, decodeAgent);
  if (mtimeMs !== undefined) {
    externalOverlayCache.set(filePath, {
      filePath,
      mtimeMs,
      size: info.size,
      ino,
      decodeAgent,
      overlay,
    });
  }
  return overlay;
});

export const applyCnAcpRegistryOverlay = Effect.fn("CnAcpRegistryOverlay.apply")(function* (
  baseIndex: AcpRegistryIndex,
  options: ApplyCnAcpRegistryOverlayOptions,
) {
  const path = yield* Path.Path;
  const filePath = resolveExternalRegistryPath(path, options.stateDir, options.env);
  const external = yield* readExternalOverlay(filePath, options.decodeAgent);

  const officialIds = new Set(baseIndex.agents.map((agent) => agent.id));
  const supplementalById = new Map<string, AcpRegistryAgent>();

  if (options.useBuiltInDefaults) {
    for (const agent of CN_DEFAULT_ACP_AGENT_RECORDS) {
      if (!officialIds.has(agent.id) && !external.disabledIds.has(agent.id)) {
        supplementalById.set(agent.id, agent);
      }
    }
  }

  for (const agent of external.agents) {
    if (!officialIds.has(agent.id)) {
      supplementalById.set(agent.id, agent);
    }
  }

  if (supplementalById.size === 0) return baseIndex;
  return {
    version: baseIndex.version,
    agents: [...baseIndex.agents, ...supplementalById.values()],
  } satisfies AcpRegistryIndex;
});

export interface CnAcpOverlayFn {
  (index: AcpRegistryIndex): Effect.Effect<AcpRegistryIndex>;
  readonly from: <E, R>(
    effect: Effect.Effect<{ readonly index: AcpRegistryIndex }, E, R>,
  ) => Effect.Effect<AcpRegistryIndex, E, R>;
}

export const cnOverlay = Effect.fn("CnAcpRegistryOverlay.make")(function* (
  hostPaths: { readonly stateDir: string },
  env: NodeJS.ProcessEnv,
  decodeAgent: CnAcpAgentDecoder,
  registryUrl: string | undefined,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const providePlatform = <A, E>(
    effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
  ): Effect.Effect<A, E> =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
  const apply = (index: AcpRegistryIndex) =>
    providePlatform(
      applyCnAcpRegistryOverlay(index, {
        stateDir: hostPaths.stateDir,
        useBuiltInDefaults: registryUrl === undefined,
        env,
        decodeAgent,
      }),
    );
  return Object.assign(apply, {
    from: <E, R>(effect: Effect.Effect<{ readonly index: AcpRegistryIndex }, E, R>) =>
      Effect.flatMap(effect, ({ index }) => apply(index)),
  }) satisfies CnAcpOverlayFn;
});
