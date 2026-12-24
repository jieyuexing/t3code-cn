// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import {
  CN_RAIL_FILE,
  CN_RAIL_PATH,
  cnRailRouteLayer,
  DEFAULT_CN_RAIL_DOCUMENT,
  LEGACY_CN_RAIL_RELATIVE_PATH,
  MAX_RAIL_BODY_BYTES,
} from "./cnRailHttp.cn.ts";

const SESSION = {
  sessionId: AuthSessionId.make("cn-rail-test"),
  subject: "cn-rail-test",
  method: "bearer-access-token" as const,
};

const serve = (options: {
  readonly root: string;
  readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
  readonly authFails?: boolean;
  readonly savedText?: string;
  readonly legacyText?: string;
  readonly warnings?: Array<string>;
}) =>
  Effect.gen(function* () {
    const serverConfig = yield* Layer.build(
      ServerConfig.layerTest(options.root, { prefix: "t3-cn-rail-state-" }),
    );
    const { stateDir } = Context.get(serverConfig, ServerConfig.ServerConfig);
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const railFile = path.join(stateDir, CN_RAIL_FILE);
    const legacyFile = path.join(stateDir, LEGACY_CN_RAIL_RELATIVE_PATH);

    if (options.savedText !== undefined) {
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* fs.writeFileString(railFile, options.savedText);
    }
    if (options.legacyText !== undefined) {
      yield* fs.makeDirectory(path.dirname(legacyFile), { recursive: true });
      yield* fs.writeFileString(legacyFile, options.legacyText);
    }

    const warningLogger = Logger.make(({ logLevel, message }) => {
      if (logLevel === "Warn" && options.warnings) {
        options.warnings.push(
          Array.isArray(message) ? message.map(String).join(" ") : String(message),
        );
      }
    });

    const services = yield* Layer.build(
      HttpRouter.serve(cnRailRouteLayer, { disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provide(Layer.succeedContext(serverConfig)),
        Layer.provide(NodeServices.layer),
        Layer.provide(Logger.layer([warningLogger], { mergeWithExisting: false })),
        Layer.provide(
          Layer.mock(EnvironmentAuth.EnvironmentAuth, {
            authenticateWebSocketUpgrade: () =>
              options.authFails === true
                ? Effect.fail(
                    new EnvironmentAuth.ServerAuthInvalidCredentialError({ diagnostic: "no" }),
                  )
                : Effect.succeed({
                    ...SESSION,
                    scopes: options.scopes ?? [
                      AuthOrchestrationReadScope,
                      AuthOrchestrationOperateScope,
                    ],
                  }),
          }),
        ),
      ),
    );
    const server = Context.get(services, HttpServer.HttpServer);
    const origin = HttpServer.formatAddress(server.address);
    const request = (method: "GET" | "PUT", body?: unknown, init?: { readonly raw?: boolean }) =>
      HttpClient.execute(
        HttpClientRequest.make(method)(
          `http://${origin.replace(/^http:\/\//, "")}${CN_RAIL_PATH}`,
        ).pipe(
          body === undefined
            ? (self) => self
            : HttpClientRequest.setBody(
                HttpBody.text(
                  init?.raw === true ? String(body) : JSON.stringify(body),
                  "application/json",
                ),
              ),
        ),
      ).pipe(
        Effect.flatMap((response) =>
          Effect.map(response.json, (json) => ({
            status: response.status,
            cacheControl: response.headers["cache-control"],
            json: json as Record<string, unknown>,
          })),
        ),
        Effect.provide(FetchHttpClient.layer),
        Effect.orDie,
      );

    return { request, stateDir, railFile, legacyFile };
  });

const withWorkspace = <A, E>(
  body: (root: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "t3-cn-rail-http-" }),
    );
    return yield* body(root);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.live("enforces authentication and read/operate scopes with no-store", () =>
  withWorkspace((root) =>
    Effect.gen(function* () {
      const denied = yield* serve({ root, authFails: true });
      expect((yield* denied.request("GET")).status).toBe(401);
      expect((yield* denied.request("PUT", DEFAULT_CN_RAIL_DOCUMENT)).status).toBe(401);

      const readOnly = yield* serve({ root, scopes: [AuthOrchestrationReadScope] });
      const getOk = yield* readOnly.request("GET");
      expect(getOk.status).toBe(200);
      expect(getOk.cacheControl).toBe("no-store");
      expect((yield* readOnly.request("PUT", DEFAULT_CN_RAIL_DOCUMENT)).status).toBe(403);
      expect(yield* (yield* FileSystem.FileSystem).exists(readOnly.railFile)).toBe(false);
    }),
  ),
);

it.live("returns defaults without creating a file when neither rail file exists", () =>
  withWorkspace((root) =>
    Effect.gen(function* () {
      const api = yield* serve({ root });
      const response = yield* api.request("GET");
      expect(response.status).toBe(200);
      expect(response.cacheControl).toBe("no-store");
      expect(response.json).toEqual({
        ...DEFAULT_CN_RAIL_DOCUMENT,
        degraded: false,
      });
      expect(yield* (yield* FileSystem.FileSystem).exists(api.railFile)).toBe(false);
    }),
  ),
);

it.live(
  "falls back read-only to legacy plugins/rail.json and filters plugin, web, and needsYou items",
  () =>
    withWorkspace((root) =>
      Effect.gen(function* () {
        const legacyContent = JSON.stringify({
          enabled: false,
          items: [
            { _tag: "builtin", id: "needsYou" },
            { _tag: "builtin", id: "files" },
            { _tag: "plugin", pluginId: "t3-rss", viewId: "panel", title: "订阅" },
            {
              _tag: "web",
              id: "legacy-web",
              title: "Docs",
              url: "https://docs.example.com/",
            },
            { _tag: "builtin", id: "diff" },
            { _tag: "builtin", id: "files" },
          ],
        });
        const api = yield* serve({ root, legacyText: legacyContent });
        const response = yield* api.request("GET");
        expect(response.status).toBe(200);
        expect(response.cacheControl).toBe("no-store");
        expect(response.json).toEqual({
          version: 1,
          enabled: false,
          items: [
            { _tag: "builtin", id: "files" },
            { _tag: "builtin", id: "diff" },
          ],
          degraded: false,
        });

        const fs = yield* FileSystem.FileSystem;
        expect(yield* fs.exists(api.railFile)).toBe(false);
        expect(yield* fs.readFileString(api.legacyFile)).toBe(legacyContent);
      }),
    ),
);

it.live("prefers cn-rail.json over legacy plugins/rail.json and saves atomically", () =>
  withWorkspace((root) =>
    Effect.gen(function* () {
      const api = yield* serve({
        root,
        legacyText: JSON.stringify({
          enabled: false,
          items: [{ _tag: "builtin", id: "terminal" }],
        }),
      });
      const put = yield* api.request("PUT", {
        version: 1,
        enabled: true,
        items: [
          { _tag: "builtin", id: "diff" },
          { _tag: "builtin", id: "sideChat" },
        ],
      });
      expect(put.status).toBe(200);
      expect(put.cacheControl).toBe("no-store");
      expect(put.json).toEqual({
        version: 1,
        enabled: true,
        items: [
          { _tag: "builtin", id: "diff" },
          { _tag: "builtin", id: "sideChat" },
        ],
        degraded: false,
      });

      const fs = yield* FileSystem.FileSystem;
      const entries = yield* fs.readDirectory(api.stateDir);
      expect(entries.filter((entry) => entry.startsWith(CN_RAIL_FILE))).toEqual([CN_RAIL_FILE]);

      const fetched = yield* api.request("GET");
      expect(fetched.status).toBe(200);
      expect(fetched.json).toEqual(put.json);
    }),
  ),
);

it.live(
  "returns defaults with degraded: true and warning on damaged primary or legacy files without overwriting",
  () =>
    withWorkspace((root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;

        const brokenPrimary = "{ broken";
        const primaryWarnings: Array<string> = [];
        const damagedPrimary = yield* serve({
          root,
          savedText: brokenPrimary,
          warnings: primaryWarnings,
        });
        const res1 = yield* damagedPrimary.request("GET");
        expect(res1.status).toBe(200);
        expect(res1.json).toEqual({ ...DEFAULT_CN_RAIL_DOCUMENT, degraded: true });
        expect(primaryWarnings.length).toBeGreaterThan(0);
        expect(yield* fs.readFileString(damagedPrimary.railFile)).toBe(brokenPrimary);

        const brokenLegacy = JSON.stringify({ enabled: true, items: [{ _tag: "unknown" }] });
        const legacyWarnings: Array<string> = [];
        const damagedLegacy = yield* serve({
          root,
          legacyText: brokenLegacy,
          warnings: legacyWarnings,
        });
        const res2 = yield* damagedLegacy.request("GET");
        expect(res2.status).toBe(200);
        expect(res2.json).toEqual({ ...DEFAULT_CN_RAIL_DOCUMENT, degraded: true });
        expect(legacyWarnings.length).toBeGreaterThan(0);
        expect(yield* fs.exists(damagedLegacy.railFile)).toBe(false);
        expect(yield* fs.readFileString(damagedLegacy.legacyFile)).toBe(brokenLegacy);
      }),
    ),
);

it.live("rejects invalid PUT payloads with 400 and preserves existing saved config", () =>
  withWorkspace((root) =>
    Effect.gen(function* () {
      const api = yield* serve({ root });
      const initial = {
        version: 1,
        enabled: true,
        items: [{ _tag: "builtin", id: "files" }],
      };
      expect((yield* api.request("PUT", initial)).status).toBe(200);
      const fs = yield* FileSystem.FileSystem;
      const before = yield* fs.readFileString(api.railFile);

      for (const badBody of [
        {},
        { version: 2, enabled: true, items: [] },
        { version: 1, enabled: "yes", items: [] },
        { version: 1, enabled: true, items: [{ _tag: "builtin", id: "needsYou" }] },
        {
          version: 1,
          enabled: true,
          items: [{ _tag: "plugin", pluginId: "p", viewId: "v", title: "P" }],
        },
        {
          version: 1,
          enabled: true,
          items: [{ _tag: "web", id: "w", title: "W", url: "https://w.example/" }],
        },
        {
          version: 1,
          enabled: true,
          items: [
            { _tag: "builtin", id: "files" },
            { _tag: "builtin", id: "files" },
          ],
        },
      ]) {
        const result = yield* api.request("PUT", badBody);
        expect(result.status, JSON.stringify(badBody)).toBe(400);
        expect(result.cacheControl).toBe("no-store");
      }

      expect((yield* api.request("PUT", "{not json", { raw: true })).status).toBe(400);
      const oversized = `{"version":1,"enabled":true,"items":[],"pad":"${"a".repeat(MAX_RAIL_BODY_BYTES)}"}`;
      expect((yield* api.request("PUT", oversized, { raw: true })).status).toBe(400);
      expect(yield* fs.readFileString(api.railFile)).toBe(before);
    }),
  ),
);

it.live("serializes concurrent PUT requests without corrupting the file", () =>
  withWorkspace((root) =>
    Effect.gen(function* () {
      const api = yield* serve({ root });
      const results = yield* Effect.all(
        Array.from({ length: 8 }, (_, index) =>
          api.request("PUT", {
            version: 1,
            enabled: index % 2 === 0,
            items: [{ _tag: "builtin", id: index % 2 === 0 ? "browser" : "diff" }],
          }),
        ),
        { concurrency: "unbounded" },
      );
      expect(results.every((result) => result.status === 200)).toBe(true);
      const fetched = yield* api.request("GET");
      expect(fetched.status).toBe(200);
      expect(fetched.json.degraded).toBe(false);
    }),
  ),
);
