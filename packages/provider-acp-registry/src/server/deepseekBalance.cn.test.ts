import * as NodeAssert from "node:assert/strict";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import { usageReports } from "@t3tools/provider-core/server/usageLimits";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { AcpRegistrySettings } from "../settings.ts";
import { makeDeepSeekHarnessBalanceProbe } from "./deepseekBalance.cn.ts";

const config = Schema.decodeSync(AcpRegistrySettings)({ agentId: "deepseek-harness" });
const environment = [{ name: "DEEPSEEK_API_KEY", value: "fake-configured-key", sensitive: true }];

it.effect("only wires enabled stock DeepSeek Registry entries with an explicit key", () =>
  Effect.gen(function* () {
    for (const [settings, env] of [
      [config, []],
      [config, [{ ...environment[0]!, value: " " }]],
      [{ ...config, enabled: false }, environment],
      [{ ...config, agentId: "kimi" }, environment],
      [{ ...config, agentId: "DeepSeek-Harness" }, environment],
      [{ ...config, source: "local" as const }, environment],
      [{ ...config, commandPath: "/fixture/custom-dsh" }, environment],
      [{ ...config, commandArgs: ["custom"] }, environment],
    ] as const) {
      NodeAssert.deepEqual(yield* makeDeepSeekHarnessBalanceProbe(settings, env), {});
    }
  }).pipe(
    Effect.provide(NodeCrypto.layer),
    Effect.provideService(HostProcess.Environment, { DEEPSEEK_API_KEY: "fake-host-key" }),
  ),
);

const provider: ServerProvider = {
  instanceId: ProviderInstanceId.make("deepseek_fixture"),
  driver: ProviderDriverKind.make("acpRegistry"),
  enabled: true,
  installed: false,
  version: null,
  status: "warning",
  auth: { status: "unknown" },
  checkedAt: "2026-12-31T01:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};
const layer = TestProviderHost.layer({ runBackgroundWork: false }).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.layer(layer, { excludeTestServices: true })("DeepSeek Harness usage refresh", (it) => {
  it.effect("publishes independent reads and retains them through health refreshes", () =>
    Effect.gen(function* () {
      let reads = 0;
      const client = HttpClient.make((request) =>
        Effect.sync(() => {
          NodeAssert.equal(request.headers.authorization, "Bearer fake-configured-key");
          reads += 1;
          return HttpClientResponse.fromWeb(
            request,
            Response.json({
              is_available: true,
              balance_infos: [
                {
                  currency: "USD",
                  total_balance: `${reads}.00`,
                  topped_up_balance: `${reads}.00`,
                  granted_balance: "0.00",
                },
              ],
            }),
          );
        }),
      );
      const probe = yield* makeDeepSeekHarnessBalanceProbe(config, environment).pipe(
        Effect.provideService(HttpClient.HttpClient, client),
      );
      const snapshot = yield* makeManagedServerProvider({
        resolveMaintenance: () =>
          Effect.succeed(
            makeManualOnlyProviderMaintenanceCapabilities({
              provider: provider.driver,
              packageName: null,
            }),
          ),
        getSettings: Effect.succeed(config),
        streamSettings: Stream.empty,
        haveSettingsChanged: () => false,
        initialSnapshot: () => Effect.succeed(provider),
        checkProvider: Effect.succeed(provider),
        refreshOnInterval: false,
        ...probe,
      });
      NodeAssert.equal(reads, 0);
      yield* snapshot.refreshUsage!({ fresh: true });
      const first = (yield* snapshot.getSnapshot).usageLimits;
      NodeAssert.equal(reads, 1);
      NodeAssert.ok(first?.apiBalance?.status === "reported");
      NodeAssert.equal(first.apiBalance.balances[0]?.total, "1.00");
      yield* snapshot.refresh;
      NodeAssert.equal(reads, 1);
      NodeAssert.equal((yield* snapshot.getSnapshot).usageLimits, first);
      yield* snapshot.refreshUsage!({ fresh: true });
      const second = (yield* snapshot.getSnapshot).usageLimits;
      NodeAssert.ok(second?.apiBalance?.status === "reported");
      NodeAssert.equal(second.apiBalance.balances[0]?.total, "2.00");
      NodeAssert.deepEqual(second.windows, []);
      NodeAssert.deepEqual(usageReports({ ...provider, usageLimits: second }), [provider]);
    }),
  );
});
