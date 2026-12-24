// oxlint-disable effecttsgo/node-builtin-import -- realpath/lstat/exclusive copy are filesystem security boundaries missing from Effect FileSystem.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { authenticateMediaRequest } from "../auth/http.ts";
import { requestUrl } from "../requestUrl.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";

class UploadFsError extends Schema.TaggedError<UploadFsError>()("UploadFsError", {
  code: Schema.optional(Schema.String),
  cause: Schema.Defect(),
}) {}

const toUploadFsError = (cause: unknown) =>
  new UploadFsError({
    ...(typeof cause === "object" && cause !== null && "code" in cause
      ? { code: String((cause as { code?: unknown }).code) }
      : {}),
    cause,
  });

export const FILE_UPLOAD_PATH = "/api/cn/files/upload";
const MAX_FILE_UPLOAD_BYTES = 100 * 1024 * 1024;

const NO_STORE = { "cache-control": "no-store" };

const isGitMetadataName = (segment: string) => {
  const name = (segment.split(":")[0] ?? "").replace(/[. ]+$/, "").toUpperCase();
  return name === ".GIT" || name === "GIT~1";
};

const isInGitFolder = async (checkedPath: string): Promise<boolean> => {
  const parts = checkedPath.split(/[/\\]/).filter((part) => part.length > 0);
  if (parts.some(isGitMetadataName)) return true;
  try {
    const stat = await NodeFSP.lstat(checkedPath);
    if (stat.isSymbolicLink()) return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return false;
};

const isInsideRealRoot = (realRoot: string, realTarget: string, platform: NodeJS.Platform) => {
  if (realTarget === realRoot) return false;
  const prefix = realRoot.endsWith("/") || realRoot.endsWith("\\") ? realRoot : `${realRoot}/`;
  const normalizedTarget =
    platform === "win32" ? realTarget.replaceAll("\\", "/").toLowerCase() : realTarget;
  const normalizedPrefix =
    platform === "win32" ? prefix.replaceAll("\\", "/").toLowerCase() : prefix;
  return normalizedTarget.startsWith(normalizedPrefix);
};

const realpathWithFallback = (target: string) =>
  NodeFSP.realpath(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") throw error;
    return new Promise<string>((resolve, reject) =>
      NodeFS.realpath(target, (cause, resolved) => (cause ? reject(cause) : resolve(resolved))),
    );
  });

const jsonResponse = (status: number, body: Record<string, unknown>) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

const refusal = (status: number, error: string, extra?: Record<string, unknown>) =>
  jsonResponse(status, { error, ...extra });

function normalizeDirectoryPath(raw: string | null): string | null {
  if (raw === null) return "";
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, "");
  if (trimmed === "") return "";
  if (trimmed.includes("\\") || trimmed.includes("\0")) return null;
  const segments = trimmed.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return null;
  }
  return segments.join("/");
}

function validateFileName(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0")
  ) {
    return null;
  }
  return trimmed;
}

export interface FileUploadRouteOptions {
  readonly maxBytes?: number | undefined;
}

const handle = (options?: FileUploadRouteOptions) => {
  const maxBytes = options?.maxBytes ?? MAX_FILE_UPLOAD_BYTES;
  return Effect.fn("FileUploadHttp.handle")(function* () {
    yield* authenticateMediaRequest(AuthFilesystemWriteScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = requestUrl(request);
    if (Option.isNone(url)) {
      return refusal(400, "Bad request URL.");
    }

    const params = url.value.searchParams;
    const cwd = params.get("cwd")?.trim() ?? "";
    if (cwd.length === 0) {
      return refusal(400, "Workspace path (cwd) is required.");
    }
    const cleanDir = normalizeDirectoryPath(params.get("directoryPath"));
    if (cleanDir === null) {
      return refusal(400, "Invalid target directory path.");
    }
    const fileName = validateFileName(params.get("fileName"));
    if (fileName === null) {
      return refusal(400, "Invalid file name.");
    }
    const overwriteParam = params.get("overwrite");
    const overwrite = overwriteParam === "1" || overwriteParam === "true";

    const contentLengthHeader = request.headers["content-length"];
    if (contentLengthHeader !== undefined) {
      const declaredLength = Number(contentLengthHeader);
      if (!Number.isInteger(declaredLength) || declaredLength < 0) {
        return refusal(400, "Invalid Content-Length header.");
      }
      if (declaredLength > maxBytes) {
        return refusal(413, "File exceeds maximum upload size.", {
          code: "file_too_large",
          maxBytes,
        });
      }
    }

    const knownWorkspaces = yield* KnownWorkspaces.KnownWorkspaces;
    const workspaceAccess = yield* Effect.result(knownWorkspaces.assertContains(cwd));
    if (workspaceAccess._tag === "Failure") {
      return refusal(403, workspaceAccess.failure.message, { code: "unknown_workspace" });
    }

    const relativePath = cleanDir === "" ? fileName : `${cleanDir}/${fileName}`;
    const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
    const resolvedTarget = yield* Effect.result(
      workspacePaths.resolveRelativePathWithinRoot({
        workspaceRoot: cwd,
        relativePath,
      }),
    );
    if (resolvedTarget._tag === "Failure") {
      return refusal(400, "Target path escapes workspace root.", { code: "path_escape" });
    }

    const path = yield* Path.Path;
    const fileSystem = yield* FileSystem.FileSystem;

    const realRootResult = yield* Effect.tryPromise({
      try: () => realpathWithFallback(path.resolve(cwd)),
      catch: toUploadFsError,
    }).pipe(Effect.result);
    if (realRootResult._tag === "Failure") {
      return refusal(400, "Workspace directory does not exist.");
    }
    const realWorkspaceRoot = realRootResult.success;

    const segments = path.relative(cwd, resolvedTarget.success.absolutePath).split(path.sep);
    const realTargetResult = yield* Effect.tryPromise({
      try: async () => {
        for (let depth = segments.length; depth > 0; depth--) {
          const candidate = path.join(realWorkspaceRoot, ...segments.slice(0, depth));
          try {
            return path.join(await realpathWithFallback(candidate), ...segments.slice(depth));
          } catch (error) {
            const exists = await NodeFSP.lstat(candidate).then(
              () => true,
              () => false,
            );
            if ((error as NodeJS.ErrnoException).code !== "ENOENT" || exists) throw error;
          }
        }
        return path.join(realWorkspaceRoot, ...segments);
      },
      catch: toUploadFsError,
    }).pipe(Effect.result);

    if (realTargetResult._tag === "Failure") {
      return refusal(403, "Target path contains an invalid or dangling symbolic link.", {
        code: "path_escape",
      });
    }
    const realTargetPath = realTargetResult.success;
    const namedTargetPath = path.join(realWorkspaceRoot, ...segments);

    const platform = yield* HostProcess.Platform;
    const inGitResult = yield* Effect.tryPromise({
      try: async () =>
        (await isInGitFolder(realTargetPath)) || (await isInGitFolder(namedTargetPath)),
      catch: () => true,
    });
    if (!isInsideRealRoot(realWorkspaceRoot, realTargetPath, platform) || inGitResult) {
      return refusal(403, "Target path escapes workspace root.", { code: "path_escape" });
    }

    const existingStat = yield* Effect.tryPromise({
      try: () => NodeFSP.lstat(realTargetPath),
      catch: toUploadFsError,
    }).pipe(Effect.result);

    if (existingStat._tag === "Success") {
      if (existingStat.success.isSymbolicLink() || existingStat.success.isDirectory()) {
        return refusal(409, "Target path is a directory or symbolic link.", {
          code: "invalid_target",
        });
      }
      if (!overwrite) {
        return refusal(409, "File already exists.", {
          code: "file_exists",
          relativePath: resolvedTarget.success.relativePath,
        });
      }
    } else if (existingStat.failure.code !== "ENOENT") {
      return refusal(500, "Could not inspect target file.");
    }

    const targetDir = path.dirname(realTargetPath);
    yield* fileSystem.makeDirectory(targetDir, { recursive: true });
    const realTargetDirResult = yield* Effect.tryPromise({
      try: () => realpathWithFallback(targetDir),
      catch: toUploadFsError,
    }).pipe(Effect.result);
    if (
      realTargetDirResult._tag === "Failure" ||
      (realTargetDirResult.success !== realWorkspaceRoot &&
        !isInsideRealRoot(realWorkspaceRoot, realTargetDirResult.success, platform))
    ) {
      return refusal(403, "Target directory escapes workspace root.", { code: "path_escape" });
    }

    const partId = NodeCrypto.randomUUID();
    const partPath = path.join(realTargetDirResult.success, `.t3-upload-${partId}.part`);
    const finalPath = path.join(realTargetDirResult.success, fileName);

    const bodyPull = yield* Stream.toPull(request.stream);
    const bodyStream = Stream.fromPull(Effect.succeed(bodyPull));

    let receivedBytes = 0;
    let exceededLimit = false;
    const writeOutcome = yield* Effect.gen(function* () {
      yield* Stream.run(
        bodyStream.pipe(
          Stream.takeWhile((chunk) => {
            receivedBytes += chunk.byteLength;
            if (receivedBytes > maxBytes) {
              exceededLimit = true;
              return false;
            }
            return true;
          }),
        ),
        fileSystem.sink(partPath),
      );

      if (exceededLimit) {
        return refusal(413, "File exceeds maximum upload size.", {
          code: "file_too_large",
          maxBytes,
        });
      }

      if (!overwrite) {
        const linked = yield* fileSystem.link(partPath, finalPath).pipe(
          Effect.as(true),
          Effect.catch((error) => {
            if (error.reason._tag === "AlreadyExists") return Effect.succeed(false);
            return Effect.tryPromise({
              try: () => NodeFSP.copyFile(partPath, finalPath, NodeFSP.constants.COPYFILE_EXCL),
              catch: toUploadFsError,
            }).pipe(
              Effect.as(true),
              Effect.catchIf(
                (cause) => cause.code === "EEXIST",
                () => Effect.succeed(false),
              ),
            );
          }),
        );
        if (!linked) {
          return refusal(409, "File already exists.", {
            code: "file_exists",
            relativePath: resolvedTarget.success.relativePath,
          });
        }
        return jsonResponse(201, {
          ok: true,
          relativePath: resolvedTarget.success.relativePath,
          bytesWritten: receivedBytes,
        });
      }

      const recheckStat = yield* Effect.tryPromise({
        try: () => NodeFSP.lstat(finalPath),
        catch: toUploadFsError,
      }).pipe(Effect.result);
      if (
        recheckStat._tag === "Success" &&
        (recheckStat.success.isSymbolicLink() || recheckStat.success.isDirectory())
      ) {
        return refusal(409, "Target path is a directory or symbolic link.", {
          code: "invalid_target",
        });
      }
      yield* fileSystem.rename(partPath, finalPath);
      return jsonResponse(200, {
        ok: true,
        relativePath: resolvedTarget.success.relativePath,
        bytesWritten: receivedBytes,
      });
    }).pipe(
      Effect.orElseSucceed(() => refusal(500, "Failed to persist uploaded file.")),
      Effect.ensuring(
        fileSystem.remove(partPath, { force: true }).pipe(Effect.orElseSucceed(() => undefined)),
      ),
    );

    return writeOutcome;
  });
};

export const makeFileUploadRouteLayer = (options?: FileUploadRouteOptions) =>
  HttpRouter.add("POST", FILE_UPLOAD_PATH, Effect.interruptible(handle(options)()));

export const fileUploadRouteLayer = makeFileUploadRouteLayer();
