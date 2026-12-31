import type { ResolvedProviderInstanceEnvironment } from "@t3tools/contracts/providerInstance";
import {
  configuredDeepSeekApiKey,
  readDeepSeekBalance,
} from "@t3tools/provider-core/server/deepseek-balance";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";

import type { AcpRegistrySettings } from "../settings.ts";

export const makeDeepSeekHarnessBalanceProbe = Effect.fnUntraced(function* (
  settings: AcpRegistrySettings,
  environment: ResolvedProviderInstanceEnvironment,
) {
  if (
    !settings.enabled ||
    settings.source !== "registry" ||
    settings.agentId !== "deepseek-harness" ||
    settings.commandPath !== "" ||
    settings.commandArgs.length > 0
  )
    return {};

  const apiKey = yield* configuredDeepSeekApiKey(environment);
  if (!apiKey) return {};

  const digest = yield* Digest.Digest;
  const client = yield* Effect.serviceOption(HttpClient.HttpClient);
  const read = readDeepSeekBalance(apiKey).pipe(Effect.provideService(Digest.Digest, digest));
  return {
    usageProbeIndependentOfProviderHealth: true,
    checkUsageLimits: Option.isSome(client)
      ? read.pipe(Effect.provideService(HttpClient.HttpClient, client.value))
      : read.pipe(Effect.provide(FetchHttpClient.layer)),
  };
});
