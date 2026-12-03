// @effect-diagnostics globalFetch:off - exercises real fetch(..., { signal }) + AbortController disconnect against a live Node HTTP server.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderInstanceId,
  TextGenerationError,
  type AuthEnvironmentScope,
  type ModelSelection,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServer } from "effect/http";
import { describe } from "vite-plus/test";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import {
  makeTextTranslateRouteLayer,
  TEXT_TRANSLATE_PATH,
  textTranslateRouteLayer,
} from "./textTranslateHttp.cn.ts";

const SESSION = {
  sessionId: AuthSessionId.make("translate-test"),
  subject: "translate-test",
  method: "bearer-access-token" as const,
};

async function postJson(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function startAbortablePost(url: string, body: unknown) {
  const controller = new AbortController();
  const promise = fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: controller.signal,
  }).catch((error: unknown) => error);
  return { controller, promise };
}

const serve = (options: {
  readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
  readonly authFails?: boolean;
  readonly settings?: ServerSettings;
  readonly timeoutMs?: number;
  readonly generate?: (
    input: TextGeneration.TranscriptionPostProcessingInput,
  ) => Effect.Effect<TextGeneration.TranscriptionPostProcessingResult, TextGenerationError>;
}) =>
  Effect.gen(function* () {
    const routeLayer =
      options.timeoutMs === undefined
        ? textTranslateRouteLayer
        : makeTextTranslateRouteLayer({ timeoutMs: options.timeoutMs });

    const services = yield* Layer.build(
      HttpRouter.serve(routeLayer, { disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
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
                    scopes: options.scopes ?? [AuthOrchestrationOperateScope],
                  }),
          }),
        ),
        Layer.provide(
          Layer.mock(ServerSettingsModule.ServerSettingsService, {
            getSettings: Effect.succeed(options.settings ?? DEFAULT_SERVER_SETTINGS),
          }),
        ),
        Layer.provide(
          Layer.succeed(
            TextGeneration.TextGeneration,
            TextGeneration.TextGeneration.of({
              generateTranscriptionPostProcessing:
                options.generate ?? (() => Effect.succeed({ transcription: "默认译文" })),
              generateCommitMessage: () => Effect.die("unused"),
              generatePrContent: () => Effect.die("unused"),
              generateBranchName: () => Effect.die("unused"),
              generateThreadTitle: () => Effect.die("unused"),
              generateReviewGuide: () => Effect.die("unused"),
            }),
          ),
        ),
      ),
    );
    const server = Context.get(services, HttpServer.HttpServer);
    const origin = HttpServer.formatAddress(server.address).replace(/^http:\/\//, "");
    const url = `http://${origin}${TEXT_TRANSLATE_PATH}`;
    return { url };
  });

describe("textTranslateHttp", () => {
  it.live("enforces auth, scope, and request validation", () =>
    Effect.gen(function* () {
      const unauth = yield* serve({ authFails: true });
      const res401 = yield* Effect.promise(() => postJson(unauth.url, { body: "Hello" }));
      expect(res401.status).toBe(401);

      const readOnly = yield* serve({ scopes: [AuthOrchestrationReadScope] });
      const res403 = yield* Effect.promise(() => postJson(readOnly.url, { body: "Hello" }));
      expect(res403.status).toBe(403);

      const valid = yield* serve({});
      const resEmpty = yield* Effect.promise(() =>
        postJson(valid.url, { title: "   ", body: "   " }),
      );
      expect(resEmpty.status).toBe(400);
      expect(resEmpty.headers.get("cache-control")).toBe("no-store");

      const oversized = yield* Effect.promise(() =>
        postJson(valid.url, { body: "a".repeat(130 * 1024) }),
      );
      expect(oversized.status).toBe(400);
    }).pipe(Effect.scoped),
  );

  it.live(
    "returns viaCli=true for CLI selection, viaCli=false for enabled HTTP generator, and respects projectId",
    () =>
      Effect.gen(function* () {
        const seenSelections: Array<ModelSelection> = [];
        const generatorId = ProviderInstanceId.make("tg-1");
        const projectId = ProjectId.make("proj-1");
        const settings: ServerSettings = {
          ...DEFAULT_SERVER_SETTINGS,
          textGenerators: {
            [generatorId]: {
              kind: "openaiCompatible",
              label: "Local LLM",
              baseUrl: "http://127.0.0.1:8000/v1",
              apiKey: "sk-test",
              enabled: true,
            },
          },
          projectSettingsOverrides: {
            [projectId]: {
              textGenerationModelSelection: {
                instanceId: generatorId,
                model: "qwen-translate",
              },
            },
          },
        };

        const { url } = yield* serve({
          settings,
          generate: (input) => {
            seenSelections.push(input.modelSelection);
            return Effect.succeed({ transcription: "已翻译" });
          },
        });

        const cliRes = yield* Effect.promise(() => postJson(url, { body: "Hello world" }));
        expect(cliRes.status).toBe(200);
        expect(cliRes.headers.get("cache-control")).toBe("no-store");
        expect(yield* Effect.promise(() => cliRes.json())).toEqual({
          body: "已翻译",
          viaCli: true,
          truncated: false,
        });

        const httpRes = yield* Effect.promise(() =>
          postJson(url, { body: "Hello project", projectId }),
        );
        expect(httpRes.status).toBe(200);
        expect(yield* Effect.promise(() => httpRes.json())).toEqual({
          body: "已翻译",
          viaCli: false,
          truncated: false,
        });
        expect(seenSelections[1]).toEqual({
          instanceId: generatorId,
          model: "qwen-translate",
        });
      }).pipe(Effect.scoped),
  );

  it.live(
    "interrupts underlying TextGeneration when real fetch client aborts the HTTP request",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const interrupted = yield* Deferred.make<void>();

        const { url } = yield* serve({
          generate: () =>
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
            ),
        });

        const { controller, promise } = startAbortablePost(url, { body: "Slow request" });

        yield* Deferred.await(started);
        controller.abort();

        const outcome = yield* Effect.promise(() => promise);
        expect(outcome).toBeInstanceOf(Error);
        yield* Deferred.await(interrupted);
      }).pipe(Effect.scoped),
  );

  it.live("returns 504 and interrupts underlying TextGeneration on server timeout", () =>
    Effect.gen(function* () {
      const interrupted = yield* Deferred.make<void>();

      const { url } = yield* serve({
        timeoutMs: 40,
        generate: () =>
          Effect.never.pipe(Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined))),
      });

      const response = yield* Effect.promise(() => postJson(url, { body: "Timeout test" }));

      expect(response.status).toBe(504);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const json = (yield* Effect.promise(() => response.json())) as { error: string };
      expect(json.error).toContain("超时");
      yield* Deferred.await(interrupted);
    }).pipe(Effect.scoped),
  );
});
