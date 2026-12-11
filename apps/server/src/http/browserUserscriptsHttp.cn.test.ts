// @effect-diagnostics nodeBuiltinImport:off - Writes script fixtures and stub haken executables.
// @effect-diagnostics globalFetchInEffect:off - Calls the real HTTP routes.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { AuthAdministrativeClientScopes, AuthSessionId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServer } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { HAKEN_BIN_ENV } from "./browserStudyHttp.cn.ts";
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

const serve = (env: NodeJS.ProcessEnv) =>
  Effect.gen(function* () {
    const routeLayer = makeBrowserUserscriptsRouteLayer({
      stateDir: NodePath.join(root, "state"),
      env,
      loadRules: () => ({ version: 1, rules: [{ tag: "ETECH", titlePatterns: ["jira"] }] }),
    });
    const services = yield* Layer.build(
      HttpRouter.serve(routeLayer, { disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provide(
          Layer.mock(EnvironmentAuth.EnvironmentAuth, {
            authenticateWebSocketUpgrade: () =>
              Effect.succeed({
                sessionId: AuthSessionId.make("userscripts"),
                subject: "userscripts",
                method: "bearer-access-token" as const,
                scopes: AuthAdministrativeClientScopes,
              }),
          }),
        ),
        Layer.provideMerge(NodeServices.layer),
      ),
    );
    const origin = HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address);
    return (path: string, init?: RequestInit) =>
      Effect.promise(() =>
        fetch(`${origin}${path}`, init).then(async (response) => ({
          status: response.status,
          type: response.headers.get("content-type"),
          text: await response.text(),
        })),
      );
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
    }).pipe(Effect.scoped),
  );
});
