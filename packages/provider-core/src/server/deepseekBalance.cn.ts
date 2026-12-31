import {
  ApiBalanceAmount,
  type ServerProviderUsageLimits,
} from "@t3tools/contracts/providerUsageLimits";
import type { ResolvedProviderInstanceEnvironment } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { mergeProviderInstanceEnvironment } from "./instanceEnvironment.ts";

const BALANCE_URL = "https://api.deepseek.com/user/balance";
const CurrencyBalance = Schema.Struct({
  currency: Schema.Literals(["CNY", "USD"]),
  total_balance: ApiBalanceAmount,
  topped_up_balance: ApiBalanceAmount,
  granted_balance: ApiBalanceAmount,
});
const toBalance = (entry: typeof CurrencyBalance.Type) => ({
  currency: entry.currency,
  total: entry.total_balance,
  toppedUp: entry.topped_up_balance,
  granted: entry.granted_balance,
});

const BalanceResponse = Schema.Struct({
  is_available: Schema.Boolean,
  balance_infos: Schema.Array(CurrencyBalance),
}).check(
  Schema.makeFilter(
    ({ is_available, balance_infos }) =>
      (!is_available || balance_infos.length > 0) &&
      new Set(balance_infos.map(({ currency }) => currency)).size === balance_infos.length,
  ),
);

export const configuredDeepSeekApiKey = (environment: ResolvedProviderInstanceEnvironment) =>
  mergeProviderInstanceEnvironment(environment, {}).pipe(
    Effect.map(({ DEEPSEEK_API_KEY }) => DEEPSEEK_API_KEY?.trim() || undefined),
  );

export const readDeepSeekBalance = Effect.fnUntraced(function* (
  apiKey: string,
  checkedAt?: string,
): Effect.fn.Return<ServerProviderUsageLimits, never, HttpClient.HttpClient | Digest.Digest> {
  if (!/^[A-Za-z0-9._~+/-]+=*$/u.test(apiKey)) {
    return {
      checkedAt: checkedAt ?? DateTime.formatIso(yield* DateTime.now),
      windows: [],
      unavailable: { reason: "unsupported" },
      apiBalance: { status: "failed" },
    };
  }
  const client = yield* HttpClient.HttpClient;
  const digest = yield* Digest.Digest;
  const fingerprint = yield* digest
    .digest(Digest.sha256, new TextEncoder().encode(`deepseek\0${apiKey}`))
    .pipe(
      Effect.map(Hex.encode),
      Effect.orElseSucceed(() => undefined),
    );
  const apiBalance = yield* client
    .execute(HttpClientRequest.get(BALANCE_URL).pipe(HttpClientRequest.bearerToken(apiKey)))
    .pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(BalanceResponse)),
      Effect.map(
        ({ is_available, balance_infos }) =>
          ({
            status: "reported",
            available: is_available,
            balances: balance_infos.map(toBalance),
          }) satisfies NonNullable<ServerProviderUsageLimits["apiBalance"]>,
      ),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      Effect.timeout("5 seconds"),
      Effect.orElseSucceed(() => ({ status: "failed" as const })),
    );
  return {
    checkedAt: checkedAt ?? DateTime.formatIso(yield* DateTime.now),
    windows: [],
    // 旧客户端用此标记跳过没有订阅窗口的回执。
    unavailable: { reason: "unsupported" },
    ...(fingerprint ? { credentialFingerprint: fingerprint } : {}),
    apiBalance,
  };
});
