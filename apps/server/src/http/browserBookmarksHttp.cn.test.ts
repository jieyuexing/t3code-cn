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
  BROWSER_BOOKMARKS_FILE,
  BROWSER_BOOKMARKS_PATH,
  browserBookmarksRouteLayer,
  DEFAULT_BROWSER_BOOKMARKS,
  MAX_BOOKMARKS_BODY_BYTES,
  MAX_BOOKMARKS_COUNT,
  type BrowserBookmark,
} from "./browserBookmarksHttp.cn.ts";

const SESSION = {
  sessionId: AuthSessionId.make("bookmarks-test"),
  subject: "bookmarks-test",
  method: "bearer-access-token" as const,
};

const serve = (options: {
  readonly root: string;
  readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
  readonly authFails?: boolean;
  readonly savedText?: string;
  readonly warnings?: Array<string>;
}) =>
  Effect.gen(function* () {
    const serverConfig = yield* Layer.build(
      ServerConfig.layerTest(options.root, { prefix: "t3-bookmarks-state-" }),
    );
    const { stateDir } = Context.get(serverConfig, ServerConfig.ServerConfig);
    const bookmarksFile = `${stateDir}/${BROWSER_BOOKMARKS_FILE}`;
    const fs = yield* FileSystem.FileSystem;
    if (options.savedText !== undefined) {
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* fs.writeFileString(bookmarksFile, options.savedText);
    }

    const warningLogger = Logger.make(({ logLevel, message }) => {
      if (logLevel === "Warn" && options.warnings) {
        options.warnings.push(
          Array.isArray(message) ? message.map(String).join(" ") : String(message),
        );
      }
    });

    const services = yield* Layer.build(
      HttpRouter.serve(browserBookmarksRouteLayer, { disableListenLog: true }).pipe(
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
                    scopes: options.scopes ?? [AuthOrchestrationOperateScope],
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
          `http://${origin.replace(/^http:\/\//, "")}${BROWSER_BOOKMARKS_PATH}`,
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

    return { request, stateDir, bookmarksFile };
  });

const withWorkspace = <A, E>(
  body: (root: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "t3-bookmarks-http-" }),
    );
    return yield* body(root);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.live("refuses unauthenticated and under-scoped callers with no-store", () =>
  withWorkspace((root) =>
    Effect.gen(function* () {
      const denied = yield* serve({ root, authFails: true });
      const getDenied = yield* denied.request("GET");
      expect(getDenied.status).toBe(401);
      expect((yield* denied.request("PUT", { version: 1, items: [] })).status).toBe(401);

      const readOnly = yield* serve({ root, scopes: [AuthOrchestrationReadScope] });
      expect((yield* readOnly.request("GET")).status).toBe(403);
      expect((yield* readOnly.request("PUT", { version: 1, items: [] })).status).toBe(403);
      expect(yield* (yield* FileSystem.FileSystem).exists(readOnly.bookmarksFile)).toBe(false);
    }),
  ),
);

it.live("returns default bookmarks without creating a file when none exists", () =>
  withWorkspace((root) =>
    Effect.gen(function* () {
      const api = yield* serve({ root });
      const response = yield* api.request("GET");
      expect(response.status).toBe(200);
      expect(response.cacheControl).toBe("no-store");
      expect(response.json).toEqual({
        version: 1,
        items: DEFAULT_BROWSER_BOOKMARKS,
        degraded: false,
      });
      expect(yield* (yield* FileSystem.FileSystem).exists(api.bookmarksFile)).toBe(false);
    }),
  ),
);

it.live("saves valid bookmarks atomically and normalizes hosts and URLs", () =>
  withWorkspace((root) =>
    Effect.gen(function* () {
      const api = yield* serve({ root });
      const put = yield* api.request("PUT", {
        version: 1,
        items: [
          {
            id: "  docs ",
            title: "  T3 Docs  ",
            url: " https://Docs.Example.com ",
            hosts: ["Docs.Example.com", "DOCS.EXAMPLE.COM", "alt.example.com"],
            profileId: " work ",
            pinToSidebar: true,
          },
          {
            id: "local",
            title: "Local App",
            url: "http://127.0.0.1:3000/app",
            hosts: [],
            pinToSidebar: false,
          },
        ],
      });
      expect(put.status).toBe(200);
      expect(put.cacheControl).toBe("no-store");
      expect(put.json).toEqual({
        version: 1,
        degraded: false,
        items: [
          {
            id: "docs",
            title: "T3 Docs",
            url: "https://docs.example.com/",
            hosts: ["docs.example.com", "alt.example.com"],
            profileId: "work",
            pinToSidebar: true,
          },
          {
            id: "local",
            title: "Local App",
            url: "http://127.0.0.1:3000/app",
            hosts: ["127.0.0.1"],
            pinToSidebar: false,
          },
        ],
      });

      const fs = yield* FileSystem.FileSystem;
      const entries = yield* fs.readDirectory(api.stateDir);
      expect(entries.filter((entry) => entry.startsWith(BROWSER_BOOKMARKS_FILE))).toEqual([
        BROWSER_BOOKMARKS_FILE,
      ]);

      const fetched = yield* api.request("GET");
      expect(fetched.status).toBe(200);
      expect(fetched.json).toEqual(put.json);
    }),
  ),
);

it.live(
  "returns defaults with degraded: true and warning on damaged file without overwriting it",
  () =>
    withWorkspace((root) =>
      Effect.gen(function* () {
        const warnings: Array<string> = [];
        const brokenJson = "{ broken json";
        const damaged = yield* serve({ root, savedText: brokenJson, warnings });
        const res1 = yield* damaged.request("GET");
        expect(res1.status).toBe(200);
        expect(res1.cacheControl).toBe("no-store");
        expect(res1.json).toEqual({
          version: 1,
          items: DEFAULT_BROWSER_BOOKMARKS,
          degraded: true,
        });
        expect(warnings.length).toBeGreaterThan(0);
        const fs = yield* FileSystem.FileSystem;
        expect(yield* fs.readFileString(damaged.bookmarksFile)).toBe(brokenJson);

        const invalidSchemaText = JSON.stringify({
          version: 1,
          items: [{ id: "bad", title: "Bad", url: "javascript:alert(1)", hosts: [] }],
        });
        const invalidWarnings: Array<string> = [];
        const invalid = yield* serve({
          root,
          savedText: invalidSchemaText,
          warnings: invalidWarnings,
        });
        const res2 = yield* invalid.request("GET");
        expect(res2.status).toBe(200);
        expect(res2.json).toEqual({
          version: 1,
          items: DEFAULT_BROWSER_BOOKMARKS,
          degraded: true,
        });
        expect(invalidWarnings.length).toBeGreaterThan(0);
        expect(yield* fs.readFileString(invalid.bookmarksFile)).toBe(invalidSchemaText);
      }),
    ),
);

it.live("rejects invalid PUT payloads with 400 and preserves existing saved bookmarks", () =>
  withWorkspace((root) =>
    Effect.gen(function* () {
      const api = yield* serve({ root });
      const initial: ReadonlyArray<BrowserBookmark> = [
        { id: "keep", title: "Keep", url: "https://keep.example/", hosts: ["keep.example"] },
      ];
      expect((yield* api.request("PUT", { version: 1, items: initial })).status).toBe(200);
      const fs = yield* FileSystem.FileSystem;
      const before = yield* fs.readFileString(api.bookmarksFile);

      const validItem = {
        id: "ok",
        title: "Ok",
        url: "https://ok.example/",
        hosts: ["ok.example"],
      };
      const tooManyItems = Array.from({ length: MAX_BOOKMARKS_COUNT + 1 }, (_, index) => ({
        id: `item-${index}`,
        title: `Item ${index}`,
        url: `https://example.com/${index}`,
        hosts: [],
      }));

      for (const badBody of [
        {},
        { version: 2, items: [] },
        { version: 1, items: "nope" },
        { version: 1, items: tooManyItems },
        { version: 1, items: [{ ...validItem, id: "" }] },
        { version: 1, items: [{ ...validItem, id: "a".repeat(65) }] },
        { version: 1, items: [validItem, validItem] },
        { version: 1, items: [{ ...validItem, title: "   " }] },
        { version: 1, items: [{ ...validItem, title: "长".repeat(61) }] },
        { version: 1, items: [{ ...validItem, url: "javascript:alert(1)" }] },
        { version: 1, items: [{ ...validItem, url: "file:///etc/passwd" }] },
        { version: 1, items: [{ ...validItem, url: "ftp://example.com/a" }] },
        { version: 1, items: [{ ...validItem, url: "not a url" }] },
        { version: 1, items: [{ ...validItem, url: `https://example.com/${"a".repeat(2040)}` }] },
        { version: 1, items: [{ ...validItem, hosts: ["https://ok.example"] }] },
        { version: 1, items: [{ ...validItem, hosts: ["*.ok.example"] }] },
        { version: 1, items: [{ ...validItem, hosts: ["bad host"] }] },
        { version: 1, items: [{ ...validItem, profileId: "   " }] },
        { version: 1, items: [{ ...validItem, profileId: "p".repeat(129) }] },
        { version: 1, items: [{ ...validItem, pinToSidebar: "yes" }] },
      ]) {
        const result = yield* api.request("PUT", badBody);
        expect(result.status, JSON.stringify(badBody).slice(0, 100)).toBe(400);
        expect(result.cacheControl).toBe("no-store");
      }

      expect((yield* api.request("PUT", "{not json", { raw: true })).status).toBe(400);

      const oversized = JSON.stringify({
        version: 1,
        items: [
          {
            ...validItem,
            title: "x",
            url: `https://example.com/?q=${"a".repeat(MAX_BOOKMARKS_BODY_BYTES)}`,
          },
        ],
      });
      expect((yield* api.request("PUT", oversized, { raw: true })).status).toBe(400);
      expect(yield* fs.readFileString(api.bookmarksFile)).toBe(before);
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
            items: [
              {
                id: `b-${index}`,
                title: `Site ${index}`,
                url: `https://site-${index}.example/`,
                hosts: [],
              },
            ],
          }),
        ),
        { concurrency: "unbounded" },
      );
      expect(results.every((result) => result.status === 200)).toBe(true);
      const fetched = yield* api.request("GET");
      expect(fetched.status).toBe(200);
      expect(fetched.json.degraded).toBe(false);
      expect(Array.isArray(fetched.json.items)).toBe(true);
      expect((fetched.json.items as Array<unknown>).length).toBe(1);
    }),
  ),
);
