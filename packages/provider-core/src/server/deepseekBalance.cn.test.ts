import * as NodeAssert from "node:assert/strict";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { readDeepSeekBalance } from "./deepseekBalance.cn.ts";

const checkedAt = "2026-12-31T01:00:00.000Z";
const fixtureKey = "fake-fixture-secret";
const read = (body: unknown, status = 200) =>
  readDeepSeekBalance(fixtureKey, checkedAt).pipe(
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request, _url, _signal, fiber) =>
        Effect.sync(() => {
          NodeAssert.equal(request.method, "GET");
          NodeAssert.equal(request.url, "https://api.deepseek.com/user/balance");
          NodeAssert.equal(request.headers.authorization, `Bearer ${fixtureKey}`);
          NodeAssert.equal(
            Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)?.redirect,
            "error",
          );
          return HttpClientResponse.fromWeb(request, Response.json(body, { status }));
        }),
      ),
    ),
    Effect.provide(NodeCrypto.layer),
  );

it.effect("keeps exact amounts above CNY 100 and preserves USD, zero, and availability", () =>
  Effect.gen(function* () {
    const cny = {
      currency: "CNY",
      total_balance: "108.04",
      topped_up_balance: "100.00",
      granted_balance: "8.04",
    };
    const usd = {
      currency: "USD",
      total_balance: "0.00",
      topped_up_balance: "0.00",
      granted_balance: "0.00",
    };
    const cnyOnly = yield* read({ is_available: true, balance_infos: [cny] });
    const multiple = yield* read({ is_available: false, balance_infos: [cny, usd] });
    NodeAssert.deepEqual(cnyOnly.apiBalance, {
      status: "reported",
      available: true,
      balances: [{ currency: "CNY", total: "108.04", toppedUp: "100.00", granted: "8.04" }],
    });
    NodeAssert.deepEqual(multiple.apiBalance, {
      status: "reported",
      available: false,
      balances: [
        { currency: "CNY", total: "108.04", toppedUp: "100.00", granted: "8.04" },
        { currency: "USD", total: "0.00", toppedUp: "0.00", granted: "0.00" },
      ],
    });
    NodeAssert.deepEqual(multiple.windows, []);
    NodeAssert.equal(multiple.checkedAt, checkedAt);
    NodeAssert.match(multiple.credentialFingerprint ?? "", /^[a-f\d]{64}$/u);
    NodeAssert.equal(multiple.credentialFingerprint, cnyOnly.credentialFingerprint);
  }),
);

it.effect("reports refusals and malformed finance data without response text or fake amounts", () =>
  Effect.gen(function* () {
    const invalidAmount = {
      currency: "USD",
      total_balance: "1e2",
      topped_up_balance: "100.00",
      granted_balance: "0.00",
    };
    const rejected = yield* read({ error: fixtureKey, detail: "untrusted response" }, 401);
    const malformed = yield* read({ is_available: true, balance_infos: [invalidAmount] });
    const missing = yield* read({ is_available: true, balance_infos: [] });
    const suspended = yield* read({ is_available: false, balance_infos: [] });
    NodeAssert.deepEqual(suspended.apiBalance, {
      status: "reported",
      available: false,
      balances: [],
    });
    for (const result of [rejected, malformed, missing]) {
      NodeAssert.deepEqual(result.apiBalance, { status: "failed" });
      NodeAssert.deepEqual(result.windows, []);
      NodeAssert.doesNotMatch(
        JSON.stringify(result),
        /fake-fixture-secret|untrusted response|1e2/u,
      );
    }
  }),
);
