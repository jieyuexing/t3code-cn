// oxlint-disable effecttsgo/global-fetch-in-effect -- Exercises the real HTTP route with a stubbed upstream fetch.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { AuthAdministrativeClientScopes } from "@t3tools/contracts/auth";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import {
  BROWSER_DUB_PATH,
  MIMO_API_KEY_ENV,
  MIMO_ENDPOINT,
  buildMimoBody,
  makeBrowserDubRouteLayer,
  makeDubLimiter,
  synthesizeWithMimo,
  validateDubBody,
} from "./browserDubHttp.cn.ts";

const WAV_BASE64 = "UklGRiQAAABXQVZFZm10IBAAAAABAAEA";

const authLayer = EnvironmentAuth.layer.pipe(
  Layer.provideMerge(SessionStore.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "browser-dub-test-" })),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

interface Upstream {
  readonly calls: Array<{ url: string; headers: Headers; body: Record<string, unknown> }>;
}

const serve = (options: {
  readonly env: NodeJS.ProcessEnv;
  readonly reply?: () => Response | Promise<Response>;
  readonly now?: () => number;
}) =>
  Effect.gen(function* () {
    const upstream: Upstream = { calls: [] };
    const authServices = yield* Layer.build(authLayer);
    const auth = Context.get(authServices, EnvironmentAuth.EnvironmentAuth);
    const sessions = Context.get(authServices, SessionStore.SessionStore);
    const session = yield* sessions.issue({
      scopes: AuthAdministrativeClientScopes,
      method: "bearer-access-token",
    });
    const stubFetch: typeof fetch = async (url, init) => {
      upstream.calls.push({
        url: String(url),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)),
      });
      return (
        options.reply?.() ??
        Response.json({ choices: [{ message: { audio: { data: WAV_BASE64 } } }] })
      );
    };
    const services = yield* Layer.build(
      HttpRouter.serve(
        makeBrowserDubRouteLayer({ env: options.env, fetch: stubFetch, now: options.now }),
        { disableListenLog: true },
      ).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provideMerge(Layer.succeed(EnvironmentAuth.EnvironmentAuth, auth)),
        Layer.provideMerge(NodeServices.layer),
      ),
    );
    const origin = HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address);
    const call = (body: unknown, authorized = true) =>
      Effect.promise(() =>
        fetch(`${origin}${BROWSER_DUB_PATH}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(authorized ? { authorization: `Bearer ${session.token}` } : {}),
          },
          body: typeof body === "string" ? body : JSON.stringify(body),
        }).then(async (response) => ({
          status: response.status,
          headers: response.headers,
          text: await response.text(),
        })),
      );
    return { call, upstream };
  });

const keyed = { [MIMO_API_KEY_ENV]: "test-key" };

describe("validateDubBody", () => {
  it("accepts preset voices and design voices", () => {
    expect(validateDubBody({ text: "你好", voice: "冰糖" })).toEqual({
      text: "你好",
      voice: "冰糖",
      timeoutMs: 30_000,
    });
    expect(validateDubBody({ text: "你好", voice: { design: "沉稳男声" } })).toEqual({
      text: "你好",
      voice: { design: "沉稳男声" },
      timeoutMs: 30_000,
    });
  });

  it("clamps timeout_ms into 1..30 seconds and rejects non-numbers", () => {
    const timeoutOf = (timeout_ms: unknown) =>
      (validateDubBody({ text: "a", voice: "冰糖", timeout_ms }) as { timeoutMs: number })
        .timeoutMs;
    expect(timeoutOf(12_345)).toBe(12_345);
    expect(timeoutOf(5)).toBe(1_000);
    expect(timeoutOf(-1)).toBe(1_000);
    expect(timeoutOf(10 * 60_000)).toBe(30_000);
    for (const bad of ["5000", null, Number.NaN, Number.POSITIVE_INFINITY, {}]) {
      expect(typeof validateDubBody({ text: "a", voice: "冰糖", timeout_ms: bad })).toBe("string");
    }
  });

  it.each([
    ["not an object", "x"],
    ["empty text", { text: " ", voice: "冰糖" }],
    ["long text", { text: "字".repeat(801), voice: "冰糖" }],
    ["unknown voice", { text: "a", voice: "root" }],
    ["empty design", { text: "a", voice: { design: " " } }],
    ["long design", { text: "a", voice: { design: "x".repeat(201) } }],
    ["extra voice key", { text: "a", voice: { design: "x", url: "http://a" } }],
    ["extra body key", { text: "a", voice: "冰糖", url: "http://evil" }],
    ["no voice", { text: "a" }],
  ])("rejects %s", (_name, body) => {
    expect(typeof validateDubBody(body)).toBe("string");
  });
});

describe("synthesizeWithMimo", () => {
  const request = { text: "你好", voice: "冰糖", timeoutMs: 30_000 } as const;
  const hangUntilAborted: typeof fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
    });

  it("aborts the upstream fetch when the caller cancels", async () => {
    const cancel = new AbortController();
    const pending = synthesizeWithMimo(request, "k", hangUntilAborted, cancel.signal);
    cancel.abort();
    expect(await pending).toMatchObject({ ok: false, code: "dub_upstream_failed" });
  });

  it("gives the upstream fetch the clamped timeout", async () => {
    const outcome = await synthesizeWithMimo(
      { ...request, timeoutMs: 1_000 },
      "k",
      hangUntilAborted,
    );
    expect(outcome).toMatchObject({ ok: false, status: 504, code: "dub_upstream_timeout" });
  });
});

describe("buildMimoBody", () => {
  it("matches the KISS client request shape", () => {
    expect(buildMimoBody({ text: "甲", voice: "苏打" })).toEqual({
      model: "mimo-v2.5-tts",
      messages: [{ role: "assistant", content: "甲" }],
      audio: { format: "wav", voice: "苏打" },
    });
    expect(buildMimoBody({ text: "甲", voice: { design: "少女" } })).toEqual({
      model: "mimo-v2.5-tts-voicedesign",
      messages: [
        { role: "user", content: "少女" },
        { role: "assistant", content: "甲" },
      ],
      audio: { format: "wav" },
    });
  });
});

describe("makeDubLimiter", () => {
  it("caps concurrency and a minute window", () => {
    let now = 0;
    const limiter = makeDubLimiter(() => now);
    const first = limiter.acquire();
    const second = limiter.acquire();
    if (!("release" in first) || !("release" in second)) throw new Error("expected two slots");
    expect(limiter.acquire()).toEqual({ retryAfterSeconds: 1 });
    first.release();
    first.release();
    second.release();
    for (let i = 2; i < 60; i += 1) {
      const slot = limiter.acquire();
      if (!("release" in slot)) throw new Error("expected a slot");
      slot.release();
    }
    const blocked = limiter.acquire();
    if ("release" in blocked) throw new Error("expected the minute window to block");
    expect(blocked.retryAfterSeconds).toBe(60);
    now = 60_000;
    expect("release" in limiter.acquire()).toBe(true);
  });
});

describe("browser dub route", () => {
  it.live("synthesizes through the fixed upstream with the server-side key", () =>
    Effect.gen(function* () {
      const { call, upstream } = yield* serve({ env: keyed });
      const ok = yield* call({ text: "你好，世界", voice: "冰糖" });
      expect(ok.status).toBe(200);
      expect(JSON.parse(ok.text)).toEqual({ schema_version: 1, status: "ok", audio: WAV_BASE64 });
      expect(ok.text).not.toContain("test-key");
      expect(upstream.calls).toHaveLength(1);
      expect(upstream.calls[0]!.url).toBe(MIMO_ENDPOINT);
      expect(upstream.calls[0]!.headers.get("api-key")).toBe("test-key");
      expect(upstream.calls[0]!.body.model).toBe("mimo-v2.5-tts");
    }).pipe(Effect.scoped),
  );

  it.live("refuses without a configured key and never calls upstream", () =>
    Effect.gen(function* () {
      const { call, upstream } = yield* serve({ env: { [MIMO_API_KEY_ENV]: "  " } });
      const refused = yield* call({ text: "你好", voice: "冰糖" });
      expect(refused.status).toBe(503);
      expect(JSON.parse(refused.text).code).toBe("dub_not_configured");
      expect(upstream.calls).toHaveLength(0);
    }).pipe(Effect.scoped),
  );

  it.live("rejects unauthenticated requests, bad JSON, and invalid bodies", () =>
    Effect.gen(function* () {
      const { call, upstream } = yield* serve({ env: keyed });
      expect((yield* call({ text: "你好", voice: "冰糖" }, false)).status).toBe(401);
      expect((yield* call("{not json")).status).toBe(400);
      expect(
        (yield* call({ text: "你好", voice: "冰糖", url: "https://evil.example" })).status,
      ).toBe(400);
      expect((yield* call({ text: "字".repeat(801), voice: "冰糖" })).status).toBe(400);
      expect((yield* call({ text: "a".repeat(9_000), voice: "冰糖" })).status).toBe(400);
      expect(upstream.calls).toHaveLength(0);
    }).pipe(Effect.scoped),
  );

  it.live("maps upstream failures to safe codes without echoing upstream text", () =>
    Effect.gen(function* () {
      const secret = "upstream-secret-detail";
      const cases: ReadonlyArray<[() => Response, number, string]> = [
        [() => new Response(secret, { status: 401 }), 502, "dub_upstream_auth"],
        [() => new Response(secret, { status: 429 }), 429, "dub_upstream_rate_limited"],
        [() => new Response(secret, { status: 500 }), 502, "dub_upstream_failed"],
        [() => new Response(secret, { status: 200 }), 502, "dub_bad_output"],
        [
          () => Response.json({ choices: [{ message: { audio: { data: "not-wav" } } }] }),
          502,
          "dub_bad_output",
        ],
      ];
      for (const [reply, status, code] of cases) {
        const { call } = yield* serve({ env: keyed, reply });
        const result = yield* call({ text: "你好", voice: { design: "沉稳" } });
        expect(result.status).toBe(status);
        expect(JSON.parse(result.text).code).toBe(code);
        expect(result.text).not.toContain(secret);
      }
      const { call } = yield* serve({
        env: keyed,
        reply: () => Promise.reject(Object.assign(new Error("slow"), { name: "TimeoutError" })),
      });
      expect((yield* call({ text: "你好", voice: "冰糖" })).status).toBe(504);
      const network = yield* serve({
        env: keyed,
        reply: () => Promise.reject(new Error(secret)),
      });
      const down = yield* network.call({ text: "你好", voice: "冰糖" });
      expect(down.status).toBe(502);
      expect(down.text).not.toContain(secret);
    }).pipe(Effect.scoped),
  );

  it.live("rate limits after the per-minute budget", () =>
    Effect.gen(function* () {
      const { call, upstream } = yield* serve({ env: keyed, now: () => 1_000 });
      for (let i = 0; i < 60; i += 1) {
        expect((yield* call({ text: "你好", voice: "冰糖" })).status).toBe(200);
      }
      const limited = yield* call({ text: "你好", voice: "冰糖" });
      expect(limited.status).toBe(429);
      expect(limited.headers.get("retry-after")).toBe("60");
      expect(upstream.calls).toHaveLength(60);
    }).pipe(Effect.scoped),
  );
});
