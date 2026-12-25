// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect -- Writes script fixtures, stub haken executables, and exercises the real HTTP routes.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it, vi } from "@effect/vitest";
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
import { HAKEN_BIN_ENV } from "./browserStudyHttp.cn.ts";
import {
  OCR_BASE_URL_ENV,
  WarmProviderBalancer,
  fetchPublicImageAsDataUrl,
  isAllowedPublicImageUrl,
  splitOcrParagraphs,
} from "@t3tools/shared/browserTranslateSupport.cn";
import {
  BROWSER_SCRIPTS_DIR_ENV,
  BROWSER_TRANSLATE_PATH,
  BROWSER_USERSCRIPTS_PATH,
  makeBrowserUserscriptsRouteLayer,
  parseUserscriptHeader,
} from "./browserUserscriptsHttp.cn.ts";

const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-userscripts-"));
const customDir = NodePath.join(root, "custom");
const home = NodePath.join(root, "home");
const libraryDir = NodePath.join(home, ".local", "share", "t3code-cn", "browser-scripts");
NodeFS.mkdirSync(customDir, { recursive: true });
NodeFS.mkdirSync(libraryDir, { recursive: true });

const header = (name: string, extra = "") =>
  `// ==UserScript==\n// @name         ${name}\n// @version      1.0\n// @match        https://x.com/*\n${extra}// @grant        none\n// ==/UserScript==\nconsole.log(${JSON.stringify(name)});\n`;
NodeFS.writeFileSync(NodePath.join(customDir, "x-tool.user.js"), header("Custom X"));
NodeFS.writeFileSync(NodePath.join(libraryDir, "x-tool.user.js"), header("Library X"));
NodeFS.writeFileSync(
  NodePath.join(libraryDir, "kiss.user.js"),
  header("Kiss", "// @exclude      https://x.com/*\n// @grant        GM_xmlhttpRequest\n"),
);
NodeFS.writeFileSync(NodePath.join(libraryDir, "notes.txt"), "not a script");

const stub = (name: string, body: string) => {
  const file = NodePath.join(root, name);
  NodeFS.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
};
// Answers `browser config` with a config and `translate` with the provider name in each result.
const haken = stub(
  "haken",
  [
    `if [ "$1" = browser ]; then echo '{"schema_version":1,"enabled":true,"provider":"p1","fallback_provider":"p2","target_language":"zh-Hans"}'; exit 0; fi`,
    `input=$(cat)`,
    `case "$input" in *'"provider":"p1"'*) echo '{"schema_version":1,"results":[{"key":"a","status":"ok","translation":"甲"},{"key":"b","status":"failed","error":"boom"}]}' ;;`,
    `*) echo '{"schema_version":1,"results":[{"key":"b","status":"ok","translation":"乙"}]}' ;; esac`,
  ].join("\n"),
);

const authLayer = EnvironmentAuth.layer.pipe(
  Layer.provideMerge(SessionStore.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "browser-userscripts-test-" })),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const serve = (env: NodeJS.ProcessEnv) =>
  Effect.gen(function* () {
    const authServices = yield* Layer.build(authLayer);
    const auth = Context.get(authServices, EnvironmentAuth.EnvironmentAuth);
    const sessions = Context.get(authServices, SessionStore.SessionStore);
    const session = yield* sessions.issue({
      scopes: AuthAdministrativeClientScopes,
      method: "bearer-access-token",
    });
    const routeLayer = makeBrowserUserscriptsRouteLayer({
      stateDir: NodePath.join(root, "state"),
      env,
      loadRules: () => ({ version: 1, rules: [{ tag: "ETECH", titlePatterns: ["jira"] }] }),
    });
    const services = yield* Layer.build(
      HttpRouter.serve(routeLayer, { disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provideMerge(Layer.succeed(EnvironmentAuth.EnvironmentAuth, auth)),
        Layer.provideMerge(NodeServices.layer),
      ),
    );
    const origin = HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address);
    return (path: string, init?: RequestInit) =>
      Effect.promise(() => {
        const headers = new Headers(init?.headers);
        if (!headers.has("authorization")) {
          headers.set("authorization", `Bearer ${session.token}`);
        }
        return fetch(`${origin}${path}`, { ...init, headers }).then(async (response) => ({
          status: response.status,
          type: response.headers.get("content-type"),
          text: await response.text(),
        }));
      });
  });

const env = { HOME: home, [BROWSER_SCRIPTS_DIR_ENV]: customDir, [HAKEN_BIN_ENV]: haken };
const post = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

describe("parseUserscriptHeader", () => {
  it("reads repeated tags and drops grant none", () => {
    expect(
      parseUserscriptHeader(
        "// ==UserScript==\n// @name  A\n// @match https://a/*\n// @match https://b/*\n// @include http://c.com/*\n// @exclude https://a/x\n// @grant none\n// @run-at document-start\n// ==/UserScript==",
      ),
    ).toEqual({
      name: "A",
      version: null,
      description: null,
      matches: ["https://a/*", "https://b/*"],
      includes: ["http://c.com/*"],
      excludes: ["https://a/x"],
      grants: [],
      runAt: "document-start",
    });
  });
});

describe("browser userscripts routes", () => {
  it.live("lists scripts with the custom directory first and serves their source", () =>
    Effect.gen(function* () {
      const call = yield* serve(env);
      const listed = yield* call(BROWSER_USERSCRIPTS_PATH);
      const body = JSON.parse(listed.text);
      expect(body.scripts.map((script: { id: string; name: string }) => script.name)).toEqual([
        "Kiss",
        "Custom X",
      ]);
      expect(body.scripts[0]).toMatchObject({
        excludes: ["https://x.com/*"],
        grants: ["GM_xmlhttpRequest"],
      });
      expect(body.scripts[1].sha256).toMatch(/^[0-9a-f]{64}$/);

      const file = yield* call(`${BROWSER_USERSCRIPTS_PATH}/x-tool.user.js`);
      expect(file.type).toContain("text/javascript");
      expect(file.text).toContain('console.log("Custom X")');
      expect((yield* call(`${BROWSER_USERSCRIPTS_PATH}/notes.txt`)).status).toBe(400);
      expect((yield* call(`${BROWSER_USERSCRIPTS_PATH}/..%2Fx.user.js`)).status).toBe(400);
      expect((yield* call(`${BROWSER_USERSCRIPTS_PATH}/gone.user.js`)).status).toBe(404);
    }).pipe(Effect.scoped),
  );

  it.live("answers an empty list when no directory exists", () =>
    Effect.gen(function* () {
      const call = yield* serve({ HOME: NodePath.join(root, "nobody") });
      expect(JSON.parse((yield* call(BROWSER_USERSCRIPTS_PATH)).text)).toEqual({
        schema_version: 1,
        status: "ok",
        scripts: [],
      });
    }).pipe(Effect.scoped),
  );

  it.live("translates with the fallback provider filling failed segments", () =>
    Effect.gen(function* () {
      const call = yield* serve(env);
      const segments = [
        { key: "a", text: "one" },
        { key: "b", text: "two" },
      ];
      const ok = yield* call(
        BROWSER_TRANSLATE_PATH,
        post({ pageUrl: "https://x.com/home", segments }),
      );
      expect(JSON.parse(ok.text)).toEqual({
        schema_version: 1,
        status: "ok",
        provider: "p1",
        results: [
          { key: "a", text: "甲" },
          { key: "b", text: "乙" },
        ],
      });
      const intranet = yield* call(
        BROWSER_TRANSLATE_PATH,
        post({ pageUrl: "http://192.168.1.2/", segments }),
      );
      expect(JSON.parse(intranet.text)).toEqual({
        schema_version: 1,
        status: "skipped",
        reason: "intranet",
      });
      const company = yield* call(
        BROWSER_TRANSLATE_PATH,
        post({ pageUrl: "https://example.com/", pageTitle: "JIRA board", segments }),
      );
      expect(JSON.parse(company.text)).toMatchObject({ status: "skipped", reason: "company" });
      const invalid = yield* call(
        BROWSER_TRANSLATE_PATH,
        post({ pageUrl: "https://x.com/", segments: [] }),
      );
      expect(invalid.status).toBe(400);
      expect(JSON.parse(invalid.text)).toMatchObject({ code: "translate_invalid_input" });

      // Second request with identical text hits persistent/in-memory cache without re-invoking haken
      const cached = yield* call(
        BROWSER_TRANSLATE_PATH,
        post({ pageUrl: "https://x.com/home", segments }),
      );
      expect(JSON.parse(cached.text)).toEqual({
        schema_version: 1,
        status: "ok",
        provider: "cache",
        cached: true,
        results: [
          { key: "a", text: "甲" },
          { key: "b", text: "乙" },
        ],
      });
    }).pipe(Effect.scoped),
  );

  it.live("runs OCR + translation + cache for mode=image and blocks private SSRF image URLs", () =>
    Effect.gen(function* () {
      const nodeHttp = yield* Effect.promise(() => import("node:http"));
      let ocrHits = 0;
      const ocrServer = nodeHttp.createServer((_req, res) => {
        ocrHits += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "12:24\n\nFirst paragraph from image.\n\nSecond paragraph from image.",
                },
              },
            ],
          }),
        );
      });
      yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              ocrServer.listen(0, "127.0.0.1", () => resolve());
            }),
        ),
        () => Effect.sync(() => ocrServer.close()),
      );
      const addr = ocrServer.address();
      const ocrPort = typeof addr === "object" && addr ? addr.port : 0;

      const imgHaken = stub(
        "haken-img",
        [
          `if [ "$1" = browser ]; then echo '{"schema_version":1,"enabled":true,"provider":"p1","fallback_provider":"off","target_language":"zh-Hans"}'; exit 0; fi`,
          `echo '{"schema_version":1,"results":[{"key":"0","status":"ok","translation":"图片第一段"},{"key":"1","status":"ok","translation":"图片第二段"}]}'`,
        ].join("\n"),
      );
      const call = yield* serve({
        HOME: home,
        [BROWSER_SCRIPTS_DIR_ENV]: customDir,
        [HAKEN_BIN_ENV]: imgHaken,
        [OCR_BASE_URL_ENV]: `http://127.0.0.1:${ocrPort}/v1`,
      });

      // Rejects private/intranet SSRF imageUrl
      const ssrf = yield* call(
        BROWSER_TRANSLATE_PATH,
        post({
          mode: "image",
          pageUrl: "https://x.com/u/status/1/photo/1",
          imageUrl: "https://127.0.0.1/secret.png",
        }),
      );
      expect(ssrf.status).toBe(400);

      // Valid data URL runs OCR + translates + caches
      const payload = {
        mode: "image",
        pageUrl: "https://x.com/u/status/1/photo/1",
        imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
      };
      const first = yield* call(BROWSER_TRANSLATE_PATH, post(payload));
      expect(JSON.parse(first.text)).toEqual({
        schema_version: 1,
        status: "ok",
        cached: false,
        ocrModel: "glm-ocr",
        provider: "p1",
        paragraphs: [
          { original: "First paragraph from image.", translation: "图片第一段" },
          { original: "Second paragraph from image.", translation: "图片第二段" },
        ],
      });
      expect(ocrHits).toBe(1);

      const second = yield* call(BROWSER_TRANSLATE_PATH, post(payload));
      expect(JSON.parse(second.text)).toMatchObject({
        status: "ok",
        cached: true,
        paragraphs: [
          { original: "First paragraph from image.", translation: "图片第一段" },
          { original: "Second paragraph from image.", translation: "图片第二段" },
        ],
      });
      expect(ocrHits).toBe(1);

      // A failed paragraph returns an error and is not cached for later requests
      const partialHaken = stub(
        "haken-img-partial",
        [
          `if [ "$1" = browser ]; then echo '{"schema_version":1,"enabled":true,"provider":"p1","fallback_provider":"off","target_language":"zh-Hans"}'; exit 0; fi`,
          `echo '{"schema_version":1,"results":[{"key":"0","status":"ok","translation":"部分第一段"},{"key":"1","status":"error","error":"boom"}]}'`,
        ].join("\n"),
      );
      const partialCall = yield* serve({
        HOME: home,
        [BROWSER_SCRIPTS_DIR_ENV]: customDir,
        [HAKEN_BIN_ENV]: partialHaken,
        [OCR_BASE_URL_ENV]: `http://127.0.0.1:${ocrPort}/v1`,
      });
      const partialPayload = {
        mode: "image",
        pageUrl: "https://x.com/u/status/2/photo/1",
        imageDataUrl: "data:image/png;base64,iVBORw0KGgoAAAA=",
      };
      for (const expectedHits of [2, 3]) {
        const partial = yield* partialCall(BROWSER_TRANSLATE_PATH, post(partialPayload));
        expect(JSON.parse(partial.text)).toMatchObject({
          status: "error",
          code: "translate_failed",
        });
        expect(ocrHits).toBe(expectedHits);
      }
    }).pipe(Effect.scoped),
  );
});

describe("browserTranslateSupport helpers", () => {
  it("validates public HTTPS image URLs and filters OCR status bar noise", () => {
    expect(isAllowedPublicImageUrl("https://pbs.twimg.com/media/abc.jpg?name=large")).toBe(true);
    expect(isAllowedPublicImageUrl("http://pbs.twimg.com/media/abc.jpg")).toBe(false);
    expect(isAllowedPublicImageUrl("https://192.168.31.1/a.png")).toBe(false);
    expect(isAllowedPublicImageUrl("https://desktop2037.taile43431.ts.net:8800/a.png")).toBe(false);
    expect(isAllowedPublicImageUrl("https://0.0.0.0/a.png")).toBe(false);
    expect(isAllowedPublicImageUrl("https://[::ffff:7f00:1]/a")).toBe(false);
    expect(isAllowedPublicImageUrl("https://[::1]/a")).toBe(false);
    expect(isAllowedPublicImageUrl("https://[fd12:3456::1]/a")).toBe(false);
    expect(isAllowedPublicImageUrl("https://[fe80::1]/a")).toBe(false);
    expect(isAllowedPublicImageUrl("https://localhost./x")).toBe(false);
    expect(isAllowedPublicImageUrl("https://fdic.gov/x")).toBe(true);
    expect(isAllowedPublicImageUrl("https://fcbank.com/x")).toBe(true);

    expect(
      splitOcrParagraphs("12:24\n\n4G 45\n\nHow to Use\nSystems Thinking\n\nMost problems repeat."),
    ).toEqual(["How to Use Systems Thinking", "Most problems repeat."]);
  });

  it("does not request redirect targets that fail the public URL check", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(null, { status: 302, headers: { location: "https://127.0.0.1:9/hit" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const result = await fetchPublicImageAsDataUrl("https://img.example.com/a.png");
      expect(result.ok).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("follows public redirects and stops reading oversized image bodies", async () => {
    let pulled = 0;
    const big = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 301, headers: { location: "/b.png" } }))
      .mockResolvedValueOnce(
        new Response(big, { status: 200, headers: { "content-type": "image/png" } }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const oversized = await fetchPublicImageAsDataUrl("https://img.example.com/a.png");
      expect(oversized.ok).toBe(false);
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        "https://img.example.com/b.png",
        expect.objectContaining({ redirect: "manual" }),
      );
      expect(pulled).toBeLessThan(10);
      const small = await fetchPublicImageAsDataUrl("https://img.example.com/c.png");
      expect(small).toEqual({ ok: true, dataUrl: "data:image/png;base64,AQID" });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("WarmProviderBalancer subtitle routing", () => {
  const LMS_URL = "http://127.0.0.1:1234/v1/models";
  const DESKTOP_URL = "https://desktop2037.taile43431.ts.net:8800/api/translate/models/health";

  function stubProbes(options: {
    readonly lmsOk: boolean;
    readonly desktopOk: boolean;
    readonly lmsHang?: boolean;
    readonly desktopHang?: boolean;
  }) {
    const calledUrls: Array<string> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calledUrls.push(url);
      const waitAbort = () =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        });
      if (url === LMS_URL) {
        if (options.lmsHang) return waitAbort();
        return new Response(JSON.stringify({ data: [] }), { status: options.lmsOk ? 200 : 503 });
      }
      if (url === DESKTOP_URL) {
        if (options.desktopHang) return waitAbort();
        return new Response(JSON.stringify({ results: [{ available: options.desktopOk }] }), {
          status: options.desktopOk ? 200 : 503,
        });
      }
      throw new Error(`unexpected probe url: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    return { fetchMock, calledUrls };
  }

  it("applies all five subtitle routing rules and ignores poisoned warmHints", async () => {
    try {
      // 1. 插电且 M3 在跑 -> lms_gemma -> desktop_translate
      stubProbes({ lmsOk: true, desktopOk: true });
      const b1 = new WarmProviderBalancer();
      expect(await b1.chooseSubtitleOrder("desktop_translate", "lms_gemma", false)).toEqual([
        "lms_gemma",
        "desktop_translate",
      ]);

      // 2. 插电且 M3 没跑（即使 warmHints 误记 M3 为热态）-> desktop_translate -> lms_gemma
      stubProbes({ lmsOk: false, desktopOk: true });
      const b2 = new WarmProviderBalancer();
      b2.noteSuccess("lms_gemma");
      expect(await b2.chooseSubtitleOrder("lms_gemma", "desktop_translate", false)).toEqual([
        "desktop_translate",
        "lms_gemma",
      ]);

      // 3. 电池且台式机可达 -> desktop_translate -> lms_gemma
      stubProbes({ lmsOk: true, desktopOk: true });
      const b3 = new WarmProviderBalancer();
      b3.noteSuccess("lms_gemma");
      expect(await b3.chooseSubtitleOrder("lms_gemma", "desktop_translate", true)).toEqual([
        "desktop_translate",
        "lms_gemma",
      ]);

      // 4. 电池、台式机不可达且 M3 在跑 -> lms_gemma -> desktop_translate
      stubProbes({ lmsOk: true, desktopOk: false });
      const b4 = new WarmProviderBalancer();
      b4.noteSuccess("desktop_translate");
      expect(await b4.chooseSubtitleOrder("desktop_translate", "lms_gemma", true)).toEqual([
        "lms_gemma",
        "desktop_translate",
      ]);

      // 5. 两边都不可达 -> 照配置顺序（AC 与电池、两种配置顺序均核对）
      stubProbes({ lmsOk: false, desktopOk: false });
      const b5 = new WarmProviderBalancer();
      expect(await b5.chooseSubtitleOrder("desktop_translate", "lms_gemma", false)).toEqual([
        "desktop_translate",
        "lms_gemma",
      ]);
      expect(await b5.chooseSubtitleOrder("lms_gemma", "desktop_translate", false)).toEqual([
        "lms_gemma",
        "desktop_translate",
      ]);
      expect(await b5.chooseSubtitleOrder("lms_gemma", "desktop_translate", true)).toEqual([
        "lms_gemma",
        "desktop_translate",
      ]);
      expect(await b5.chooseSubtitleOrder("desktop_translate", "lms_gemma", true)).toEqual([
        "desktop_translate",
        "lms_gemma",
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps configured order without probing for non-local-pair providers", async () => {
    const { fetchMock } = stubProbes({ lmsOk: true, desktopOk: true });
    try {
      const balancer = new WarmProviderBalancer();
      expect(await balancer.chooseSubtitleOrder("volcengine", "tencent", false)).toEqual([
        "volcengine",
        "tencent",
      ]);
      expect(await balancer.chooseSubtitleOrder("desktop_translate", "tencent", true)).toEqual([
        "desktop_translate",
        "tencent",
      ]);
      expect(await balancer.chooseSubtitleOrder("desktop_translate", null, false)).toEqual([
        "desktop_translate",
      ]);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("treats hung probes as unreachable on timeout and caches probe results for TTL", async () => {
    try {
      // 超时按不可达处理：电池且台式机挂起、M3 在跑 -> 回退到 M3
      stubProbes({ lmsOk: true, desktopOk: true, desktopHang: true });
      const bTimeout = new WarmProviderBalancer();
      expect(await bTimeout.chooseSubtitleOrder("desktop_translate", "lms_gemma", true)).toEqual([
        "lms_gemma",
        "desktop_translate",
      ]);

      // 8s 内复用探测缓存，超时后重新探测
      let clockMs = 10_000;
      const firstProbe = stubProbes({ lmsOk: true, desktopOk: true });
      const bCache = new WarmProviderBalancer({ now: () => clockMs });
      expect(await bCache.chooseSubtitleOrder("desktop_translate", "lms_gemma", false)).toEqual([
        "lms_gemma",
        "desktop_translate",
      ]);
      expect(firstProbe.calledUrls).toEqual([LMS_URL]);

      clockMs += 5_000;
      const secondProbe = stubProbes({ lmsOk: false, desktopOk: true });
      expect(await bCache.chooseSubtitleOrder("desktop_translate", "lms_gemma", false)).toEqual([
        "lms_gemma",
        "desktop_translate",
      ]);
      expect(secondProbe.calledUrls).toEqual([]);

      clockMs += 4_000;
      expect(await bCache.chooseSubtitleOrder("desktop_translate", "lms_gemma", false)).toEqual([
        "desktop_translate",
        "lms_gemma",
      ]);
      expect(secondProbe.calledUrls).toEqual([LMS_URL, DESKTOP_URL]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps existing web chooseOrder warm-hint behavior unchanged", async () => {
    const { fetchMock } = stubProbes({ lmsOk: false, desktopOk: false });
    try {
      const balancer = new WarmProviderBalancer();
      balancer.noteSuccess("lms_gemma");
      balancer.noteFailure("desktop_translate");
      expect(await balancer.chooseOrder("desktop_translate", "lms_gemma")).toEqual([
        "lms_gemma",
        "desktop_translate",
      ]);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
