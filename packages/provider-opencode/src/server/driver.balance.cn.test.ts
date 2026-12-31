import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import { usageReports } from "@t3tools/provider-core/server/usageLimits";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import { OpenCodeDriver } from "./driver.ts";
import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";
import * as OpenCode2Client from "./v2/OpenCode2ClientService.ts";
import { OPENCODE_2_RESPONSES } from "./probeResponses.fixture.ts";

const runtime = {
  runOpenCodeCommand: () => Effect.succeed({ stdout: "opencode v2.0.18\n", stderr: "", code: 0 }),
  startOpenCodeServerProcess: ({
    verify,
  }: Parameters<OpenCodeRuntime.OpenCodeRuntime["Service"]["startOpenCodeServerProcess"]>[0]) =>
    Effect.gen(function* () {
      const url = "http://127.0.0.1:4096";
      const version = verify ? yield* verify(url) : "2.0.18";
      return { url, version, isRunning: Effect.succeed(true), exitCode: Effect.never };
    }),
} as unknown as OpenCodeRuntime.OpenCodeRuntime["Service"];

const balanceRequested = Deferred.makeUnsafe<void>();
const server = HttpClient.make((request) => {
  const path = new URL(request.url).pathname;
  const located = (data: unknown) => ({ location: { directory: "/work" }, data });
  const body =
    request.url === "https://api.deepseek.com/user/balance"
      ? {
          is_available: true,
          balance_infos: [
            {
              currency: "CNY",
              total_balance: "8.00",
              topped_up_balance: "8.00",
              granted_balance: "0.00",
            },
          ],
        }
      : path === "/api/info"
        ? JSON.parse(OPENCODE_2_RESPONSES["/api/info"].body)
        : path === "/api/experimental/usage/limits"
          ? located({
              workspace: { id: "ws_1", name: "Work", usageURL: "https://opencode.ai/console" },
              budgets: [],
            })
          : located([]);
  const response = HttpClientResponse.fromWeb(request, Response.json(body));
  return request.url === "https://api.deepseek.com/user/balance"
    ? Deferred.succeed(balanceRequested, undefined).pipe(Effect.as(response))
    : Effect.succeed(response);
});

const layer = Layer.mergeAll(
  IdAllocator.layer,
  McpProviderSessions.layer,
  ProviderLatestVersions.layer,
  TestProviderHost.layer(),
  Layer.succeed(
    ProviderEventLoggers.ProviderEventLoggers,
    ProviderEventLoggers.NoOpProviderEventLoggers,
  ),
  Layer.succeed(OpenCodeRuntime.OpenCodeRuntime, runtime),
  // 先加载客户端模块，避免测试时钟在模块转换期间越过超时。
  Layer.effectDiscard(
    OpenCode2Client.makeLazy.pipe(
      Effect.flatMap((client) =>
        client.connect({ baseUrl: "http://127.0.0.1:4096", password: "" }),
      ),
    ),
  ),
).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      NodeServices.layer,
      NodeCrypto.layer,
      Layer.succeed(HttpClient.HttpClient, server),
    ),
  ),
);

it.layer(layer)("OpenCode DeepSeek balance", (it) => {
  it.effect("still reports that the Console workspace has no budgets", () =>
    Effect.gen(function* () {
      const instance = yield* OpenCodeDriver.create({
        instanceId: ProviderInstanceId.make("opencode-deepseek"),
        displayName: undefined,
        // 内联认证让用例不读本机的 OpenCode 登录文件和数据库。
        environment: [
          { name: "OPENCODE_AUTH_CONTENT", sensitive: true, value: "{}" },
          { name: "OPENCODE_API_KEY", sensitive: true, value: "" },
          { name: "DEEPSEEK_API_KEY", sensitive: true, value: "fake-deepseek-key" },
        ],
        enabled: true,
        usageAccess: Effect.succeed(true),
        config: OpenCodeDriver.defaultConfig(),
      });
      const checked = yield* instance.snapshot.streamChanges.pipe(
        Stream.filter((entry) => entry.usageLimits !== undefined),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(balanceRequested);
      yield* TestClock.adjust("5 seconds");
      const [snapshot] = Array.from(yield* Fiber.join(checked));
      assert.isDefined(snapshot?.usageLimits?.apiBalance);
      const [report] = usageReports(snapshot!);
      assert.strictEqual(report?.usageLimits?.apiBalance, undefined);
      assert.deepStrictEqual(report?.usageLimits?.windows, []);
      assert.match(report?.usageLimits?.credentialFingerprint ?? "", /ws_1/);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );
});
