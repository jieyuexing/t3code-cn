// oxlint-disable effecttsgo/node-builtin-import -- creates symlinks inside isolated temp workspaces to verify symlink-escape guards.
// oxlint-disable effecttsgo/global-fetch-in-effect -- exercises real HTTP streaming uploads against a live Node HTTP server.
// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import { describe, expect } from "vite-plus/test";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { FILE_UPLOAD_PATH, makeFileUploadRouteLayer } from "./fileUploadHttp.cn.ts";

const SESSION = {
  sessionId: AuthSessionId.make("upload-test"),
  subject: "upload-test",
  method: "bearer-access-token" as const,
};

const serve = (options: {
  readonly knownRoots: ReadonlyArray<string>;
  readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
  readonly authFails?: boolean;
  readonly maxBytes?: number;
}) =>
  Effect.gen(function* () {
    const routeLayer = makeFileUploadRouteLayer(
      options.maxBytes === undefined ? undefined : { maxBytes: options.maxBytes },
    );
    const services = yield* Layer.build(
      HttpRouter.serve(routeLayer, { disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provide(WorkspacePaths.layer),
        Layer.provide(
          Layer.mock(KnownWorkspaces.KnownWorkspaces, {
            assertContains: (cwd: string) =>
              options.knownRoots.includes(cwd)
                ? Effect.void
                : Effect.fail(new KnownWorkspaces.UnknownWorkspaceError({ cwd })),
          }),
        ),
        Layer.provide(
          Layer.mock(EnvironmentAuth.EnvironmentAuth, {
            authenticateWebSocketUpgrade: () =>
              options.authFails === true
                ? Effect.fail(
                    new EnvironmentAuth.ServerAuthInvalidCredentialError({ diagnostic: "no" }),
                  )
                : Effect.succeed({
                    ...SESSION,
                    scopes: options.scopes ?? [AuthFilesystemWriteScope],
                  }),
          }),
        ),
        Layer.provideMerge(NodeServices.layer),
      ),
    );
    const server = Context.get(services, HttpServer.HttpServer);
    const origin = HttpServer.formatAddress(server.address).replace(/^http:\/\//, "");
    return { origin };
  });

function uploadUrl(
  origin: string,
  query: {
    readonly cwd: string;
    readonly directoryPath?: string;
    readonly fileName: string;
    readonly overwrite?: boolean;
  },
) {
  const params = new URLSearchParams({
    cwd: query.cwd,
    fileName: query.fileName,
  });
  if (query.directoryPath !== undefined) params.set("directoryPath", query.directoryPath);
  if (query.overwrite) params.set("overwrite", "1");
  return `http://${origin}${FILE_UPLOAD_PATH}?${params.toString()}`;
}

describe("fileUploadHttp", () => {
  it.live(
    "enforces auth, scope, known workspaces, path/symlink escape, size limit, and overwrite",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-upload-http-" });
        const workspaceDir = path.join(baseDir, "workspace");
        const outsideDir = path.join(baseDir, "outside");
        yield* fs.makeDirectory(path.join(workspaceDir, "sub"), { recursive: true });
        yield* fs.makeDirectory(outsideDir, { recursive: true });

        const symlinkDir = path.join(workspaceDir, "escape-link");
        yield* Effect.promise(() => NodeFSP.symlink(outsideDir, symlinkDir));

        const unauth = yield* serve({ knownRoots: [workspaceDir], authFails: true });
        const unauthRes = yield* Effect.promise(() =>
          fetch(uploadUrl(unauth.origin, { cwd: workspaceDir, fileName: "a.txt" }), {
            method: "POST",
            body: "hi",
          }),
        );
        expect(unauthRes.status).toBe(401);

        const readOnly = yield* serve({
          knownRoots: [workspaceDir],
          scopes: [AuthFilesystemReadScope],
        });
        const readOnlyRes = yield* Effect.promise(() =>
          fetch(uploadUrl(readOnly.origin, { cwd: workspaceDir, fileName: "a.txt" }), {
            method: "POST",
            body: "hi",
          }),
        );
        expect(readOnlyRes.status).toBe(403);

        const okServer = yield* serve({ knownRoots: [workspaceDir], maxBytes: 16 });

        const unknownRes = yield* Effect.promise(() =>
          fetch(uploadUrl(okServer.origin, { cwd: outsideDir, fileName: "a.txt" }), {
            method: "POST",
            body: "hi",
          }),
        );
        expect(unknownRes.status).toBe(403);

        const traversalDirRes = yield* Effect.promise(() =>
          fetch(
            uploadUrl(okServer.origin, {
              cwd: workspaceDir,
              directoryPath: "../outside",
              fileName: "a.txt",
            }),
            { method: "POST", body: "hi" },
          ),
        );
        expect(traversalDirRes.status).toBe(400);

        const traversalNameRes = yield* Effect.promise(() =>
          fetch(uploadUrl(okServer.origin, { cwd: workspaceDir, fileName: "../evil.txt" }), {
            method: "POST",
            body: "hi",
          }),
        );
        expect(traversalNameRes.status).toBe(400);

        const symlinkRes = yield* Effect.promise(() =>
          fetch(
            uploadUrl(okServer.origin, {
              cwd: workspaceDir,
              directoryPath: "escape-link",
              fileName: "pwn.txt",
            }),
            { method: "POST", body: "hi" },
          ),
        );
        expect(symlinkRes.status).toBe(403);

        const gitRes = yield* Effect.promise(() =>
          fetch(
            uploadUrl(okServer.origin, {
              cwd: workspaceDir,
              directoryPath: ".git",
              fileName: "config",
            }),
            { method: "POST", body: "hi" },
          ),
        );
        expect(gitRes.status).toBe(403);

        const tooLargeRes = yield* Effect.promise(() =>
          fetch(uploadUrl(okServer.origin, { cwd: workspaceDir, fileName: "big.bin" }), {
            method: "POST",
            body: "0123456789abcdef01",
          }),
        );
        expect(tooLargeRes.status).toBe(413);
        expect(yield* fs.exists(path.join(workspaceDir, "big.bin"))).toBe(false);

        const createdRes = yield* Effect.promise(() =>
          fetch(
            uploadUrl(okServer.origin, {
              cwd: workspaceDir,
              directoryPath: "sub",
              fileName: "note.bin",
            }),
            { method: "POST", body: new Uint8Array([1, 2, 3, 4]) },
          ),
        );
        expect(createdRes.status).toBe(201);
        expect(
          new Uint8Array(yield* fs.readFile(path.join(workspaceDir, "sub", "note.bin"))),
        ).toEqual(new Uint8Array([1, 2, 3, 4]));

        const conflictRes = yield* Effect.promise(() =>
          fetch(
            uploadUrl(okServer.origin, {
              cwd: workspaceDir,
              directoryPath: "sub",
              fileName: "note.bin",
            }),
            { method: "POST", body: new Uint8Array([9, 9]) },
          ),
        );
        expect(conflictRes.status).toBe(409);
        expect(
          new Uint8Array(yield* fs.readFile(path.join(workspaceDir, "sub", "note.bin"))),
        ).toEqual(new Uint8Array([1, 2, 3, 4]));

        const overwriteRes = yield* Effect.promise(() =>
          fetch(
            uploadUrl(okServer.origin, {
              cwd: workspaceDir,
              directoryPath: "sub",
              fileName: "note.bin",
              overwrite: true,
            }),
            { method: "POST", body: new Uint8Array([9, 9]) },
          ),
        );
        expect(overwriteRes.status).toBe(200);
        expect(
          new Uint8Array(yield* fs.readFile(path.join(workspaceDir, "sub", "note.bin"))),
        ).toEqual(new Uint8Array([9, 9]));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
