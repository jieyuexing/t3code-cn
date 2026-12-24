// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { AuthOrchestrationReadScope, type AuthEnvironmentScope } from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as DateTime from "effect/DateTime";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { AUTO_TAGS_FILE } from "../orchestration-v2/autoTagReactor.cn.ts";
import { AUTO_TAG_RULES_PATH, autoTagRulesRouteLayer } from "./autoTagRulesHttp.cn.ts";

const SESSION = {
  sessionId: AuthSessionId.make("auto-tag-rules-test"),
  subject: "auto-tag-rules-test",
  method: "bearer-access-token" as const,
};

const serve = (options: {
  readonly root: string;
  readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
  readonly authFails?: boolean;
  readonly configText?: string;
}) =>
  Effect.gen(function* () {
    const serverConfig = yield* Layer.build(
      ServerConfig.layerTest(options.root, { prefix: "t3-auto-tag-rules-" }),
    );
    const { stateDir } = Context.get(serverConfig, ServerConfig.ServerConfig);
    const rulesFile = `${stateDir}/${AUTO_TAGS_FILE}`;
    const fs = yield* FileSystem.FileSystem;
    if (options.configText !== undefined) {
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* fs.writeFileString(rulesFile, options.configText);
    }

    const services = yield* Layer.build(
      HttpRouter.serve(autoTagRulesRouteLayer, { disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provide(Layer.succeedContext(serverConfig)),
        Layer.provide(NodeServices.layer),
        Layer.provide(
          Layer.mock(EnvironmentAuth.EnvironmentAuth, {
            authenticateWebSocketUpgrade: () =>
              options.authFails === true
                ? Effect.fail(
                    new EnvironmentAuth.ServerAuthInvalidCredentialError({ diagnostic: "no" }),
                  )
                : Effect.succeed({
                    ...SESSION,
                    scopes: options.scopes ?? [AuthOrchestrationReadScope],
                  }),
            authenticateHttpRequest: () =>
              options.authFails === true
                ? Effect.fail(
                    new EnvironmentAuth.ServerAuthInvalidCredentialError({ diagnostic: "no" }),
                  )
                : Effect.succeed({
                    ...SESSION,
                    scopes: options.scopes ?? [AuthOrchestrationReadScope],
                  }),
          }),
        ),
      ),
    );

    const server = Context.get(services, HttpServer.HttpServer);
    const origin = HttpServer.formatAddress(server.address);
    const client = yield* HttpClient.HttpClient;
    return {
      client,
      rulesFile,
      baseUrl: `http://${origin.replace(/^http:\/\//, "")}`,
    };
  });

const withRoot = <A, E, R>(use: (root: string) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      return yield* fs
        .makeTempDirectory({ prefix: "t3-auto-tag-rules-root-" })
        .pipe(Effect.tap((dir) => fs.makeDirectory(path.join(dir, ".git"), { recursive: true })));
    }),
    use,
    (dir) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore);
      }),
  );

it.live("requires AuthOrchestrationReadScope on GET /api/cn/auto-tag-rules", () =>
  withRoot((root) =>
    Effect.gen(function* () {
      const unauth = yield* serve({ root, authFails: true });
      const res401 = yield* unauth.client.execute(
        HttpClientRequest.get(`${unauth.baseUrl}${AUTO_TAG_RULES_PATH}`),
      );
      expect(res401.status).toBe(401);

      const noScope = yield* serve({ root, scopes: [] });
      const res403 = yield* noScope.client.execute(
        HttpClientRequest.get(`${noScope.baseUrl}${AUTO_TAG_RULES_PATH}`),
      );
      expect(res403.status).toBe(403);
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.live("returns only titlePatterns and projectNamePatterns, stripping server-only fields", () =>
  withRoot((root) =>
    Effect.gen(function* () {
      const { client, baseUrl, rulesFile } = yield* serve({
        root,
        configText: JSON.stringify({
          version: 1,
          rules: [
            {
              tag: "WORK",
              projectRoots: ["/workspace/universe"],
              relativePathPrefixes: ["demo-ops", ".local/tmp/acme"],
              mcpTools: [{ server: "mcp-hub", toolPattern: "internal__*" }],
              commandPatterns: ["ssh demo-host"],
              titlePatterns: [
                "^\\d{4}_(?:[A-Za-z][A-Za-z0-9]*-\\d+\\s+)?(?:acme|batch)(?![A-Za-z0-9-])",
              ],
              projectNamePatterns: ["^demo-ops$"],
            },
            {
              tag: "PATH_ONLY",
              relativePathPrefixes: ["only-paths"],
            },
          ],
        }),
      });

      const res = yield* client.execute(HttpClientRequest.get(`${baseUrl}${AUTO_TAG_RULES_PATH}`));
      expect(res.status).toBe(200);
      const body = (yield* res.json) as Record<string, unknown>;
      expect(body).toEqual({
        version: 1,
        rules: [
          {
            tag: "WORK",
            titlePatterns: [
              "^\\d{4}_(?:[A-Za-z][A-Za-z0-9]*-\\d+\\s+)?(?:acme|batch)(?![A-Za-z0-9-])",
            ],
            projectNamePatterns: ["^demo-ops$"],
          },
        ],
      });
      expect(JSON.stringify(body)).not.toContain("relativePathPrefixes");
      expect(JSON.stringify(body)).not.toContain("commandPatterns");
      expect(JSON.stringify(body)).not.toContain("mcpTools");
      expect(JSON.stringify(body)).not.toContain("projectRoots");

      // Missing or malformed file returns empty rules silently
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(rulesFile, "{bad-json");
      const nextTime = DateTime.toDate(DateTime.makeUnsafe("2026-12-08T13:00:00.000Z"));
      yield* fs.utimes(rulesFile, nextTime, nextTime);
      const malformedRes = yield* client.execute(
        HttpClientRequest.get(`${baseUrl}${AUTO_TAG_RULES_PATH}`),
      );
      expect(malformedRes.status).toBe(200);
      expect(yield* malformedRes.json).toEqual({ version: 1, rules: [] });
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.live("returns empty rules when cn-auto-tags.json is absent", () =>
  withRoot((root) =>
    Effect.gen(function* () {
      const { client, baseUrl } = yield* serve({ root });
      const res = yield* client.execute(HttpClientRequest.get(`${baseUrl}${AUTO_TAG_RULES_PATH}`));
      expect(res.status).toBe(200);
      expect(yield* res.json).toEqual({ version: 1, rules: [] });
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  ).pipe(Effect.provide(NodeServices.layer)),
);
