// oxlint-disable effecttsgo/global-fetch -- Exercises the real HTTP route with a stubbed local synthesis service.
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
  makeBrowserDubRouteLayer,
  validateDubBody,
} from "./browserDubHttp.cn.ts";

const WAV = Buffer.from(`RIFF\0\0\0\0WAVE${"\0".repeat(40)}`, "latin1");

const authLayer = EnvironmentAuth.layer.pipe(
  Layer.provideMerge(SessionStore.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "browser-dub-test-" })),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

type Reply = (init: RequestInit | undefined) => Response | Promise<Response>;

const serve = (reply: Reply = () => new Response(WAV)) =>
  Effect.gen(function* () {
    const upstream: Array<Record<string, unknown>> = [];
    const authServices = yield* Layer.build(authLayer);
    const auth = Context.get(authServices, EnvironmentAuth.EnvironmentAuth);
    const sessions = Context.get(authServices, SessionStore.SessionStore);
    const session = yield* sessions.issue({
      scopes: AuthAdministrativeClientScopes,
      method: "bearer-access-token",
    });
    const stubFetch: typeof fetch = async (_url, init) => {
      upstream.push(JSON.parse(String(init?.body)));
      return reply(init);
    };
    const services = yield* Layer.build(
      HttpRouter.serve(makeBrowserDubRouteLayer({ fetch: stubFetch }), {
        disableListenLog: true,
      }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provideMerge(Layer.succeed(EnvironmentAuth.EnvironmentAuth, auth)),
        Layer.provideMerge(NodeServices.layer),
      ),
    );
    const origin = HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address);
    const post = (body: unknown, authorized = true, signal?: AbortSignal) =>
      fetch(`${origin}${BROWSER_DUB_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(authorized ? { authorization: `Bearer ${session.token}` } : {}),
        },
        body: typeof body === "string" ? body : JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
    const call = (body: unknown, authorized = true) =>
      Effect.promise(() =>
        post(body, authorized).then(async (response) => ({
          status: response.status,
          text: await response.text(),
        })),
      );
    return { call, post, upstream };
  });

/** 假合成服务：旧句一直挂着直到被中止，当前句立即返回。 */
function stuckUpstream() {
  let reached = 0;
  let aborted = 0;
  const bothReached = Promise.withResolvers<void>();
  const bothAborted = Promise.withResolvers<void>();
  const reply: Reply = (init) => {
    if (String(init?.body).includes("当前句")) return new Response(WAV);
    if (++reached === 2) bothReached.resolve();
    return new Promise<Response>((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => {
        if (++aborted === 2) bothAborted.resolve();
        reject(init!.signal!.reason);
      });
    });
  };
  return { reply, bothReached: bothReached.promise, bothAborted: bothAborted.promise };
}

/** 手机发出两句旧请求，等它们到达合成服务后断开。 */
async function abandonBoth(
  post: (body: unknown, authorized: boolean, signal: AbortSignal) => Promise<Response>,
  upstream: ReturnType<typeof stuckUpstream>,
) {
  const phone = new AbortController();
  const stale = ["旧一", "旧二"].map((text) =>
    post({ text }, true, phone.signal).catch(() => undefined),
  );
  await upstream.bothReached;
  phone.abort();
  await upstream.bothAborted;
  await Promise.all(stale);
}

describe("validateDubBody", () => {
  it("accepts the voices older phones and scripts still send, and ignores them", () => {
    for (const voice of [undefined, "冰糖", "Uncle_Fu", { design: "沉稳男声" }]) {
      expect(validateDubBody({ text: "你好", voice })).toEqual({
        text: "你好",
        timeoutMs: 30_000,
      });
    }
  });

  it("clamps timeout_ms into 1..30 seconds and rejects non-numbers", () => {
    const timeoutOf = (timeout_ms: unknown) =>
      (validateDubBody({ text: "a", timeout_ms }) as { timeoutMs: number }).timeoutMs;
    expect(timeoutOf(12_345)).toBe(12_345);
    expect(timeoutOf(5)).toBe(1_000);
    expect(timeoutOf(10 * 60_000)).toBe(30_000);
    for (const bad of ["5000", null, Number.NaN, Number.POSITIVE_INFINITY, {}]) {
      expect(typeof validateDubBody({ text: "a", timeout_ms: bad })).toBe("string");
    }
  });

  it.each([
    ["not an object", "x"],
    ["empty text", { text: " " }],
    ["long text", { text: "字".repeat(801) }],
    ["extra body key", { text: "a", url: "http://evil" }],
  ])("rejects %s", (_name, body) => {
    expect(typeof validateDubBody(body)).toBe("string");
  });
});

describe("browser dub route", () => {
  it.live("synthesizes locally and returns the same shape as before", () =>
    Effect.gen(function* () {
      const { call, upstream } = yield* serve();
      const ok = yield* call({ text: "你好，世界", voice: "冰糖", timeout_ms: 20_000 });
      expect(ok.status).toBe(200);
      expect(JSON.parse(ok.text)).toEqual({
        schema_version: 1,
        status: "ok",
        audio: WAV.toString("base64"),
      });
      expect(upstream).toEqual([
        { input: "你好，世界", voice: "Uncle_Fu", response_format: "wav" },
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("never reaches the local service for unauthenticated or invalid requests", () =>
    Effect.gen(function* () {
      const { call, upstream } = yield* serve();
      expect((yield* call({ text: "你好" }, false)).status).toBe(401);
      expect((yield* call("{not json")).status).toBe(400);
      expect((yield* call({ text: "字".repeat(801) })).status).toBe(400);
      expect((yield* call({ text: "a".repeat(9_000) })).status).toBe(400);
      expect(upstream).toHaveLength(0);
    }).pipe(Effect.scoped),
  );

  it.live("aborts the local synthesis and frees the slot when the phone disconnects", () =>
    Effect.gen(function* () {
      const stuck = stuckUpstream();
      const { call, post } = yield* serve(stuck.reply);
      yield* Effect.promise(() => abandonBoth(post, stuck));
      expect((yield* call({ text: "当前句" })).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.live("passes local failures through as codes the phone script understands", () =>
    Effect.gen(function* () {
      const { call } = yield* serve(() => new Response("{}", { status: 429 }));
      const busy = yield* call({ text: "你好" });
      expect(busy.status).toBe(429);
      expect(JSON.parse(busy.text)).toMatchObject({ status: "error", code: "dub_rate_limited" });
    }).pipe(Effect.scoped),
  );
});
