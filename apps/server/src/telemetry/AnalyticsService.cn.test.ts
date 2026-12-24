import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { TelemetryTier } from "@t3tools/contracts/settings";

import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AnalyticsService from "./AnalyticsService.ts";

const sentRequests = (
  env: NodeJS.ProcessEnv,
  settings: { readonly telemetryTier?: TelemetryTier } = {},
  afterFirstFlush?: () => void,
) =>
  Effect.gen(function* () {
    const urls: Array<string> = [];
    const client = HttpClient.make((request) => {
      urls.push(request.url);
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(null, { status: 204 })),
      );
    });
    const layer = AnalyticsService.layer.pipe(
      Layer.provideMerge(
        ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-telemetry-cn-" }),
      ),
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({ T3CODE_TELEMETRY_HOST: "http://localhost" }),
        ),
      ),
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(HostProcess.Platform, "win32"),
          Layer.succeed(HostProcess.Architecture, "x64"),
          Layer.succeed(HostProcess.Environment, env),
          Layer.succeed(HttpClient.HttpClient, client),
          ManagedPolicy.layerTest(),
          ServerSettings.layerTest(settings),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const analytics = yield* AnalyticsService.AnalyticsService;
      yield* analytics.record("feature.used", { feature: "first" });
      yield* analytics.flush;
      afterFirstFlush?.();
      yield* analytics.record("feature.used", { feature: "second" });
      yield* analytics.flush;
    }).pipe(Effect.provide(layer));
    return urls;
  });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("fork telemetry default", (it) => {
  it.effect("sends nothing until the user turns telemetry on", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* sentRequests({}), []);
    }),
  );

  it.effect("sends once Minimal is chosen in Settings", () =>
    Effect.gen(function* () {
      assert.isAbove((yield* sentRequests({}, { telemetryTier: "minimal" })).length, 0);
    }),
  );

  it.effect("still sends when T3CODE_TELEMETRY_ENABLED=true", () =>
    Effect.gen(function* () {
      assert.isAbove((yield* sentRequests({ T3CODE_TELEMETRY_ENABLED: "true" })).length, 0);
    }),
  );

  it.effect("stays off after the desktop shell answers without the variable", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = {
        T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING: "1",
        T3CODE_TELEMETRY_ENABLED: "true",
      };
      const urls = yield* sentRequests(env, {}, () => {
        delete env.T3CODE_TELEMETRY_ENABLED;
        delete env.T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING;
      });
      assert.deepEqual(urls, []);
    }),
  );
});
