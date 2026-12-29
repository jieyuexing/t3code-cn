// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- Tests the loopback HTTP bridge directly via Node fs temp dirs and fetch.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { setLocale } from "gt-i18n";
import { afterEach, vi } from "vite-plus/test";

import "../../i18n/messages.ts";

import {
  BRIDGE_TOKEN_HEADER,
  BRIDGE_URL_PLACEHOLDER,
  KISS_SCRIPT_PATH_ENV,
  KISS_SCRIPT_ROUTE,
  SCRIPTS_LIST_ROUTE,
  X_TRANSLATOR_SCRIPT_PATH_ENV,
  X_TRANSLATOR_SCRIPT_ROUTE,
  normalizeTranslateLanguageTag,
  startBrowserTranslateBridge,
  studySiteBlock,
  type BrowserTranslateBridgeHandle,
  type HakenCommandRunner,
} from "./BrowserTranslateBridge.cn.ts";

const activeHandles: Array<BrowserTranslateBridgeHandle> = [];
const tempDirs: Array<string> = [];

function makeTempDir(): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-bridge-test-"));
  tempDirs.push(dir);
  return dir;
}

function isolatedEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { HOME: makeTempDir(), PATH: "", ...extra };
}

async function assertRejects(promise: Promise<unknown>): Promise<void> {
  assert.isTrue(
    await promise.then(
      () => false,
      () => true,
    ),
  );
}

function makeExecutable(filePath: string): string {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, "#!/bin/sh\n", { mode: 0o755 });
  return filePath;
}

const FAKE_WAV = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.alloc(4),
  Buffer.from("WAVEfmt "),
  Buffer.alloc(32),
]);

async function startTrackedBridge(
  options: Parameters<typeof startBrowserTranslateBridge>[0],
): Promise<BrowserTranslateBridgeHandle> {
  const handle = await startBrowserTranslateBridge(options);
  activeHandles.push(handle);
  return handle;
}

afterEach(async () => {
  while (activeHandles.length > 0) {
    await activeHandles.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("BrowserTranslateBridge", () => {
  it("normalizes KISS language codes into haken BCP-47 tags", () => {
    assert.strictEqual(normalizeTranslateLanguageTag("zh-CN", "zh-Hans"), "zh-Hans");
    assert.strictEqual(normalizeTranslateLanguageTag("zh", "zh-Hans"), "zh-Hans");
    assert.strictEqual(normalizeTranslateLanguageTag("zh-TW", "zh-Hans"), "zh-Hant");
    assert.strictEqual(normalizeTranslateLanguageTag("zh-HK", "zh-Hans"), "zh-Hant");
    assert.strictEqual(normalizeTranslateLanguageTag("en", "zh-Hans"), "en");
    assert.strictEqual(normalizeTranslateLanguageTag("ja", "zh-Hans"), "ja");
    assert.strictEqual(normalizeTranslateLanguageTag("auto", "auto"), "auto");
    assert.strictEqual(normalizeTranslateLanguageTag(undefined, "zh-Hans"), "zh-Hans");
    assert.strictEqual(normalizeTranslateLanguageTag("  ", "zh-Hans"), "zh-Hans");
  });

  it("blocks intranet, unsupported schemes, and ETECH company sites", () => {
    const companyPatterns = [/acme-corp/iu, /内部工单/iu];

    assert.strictEqual(
      studySiteBlock("http://127.0.0.1:8080/a", undefined, companyPatterns),
      "intranet",
    );
    assert.strictEqual(
      studySiteBlock("http://localhost:3000/", undefined, companyPatterns),
      "intranet",
    );
    assert.strictEqual(
      studySiteBlock("http://10.2.3.4/app", undefined, companyPatterns),
      "intranet",
    );
    assert.strictEqual(
      studySiteBlock("http://192.168.1.5/", undefined, companyPatterns),
      "intranet",
    );
    assert.strictEqual(
      studySiteBlock("http://100.64.0.1/", undefined, companyPatterns),
      "intranet",
    );
    assert.strictEqual(studySiteBlock("http://dev.local/", undefined, companyPatterns), "intranet");
    assert.strictEqual(
      studySiteBlock("http://[::1]:5173/", undefined, companyPatterns),
      "intranet",
    );
    assert.strictEqual(
      studySiteBlock("file:///etc/passwd", undefined, companyPatterns),
      "unsupported",
    );
    assert.strictEqual(
      studySiteBlock("https://portal.acme-corp.com/home", "Home", companyPatterns),
      "company",
    );
    assert.strictEqual(
      studySiteBlock("https://example.com/issue", "内部工单 #42", companyPatterns),
      "company",
    );
    assert.isNull(studySiteBlock("https://example.com/article", "Public Article", companyPatterns));
  });

  it("rejects missing or wrong bridge tokens with 403 forbidden", async () => {
    const runner = vi.fn<HakenCommandRunner>();
    const bridge = await startTrackedBridge({
      stateDir: makeTempDir(),
      runHaken: runner,
    });

    // Known bad sample 1: no token header.
    const noTokenRes = await fetch(`${bridge.baseUrl}/v1/health`);
    assert.strictEqual(noTokenRes.status, 403);
    assert.strictEqual(noTokenRes.headers.get("cache-control"), "no-store");
    assert.deepStrictEqual(await noTokenRes.json(), {
      schema_version: 1,
      status: "error",
      code: "forbidden",
      message: "Only the built-in Violentmonkey extension can make this request",
    });

    // Known bad sample 2: wrong token header on /v1/translate and /v1/vocab.
    const wrongTranslate = await fetch(`${bridge.baseUrl}/v1/translate`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [BRIDGE_TOKEN_HEADER]: "0".repeat(64),
      },
      body: JSON.stringify({
        pageUrl: "https://example.com",
        segments: [{ key: "0", text: "Hello" }],
      }),
    });
    assert.strictEqual(wrongTranslate.status, 403);

    const wrongVocab = await fetch(`${bridge.baseUrl}/v1/vocab`, {
      headers: { [BRIDGE_TOKEN_HEADER]: "invalid" },
    });
    assert.strictEqual(wrongVocab.status, 403);
    assert.strictEqual(runner.mock.calls.length, 0);
  });

  it("serves /v1/health with 15s config cache and distinguishes missing/outdated haken", async () => {
    let clockMs = 1_000;
    const runner = vi.fn<HakenCommandRunner>(async () => ({
      timedOut: false,
      code: 0,
      stdout: JSON.stringify({
        schema_version: 1,
        enabled: true,
        provider: "volcengine",
        fallback_provider: "tencent",
        target_language: "zh-Hans",
        display: "bilingual",
      }),
      stderr: "",
    }));
    const bridge = await startTrackedBridge({
      env: isolatedEnv(),
      stateDir: makeTempDir(),
      runHaken: runner,
      now: () => clockMs,
    });

    const first = await fetch(`${bridge.baseUrl}/v1/health`, {
      headers: { [BRIDGE_TOKEN_HEADER]: bridge.token },
    });
    assert.strictEqual(first.status, 200);
    assert.deepStrictEqual(await first.json(), {
      schema_version: 1,
      status: "ok",
      haken: "ok",
      config: {
        enabled: true,
        provider: "volcengine",
        fallback_provider: "tencent",
        target_language: "zh-Hans",
        display: "bilingual",
      },
      capabilities: { transcribe: false },
    });
    assert.strictEqual(runner.mock.calls.length, 1);

    // Within 15s cache window -> no second subprocess call.
    clockMs += 10_000;
    await fetch(`${bridge.baseUrl}/v1/health`, {
      headers: { [BRIDGE_TOKEN_HEADER]: bridge.token },
    });
    assert.strictEqual(runner.mock.calls.length, 1);

    // Past 15s TTL -> refreshes.
    clockMs += 6_000;
    await fetch(`${bridge.baseUrl}/v1/health`, {
      headers: { [BRIDGE_TOKEN_HEADER]: bridge.token },
    });
    assert.strictEqual(runner.mock.calls.length, 2);

    const missingBridge = await startTrackedBridge({
      env: isolatedEnv(),
      stateDir: makeTempDir(),
      runHaken: async () => ({
        spawnError: true,
        timedOut: false,
        code: null,
        stdout: "",
        stderr: "",
      }),
    });
    const missingBody = await (
      await fetch(`${missingBridge.baseUrl}/v1/health`, {
        headers: { [BRIDGE_TOKEN_HEADER]: missingBridge.token },
      })
    ).json();
    assert.deepStrictEqual(missingBody, {
      schema_version: 1,
      status: "ok",
      haken: "haken_missing",
      config: null,
      capabilities: { transcribe: false },
    });

    const outdatedBridge = await startTrackedBridge({
      env: isolatedEnv(),
      stateDir: makeTempDir(),
      runHaken: async () => ({
        timedOut: false,
        code: 2,
        stdout: "",
        stderr: "error: unrecognized subcommand 'browser'",
      }),
    });
    const outdatedBody = await (
      await fetch(`${outdatedBridge.baseUrl}/v1/health`, {
        headers: { [BRIDGE_TOKEN_HEADER]: outdatedBridge.token },
      })
    ).json();
    assert.deepStrictEqual(outdatedBody, {
      schema_version: 1,
      status: "ok",
      haken: "haken_outdated",
      config: null,
      capabilities: { transcribe: false },
    });
  });

  it("skips intranet and ETECH company pages on /v1/translate and /v1/vocab without calling haken", async () => {
    const stateDir = makeTempDir();
    NodeFS.writeFileSync(
      NodePath.join(stateDir, "cn-auto-tags.json"),
      JSON.stringify({
        version: 1,
        rules: [{ tag: "ETECH", titlePatterns: ["etech-internal", "机密工单"] }],
      }),
      "utf8",
    );
    const runner = vi.fn<HakenCommandRunner>();
    const bridge = await startTrackedBridge({ stateDir, runHaken: runner });

    const intranetRes = await fetch(`${bridge.baseUrl}/v1/translate`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [BRIDGE_TOKEN_HEADER]: bridge.token,
      },
      body: JSON.stringify({
        pageUrl: "http://192.168.1.20/admin",
        segments: [{ key: "0", text: "Secret" }],
      }),
    });
    assert.deepStrictEqual(await intranetRes.json(), {
      schema_version: 1,
      status: "skipped",
      reason: "intranet",
    });

    const companyRes = await fetch(`${bridge.baseUrl}/v1/translate`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [BRIDGE_TOKEN_HEADER]: bridge.token,
      },
      body: JSON.stringify({
        pageUrl: "https://portal.example.com/item",
        pageTitle: "机密工单 #9",
        segments: [{ key: "0", text: "Confidential" }],
      }),
    });
    assert.deepStrictEqual(await companyRes.json(), {
      schema_version: 1,
      status: "skipped",
      reason: "company",
    });

    const companyVocabRes = await fetch(
      `${bridge.baseUrl}/v1/vocab?pageUrl=${encodeURIComponent("https://etech-internal.example.com/")}`,
      { headers: { [BRIDGE_TOKEN_HEADER]: bridge.token } },
    );
    assert.deepStrictEqual(await companyVocabRes.json(), {
      schema_version: 1,
      status: "skipped",
      reason: "company",
    });
    assert.strictEqual(runner.mock.calls.length, 0);
  });

  it("translates with language normalization and falls back for failed segments and overall errors", async () => {
    const calls: Array<{
      args: ReadonlyArray<string>;
      stdin?: string | undefined;
      timeoutMs: number;
    }> = [];
    const runner: HakenCommandRunner = async (input) => {
      calls.push({ args: input.args, stdin: input.stdin, timeoutMs: input.timeoutMs });
      if (input.args[0] === "browser") {
        return {
          timedOut: false,
          code: 0,
          stdout: JSON.stringify({
            schema_version: 1,
            enabled: true,
            provider: "volcengine",
            fallback_provider: "tencent",
            target_language: "zh-Hans",
            display: "bilingual",
          }),
          stderr: "",
        };
      }
      const req = JSON.parse(input.stdin ?? "{}") as {
        provider: string;
        from: string;
        to: string;
        segments: Array<{ key: string; text: string }>;
      };
      if (req.provider === "volcengine") {
        return {
          timedOut: false,
          code: 0,
          stdout: JSON.stringify({
            schema_version: 1,
            results: [
              { key: "0", status: "ok", translation: "你好世界", error: null },
              { key: "1", status: "quota", translation: null, error: "quota exceeded" },
            ],
          }),
          stderr: "",
        };
      }
      return {
        timedOut: false,
        code: 0,
        stdout: JSON.stringify({
          schema_version: 1,
          results: req.segments.map((seg) => ({
            key: seg.key,
            status: "ok",
            translation: `兜底:${seg.text}`,
            error: null,
          })),
        }),
        stderr: "",
      };
    };

    const bridge = await startTrackedBridge({ stateDir: makeTempDir(), runHaken: runner });
    const res = await fetch(`${bridge.baseUrl}/v1/translate`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [BRIDGE_TOKEN_HEADER]: bridge.token,
      },
      body: JSON.stringify({
        from: "zh-TW",
        to: "zh-CN",
        pageUrl: "https://example.com/post/1",
        pageTitle: "Post",
        segments: [
          { key: "0", text: "Hello world" },
          { key: "1", text: "Second paragraph" },
        ],
      }),
    });

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(await res.json(), {
      schema_version: 1,
      status: "ok",
      provider: "volcengine",
      results: [
        { key: "0", text: "你好世界" },
        { key: "1", text: "兜底:Second paragraph" },
      ],
    });

    const primaryCall = calls.find((c) => c.args[0] === "translate");
    assert.isDefined(primaryCall);
    assert.strictEqual(primaryCall.timeoutMs, 25_000);
    assert.deepStrictEqual(JSON.parse(primaryCall.stdin ?? "{}"), {
      from: "zh-Hant",
      to: "zh-Hans",
      provider: "volcengine",
      segments: [
        { key: "0", text: "Hello world" },
        { key: "1", text: "Second paragraph" },
      ],
    });

    const fallbackCall = calls.filter((c) => c.args[0] === "translate")[1];
    assert.isDefined(fallbackCall);
    assert.strictEqual(fallbackCall.timeoutMs, 15_000);
    assert.deepStrictEqual(JSON.parse(fallbackCall.stdin ?? "{}"), {
      from: "zh-Hant",
      to: "zh-Hans",
      provider: "tencent",
      segments: [{ key: "1", text: "Second paragraph" }],
    });

    // Overall primary timeout falls back to fallback_provider for all segments.
    const timeoutRunner: HakenCommandRunner = async (input) => {
      if (input.args[0] === "browser") {
        return {
          timedOut: false,
          code: 0,
          stdout: JSON.stringify({
            schema_version: 1,
            enabled: true,
            provider: "volcengine",
            fallback_provider: "tencent",
            target_language: "zh-Hans",
            display: "bilingual",
          }),
          stderr: "",
        };
      }
      const req = JSON.parse(input.stdin ?? "{}") as { provider: string };
      if (req.provider === "volcengine") {
        return { timedOut: true, code: null, stdout: "", stderr: "" };
      }
      return {
        timedOut: false,
        code: 0,
        stdout: JSON.stringify({
          schema_version: 1,
          results: [{ key: "0", status: "ok", translation: "超时兜底", error: null }],
        }),
        stderr: "",
      };
    };
    const timeoutBridge = await startTrackedBridge({
      stateDir: makeTempDir(),
      runHaken: timeoutRunner,
    });
    const fallbackRes = await fetch(`${timeoutBridge.baseUrl}/v1/translate`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [BRIDGE_TOKEN_HEADER]: timeoutBridge.token,
      },
      body: JSON.stringify({
        pageUrl: "https://example.com/a",
        segments: [{ key: "0", text: "Hi" }],
      }),
    });
    assert.deepStrictEqual(await fallbackRes.json(), {
      schema_version: 1,
      status: "ok",
      provider: "tencent",
      results: [{ key: "0", text: "超时兜底" }],
    });
  });

  it("preserves action-specific guidance and error codes for browser translation and saved words", async () => {
    const cases = [
      {
        route: "translate",
        command: "browser",
        exit: 4,
        code: "store_migration_required",
        message: "Stored data must be migrated before it can be used",
      },
      {
        route: "translate",
        command: "browser",
        exit: 3,
        code: "config_requires_newer_haken",
        message: "The local components need an update to read these settings or data",
      },
      {
        route: "translate",
        command: "translate",
        exit: 3,
        code: "store_requires_newer_haken",
        message: "The local components need an update to read these settings or data",
      },
      {
        route: "vocab",
        command: "vocab",
        exit: 9,
        code: "read_denied",
        message: "Reading saved words requires global sharing and sharing for lookups",
      },
    ];
    for (const testCase of cases) {
      const bridge = await startTrackedBridge({
        stateDir: makeTempDir(),
        runHaken: async ({ args }) => ({
          timedOut: false,
          code: args[0] === testCase.command ? testCase.exit : 0,
          stdout: JSON.stringify({
            schema_version: 1,
            ...(args[0] === testCase.command
              ? { error_code: testCase.code, error: "Private CLI detail: /example/internal" }
              : { enabled: true, provider: "volcengine", target_language: "zh-Hans" }),
          }),
          stderr: "",
        }),
      });
      const headers = {
        "content-type": "application/json",
        [BRIDGE_TOKEN_HEADER]: bridge.token,
      };
      const response = await fetch(
        `${bridge.baseUrl}/v1/${testCase.route}`,
        testCase.route === "vocab"
          ? { headers }
          : {
              method: "POST",
              headers,
              body: JSON.stringify({
                from: "en",
                to: "zh-Hans",
                pageUrl: "https://example.invalid/story",
                segments: [{ key: "0", text: "Sample" }],
              }),
            },
      );
      assert.deepStrictEqual(await response.json(), {
        schema_version: 1,
        status: "error",
        code: testCase.code,
        message: testCase.message,
      });
    }
  });

  it("keeps recoverable segment errors usable by the userscript and hides raw failures", async () => {
    const recoverable = [
      "model response is not a JSON array of translations",
      "model returned empty content",
      "model output truncated",
      "model response missed this segment",
      "model output too long",
    ];
    const cases = [
      ...recoverable.map((error) => ({ status: "failed", error, visible: error })),
      {
        status: "failed",
        error: "Private CLI detail: /example/internal/translate",
        visible: "Could not translate this segment",
      },
      {
        status: "denied",
        error: "Private policy detail",
        visible: "Check global sharing and sharing for lookups.",
      },
      { status: "quota", error: "Private quota detail", visible: "Translation quota reached" },
      { status: "timeout", error: "Private timeout detail", visible: "Translation timed out" },
      {
        status: "failed",
        error: "translation timed out while reading /example/internal/metadata",
        visible: "Could not translate this segment",
      },
    ];
    const runner: HakenCommandRunner = async (input) => ({
      timedOut: false,
      code: 0,
      stdout: JSON.stringify({
        schema_version: 1,
        ...(input.args[0] === "browser"
          ? {
              enabled: true,
              provider: "volcengine",
              target_language: "zh-Hans",
              display: "bilingual",
            }
          : {
              results: cases.map(({ status, error }, index) => ({
                key: String(index),
                translation: null,
                status,
                error,
              })),
            }),
      }),
      stderr: "",
    });
    const bridge = await startTrackedBridge({ stateDir: makeTempDir(), runHaken: runner });
    const response = await fetch(`${bridge.baseUrl}/v1/translate`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [BRIDGE_TOKEN_HEADER]: bridge.token,
      },
      body: JSON.stringify({
        from: "en",
        to: "zh-Hans",
        pageUrl: "https://example.invalid/story",
        segments: cases.map((_, index) => ({ key: String(index), text: `Segment ${index}` })),
      }),
    });

    assert.strictEqual(response.status, 200);
    assert.deepStrictEqual(await response.json(), {
      schema_version: 1,
      status: "ok",
      provider: "volcengine",
      results: cases.map(({ visible }, index) => ({
        key: String(index),
        text: "",
        error: visible,
      })),
    });
  });

  it("caches /v1/vocab for 30s and serves managed KISS userscript with injected bridge URL", async () => {
    let clockMs = 5_000;
    const stateDir = makeTempDir();
    const scriptFile = NodePath.join(stateDir, "kiss-translator-haken.user.js");
    NodeFS.writeFileSync(
      scriptFile,
      `// ==UserScript==\nconst DEFAULT = "${BRIDGE_URL_PLACEHOLDER}";\n`,
      "utf8",
    );

    const runner = vi.fn<HakenCommandRunner>(async () => ({
      timedOut: false,
      code: 0,
      stdout: JSON.stringify({
        schema_version: 1,
        entries: [
          {
            word: "serendipity",
            language: "en",
            translation: "机缘巧合",
            note: "/ˌserənˈdɪpəti/",
          },
        ],
      }),
      stderr: "",
    }));

    const bridge = await startTrackedBridge({
      stateDir,
      env: { [KISS_SCRIPT_PATH_ENV]: scriptFile },
      runHaken: runner,
      now: () => clockMs,
    });

    const vocab1 = await fetch(`${bridge.baseUrl}/v1/vocab?pageUrl=https://example.com/`, {
      headers: { [BRIDGE_TOKEN_HEADER]: bridge.token },
    });
    assert.deepStrictEqual(await vocab1.json(), {
      schema_version: 1,
      status: "ok",
      entries: [
        {
          word: "serendipity",
          language: "en",
          translation: "机缘巧合",
          note: "/ˌserənˈdɪpəti/",
        },
      ],
    });
    assert.strictEqual(runner.mock.calls.length, 1);

    clockMs += 20_000;
    await fetch(`${bridge.baseUrl}/v1/vocab`, {
      headers: { [BRIDGE_TOKEN_HEADER]: bridge.token },
    });
    assert.strictEqual(runner.mock.calls.length, 1);

    clockMs += 15_000;
    await fetch(`${bridge.baseUrl}/v1/vocab`, {
      headers: { [BRIDGE_TOKEN_HEADER]: bridge.token },
    });
    assert.strictEqual(runner.mock.calls.length, 2);

    const scriptRes = await fetch(`${bridge.baseUrl}${KISS_SCRIPT_ROUTE}`, {
      headers: { [BRIDGE_TOKEN_HEADER]: bridge.token },
    });
    assert.strictEqual(scriptRes.status, 200);
    assert.strictEqual(scriptRes.headers.get("content-type"), "text/javascript; charset=utf-8");
    const scriptText = await scriptRes.text();
    assert.include(scriptText, bridge.baseUrl);
    assert.notInclude(scriptText, bridge.token);

    const xScriptFile = NodePath.join(stateDir, "x-native-translator.user.js");
    NodeFS.writeFileSync(
      xScriptFile,
      `// ==UserScript==\n// @name Twitter/X Native\nconsole.log("ok");\n`,
      "utf8",
    );
    const xBridge = await startTrackedBridge({
      stateDir,
      env: { [X_TRANSLATOR_SCRIPT_PATH_ENV]: xScriptFile },
      runHaken: runner,
    });
    const xRes = await fetch(`${xBridge.baseUrl}${X_TRANSLATOR_SCRIPT_ROUTE}`, {
      headers: { [BRIDGE_TOKEN_HEADER]: xBridge.token },
    });
    assert.strictEqual(xRes.status, 200);
    assert.strictEqual(xRes.headers.get("content-type"), "text/javascript; charset=utf-8");
    assert.include(await xRes.text(), "@name Twitter/X Native");

    // Dynamic directory scan via /v1/scripts + arbitrary safe *.user.js serving + traversal block.
    const scriptsDir = NodePath.join(stateDir, "custom-scripts");
    NodeFS.mkdirSync(scriptsDir, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(scriptsDir, "demo-helper.user.js"),
      `// ==UserScript==\n// @name Demo Helper\n// @version 1.2.3\n// @description Test helper\n// @match https://example.com/*\n// ==/UserScript==\nconsole.log("hi");\n`,
      "utf8",
    );
    const scanBridge = await startTrackedBridge({
      stateDir: makeTempDir(),
      env: { T3CODE_CN_BROWSER_SCRIPTS_DIR: scriptsDir, HOME: makeTempDir() },
      runHaken: runner,
    });
    const unauthList = await fetch(`${scanBridge.baseUrl}${SCRIPTS_LIST_ROUTE}`);
    assert.strictEqual(unauthList.status, 403);

    const listRes = await fetch(`${scanBridge.baseUrl}${SCRIPTS_LIST_ROUTE}`, {
      headers: { [BRIDGE_TOKEN_HEADER]: scanBridge.token },
    });
    assert.strictEqual(listRes.status, 200);
    const listBody = (await listRes.json()) as {
      scripts: Array<{ id: string; name: string; version: string; url: string }>;
    };
    assert.strictEqual(listBody.scripts.length, 1);
    assert.strictEqual(listBody.scripts[0]?.id, "demo-helper");
    assert.strictEqual(listBody.scripts[0]?.name, "Demo Helper");
    assert.strictEqual(listBody.scripts[0]?.version, "1.2.3");

    const dynamicRes = await fetch(listBody.scripts[0]!.url, {
      headers: { [BRIDGE_TOKEN_HEADER]: scanBridge.token },
    });
    assert.strictEqual(dynamicRes.status, 200);
    assert.include(await dynamicRes.text(), "@name Demo Helper");

    const traversalRes = await fetch(`${scanBridge.baseUrl}/scripts/..%2Fsecret.js`, {
      headers: { [BRIDGE_TOKEN_HEADER]: scanBridge.token },
    });
    assert.strictEqual(traversalRes.status, 404);
  });

  it("reuses the last port across restarts and moves on when it is taken", async () => {
    const stateDir = makeTempDir();
    const statePath = NodePath.join(stateDir, "cn-browser-bridge.json");
    const first = await startBrowserTranslateBridge({ env: isolatedEnv(), stateDir });
    assert.deepStrictEqual(JSON.parse(NodeFS.readFileSync(statePath, "utf8")), {
      port: first.port,
    });
    await first.close();

    const restarted = await startTrackedBridge({ env: isolatedEnv(), stateDir });
    assert.strictEqual(restarted.port, first.port);

    const displaced = await startTrackedBridge({ env: isolatedEnv(), stateDir });
    assert.notStrictEqual(displaced.port, first.port);
    assert.deepStrictEqual(JSON.parse(NodeFS.readFileSync(statePath, "utf8")), {
      port: displaced.port,
    });
  });

  it("reports transcribe capability only when haken and its transcribe helper both exist", async () => {
    const runner: HakenCommandRunner = async () => ({
      timedOut: false,
      code: 0,
      stdout: JSON.stringify({ schema_version: 1, enabled: true, provider: "volcengine" }),
      stderr: "",
    });
    const healthOf = async (env: NodeJS.ProcessEnv) => {
      const bridge = await startTrackedBridge({ env, stateDir: makeTempDir(), runHaken: runner });
      const body = (await (
        await fetch(`${bridge.baseUrl}/v1/health`, {
          headers: { [BRIDGE_TOKEN_HEADER]: bridge.token },
        })
      ).json()) as { capabilities?: { transcribe?: boolean } };
      return body.capabilities?.transcribe;
    };

    const binDir = makeTempDir();
    const hakenBin = makeExecutable(NodePath.join(binDir, "haken"));
    assert.strictEqual(await healthOf(isolatedEnv({ T3CODE_CN_HAKEN_BIN: hakenBin })), false);

    makeExecutable(NodePath.join(binDir, "haken-transcribe"));
    assert.strictEqual(await healthOf(isolatedEnv({ T3CODE_CN_HAKEN_BIN: hakenBin })), true);

    const appHome = makeTempDir();
    makeExecutable(
      NodePath.join(appHome, "Applications/haken.app/Contents/Helpers/haken-transcribe"),
    );
    const loneHaken = makeExecutable(NodePath.join(makeTempDir(), "haken"));
    assert.strictEqual(
      await healthOf({ HOME: appHome, PATH: "", T3CODE_CN_HAKEN_BIN: loneHaken }),
      true,
    );
    assert.strictEqual(
      await healthOf({
        HOME: appHome,
        PATH: "",
        T3CODE_CN_HAKEN_BIN: loneHaken,
        HAKEN_TRANSCRIBE_BINARY: "relative/haken-transcribe",
      }),
      false,
    );
  });

  it("transcribes a wav through haken and always removes the temporary file", async () => {
    const seen: Array<{ args: ReadonlyArray<string>; audio: Buffer; timeoutMs: number }> = [];
    let reply: Awaited<ReturnType<HakenCommandRunner>> = {
      timedOut: false,
      code: 0,
      stdout: JSON.stringify({
        file: "audio.wav",
        duration_seconds: 6,
        segments: [
          { start: 0, end: 2.5, text: "Hello there." },
          { start: 2.5, end: 6, text: "General Kenobi." },
          { start: "bad", end: 7, text: "dropped" },
        ],
      }),
      stderr: "",
    };
    const runner: HakenCommandRunner = async (input) => {
      const fileArg = input.args[input.args.indexOf("--file") + 1]!;
      seen.push({
        args: input.args,
        audio: NodeFS.readFileSync(fileArg),
        timeoutMs: input.timeoutMs,
      });
      return reply;
    };
    const bridge = await startTrackedBridge({
      env: isolatedEnv(),
      stateDir: makeTempDir(),
      runHaken: runner,
    });
    const transcribe = (body: Record<string, unknown>) =>
      fetch(`${bridge.baseUrl}/v1/transcribe`, {
        method: "POST",
        headers: { "content-type": "application/json", [BRIDGE_TOKEN_HEADER]: bridge.token },
        body: JSON.stringify(body),
      });
    const payload = {
      format: "wav",
      language: "en",
      pageUrl: "https://x.com/someone/status/1",
      audio: FAKE_WAV.toString("base64"),
    };

    const ok = await transcribe(payload);
    assert.strictEqual(ok.status, 200);
    assert.deepStrictEqual(await ok.json(), {
      schema_version: 1,
      status: "ok",
      segments: [
        { start: 0, end: 2.5, text: "Hello there." },
        { start: 2.5, end: 6, text: "General Kenobi." },
      ],
    });
    const fileArg = seen[0]!.args[4]!;
    assert.deepStrictEqual(seen[0]!.args, [
      "--caller",
      "kiss-translator",
      "transcribe",
      "--file",
      fileArg,
      "--language",
      "en",
      "--json",
    ]);
    assert.isTrue(seen[0]!.audio.equals(FAKE_WAV));
    assert.isFalse(NodeFS.existsSync(fileArg));
    assert.isFalse(NodeFS.existsSync(NodePath.dirname(fileArg)));

    const { language: _language, ...withoutLanguage } = payload;
    await transcribe(withoutLanguage);
    assert.strictEqual(seen[1]!.args[6], "en");

    const failures: Array<{
      reply: Awaited<ReturnType<HakenCommandRunner>>;
      status: number;
      code: string;
      message?: string;
    }> = [
      {
        reply: { spawnError: true, timedOut: false, code: null, stdout: "", stderr: "" },
        status: 503,
        code: "haken_missing",
      },
      {
        reply: {
          timedOut: false,
          code: 9,
          stdout: JSON.stringify({
            schema_version: 1,
            error_code: "read_denied",
            error: "Private CLI detail: /example/internal/voice",
          }),
          stderr: "",
        },
        status: 503,
        code: "read_denied",
        message: "Check global sharing and sharing for voice.",
      },
      {
        reply: {
          timedOut: false,
          code: 1,
          stdout: "",
          stderr: "warning\nhaken-transcribe helper missing: looked beside haken\n",
        },
        status: 503,
        code: "transcribe_failed",
        message: "The local transcription component is missing",
      },
      {
        reply: {
          timedOut: false,
          code: 2,
          stdout: "",
          stderr: "error: unrecognized subcommand 'transcribe'",
        },
        status: 503,
        code: "transcribe_failed",
        message: "The local version does not support transcription",
      },
      {
        reply: {
          timedOut: false,
          code: 1,
          stdout: JSON.stringify({
            error_code: "operation_failed",
            error: "Cannot read /example/data",
          }),
          stderr: "unrelated helper warning",
        },
        status: 503,
        code: "operation_failed",
        message: "Could not transcribe the audio",
      },
      {
        reply: { timedOut: true, code: null, stdout: "", stderr: "" },
        status: 504,
        code: "transcribe_timeout",
      },
      {
        reply: { timedOut: false, code: 0, stdout: "not json", stderr: "" },
        status: 502,
        code: "haken_bad_output",
      },
    ];
    for (const failure of failures) {
      reply = failure.reply;
      const res = await transcribe(payload);
      assert.strictEqual(res.status, failure.status);
      const body = (await res.json()) as { status: string; code: string; message: string };
      assert.strictEqual(body.status, "error");
      assert.strictEqual(body.code, failure.code);
      if (failure.message !== undefined) assert.strictEqual(body.message, failure.message);
      assert.isFalse(NodeFS.existsSync(seen.at(-1)!.args[4]!));
    }
  });

  it("rejects oversized, malformed, and private-page transcribe requests before running haken", async () => {
    const stateDir = makeTempDir();
    NodeFS.writeFileSync(
      NodePath.join(stateDir, "cn-auto-tags.json"),
      JSON.stringify({ version: 1, rules: [{ tag: "ETECH", titlePatterns: ["etech-internal"] }] }),
      "utf8",
    );
    const runner = vi.fn<HakenCommandRunner>();
    const bridge = await startTrackedBridge({ env: isolatedEnv(), stateDir, runHaken: runner });
    const post = (body: string) =>
      fetch(`${bridge.baseUrl}/v1/transcribe`, {
        method: "POST",
        headers: { "content-type": "application/json", [BRIDGE_TOKEN_HEADER]: bridge.token },
        body,
      });
    const audio = FAKE_WAV.toString("base64");

    const tooLarge = await post(
      JSON.stringify({
        format: "wav",
        pageUrl: "https://x.com/a",
        audio: "A".repeat(2 * 1024 * 1024 + 16),
      }),
    );
    assert.strictEqual(tooLarge.status, 413);
    assert.strictEqual(((await tooLarge.json()) as { code: string }).code, "transcribe_too_large");

    for (const body of [
      { format: "mp3", pageUrl: "https://x.com/a", audio },
      { format: "wav", audio },
      { format: "wav", pageUrl: "https://x.com/a", audio: "not base64!" },
      {
        format: "wav",
        pageUrl: "https://x.com/a",
        audio: Buffer.from("plain text").toString("base64"),
      },
      { format: "wav", pageUrl: "https://x.com/a", audio, language: "klingon" },
    ]) {
      const res = await post(JSON.stringify(body));
      assert.strictEqual(res.status, 400);
      assert.strictEqual(((await res.json()) as { code: string }).code, "transcribe_invalid_input");
    }

    const intranet = await post(
      JSON.stringify({ format: "wav", pageUrl: "http://10.0.0.8/v", audio }),
    );
    assert.strictEqual(intranet.status, 200);
    assert.deepStrictEqual(await intranet.json(), {
      schema_version: 1,
      status: "skipped",
      reason: "intranet",
      segments: [],
    });
    const company = await post(
      JSON.stringify({ format: "wav", pageUrl: "https://etech-internal.example.com/v", audio }),
    );
    assert.strictEqual(((await company.json()) as { reason: string }).reason, "company");
    assert.strictEqual(runner.mock.calls.length, 0);
  });

  it("runs one transcription at a time and answers 429 while busy", async () => {
    let release: (() => void) | undefined;
    let started = Promise.withResolvers<void>();
    const runner = vi.fn<HakenCommandRunner>(
      () =>
        new Promise((resolve) => {
          started.resolve();
          release = () =>
            resolve({
              timedOut: false,
              code: 0,
              stdout: JSON.stringify({ segments: [{ start: 0, end: 1, text: "Hi" }] }),
              stderr: "",
            });
        }),
    );
    const bridge = await startTrackedBridge({
      env: isolatedEnv(),
      stateDir: makeTempDir(),
      runHaken: runner,
    });
    const transcribe = () =>
      fetch(`${bridge.baseUrl}/v1/transcribe`, {
        method: "POST",
        headers: { "content-type": "application/json", [BRIDGE_TOKEN_HEADER]: bridge.token },
        body: JSON.stringify({
          format: "wav",
          pageUrl: "https://x.com/a",
          audio: FAKE_WAV.toString("base64"),
        }),
      });

    const first = transcribe();
    await started.promise;
    const busy = await transcribe();
    assert.strictEqual(busy.status, 429);
    assert.strictEqual(((await busy.json()) as { code: string }).code, "transcribe_busy");
    assert.strictEqual(runner.mock.calls.length, 1);

    started = Promise.withResolvers<void>();
    release!();
    assert.strictEqual((await first).status, 200);
    const next = transcribe();
    await started.promise;
    release!();
    assert.strictEqual((await next).status, 200);
  });

  it("routes subtitle requests by battery and direct probes, leaving web requests unchanged", async () => {
    const LMS_URL = "http://127.0.0.1:1234/v1/models";
    const DESKTOP_URL = "https://desktop2037.taile43431.ts.net:8800/api/translate/models/health";
    const realFetch = globalThis.fetch;
    let probeState = { lmsOk: true, desktopOk: true };
    const fetchSpy = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === LMS_URL) {
        return new Response(JSON.stringify({ data: [] }), {
          status: probeState.lmsOk ? 200 : 503,
        });
      }
      if (url === DESKTOP_URL) {
        return new Response(JSON.stringify({ results: [{ available: probeState.desktopOk }] }), {
          status: probeState.desktopOk ? 200 : 503,
        });
      }
      return realFetch(input, init);
    });
    vi.stubGlobal("fetch", fetchSpy);

    try {
      const runScenario = async (options: {
        readonly provider: string;
        readonly fallbackProvider: string;
        readonly onBattery: boolean;
        readonly lmsOk: boolean;
        readonly desktopOk: boolean;
        readonly contentType?: string;
        readonly poisonWarmProvider?: string;
      }) => {
        let clockMs = 1_000;
        const providersUsed: Array<string> = [];
        const runner: HakenCommandRunner = async (input) => {
          if (input.args[0] === "browser") {
            return {
              timedOut: false,
              code: 0,
              stdout: JSON.stringify({
                schema_version: 1,
                enabled: true,
                provider: options.provider,
                fallback_provider: options.fallbackProvider,
                target_language: "zh-Hans",
                display: "bilingual",
              }),
              stderr: "",
            };
          }
          const req = JSON.parse(input.stdin ?? "{}") as {
            provider: string;
            segments: ReadonlyArray<{ key: string; text: string }>;
          };
          providersUsed.push(req.provider);
          if (
            options.poisonWarmProvider === req.provider &&
            req.segments[0]?.text === "poison-warm"
          ) {
            // 模拟 haken translate 连不上时 rc=0、逐条标 failed 的真实行为
            return {
              timedOut: false,
              code: 0,
              stdout: JSON.stringify({
                schema_version: 1,
                results: req.segments.map((seg) => ({
                  key: seg.key,
                  status: "failed",
                  translation: null,
                  error: "model transport failed",
                })),
              }),
              stderr: "",
            };
          }
          return {
            timedOut: false,
            code: 0,
            stdout: JSON.stringify({
              schema_version: 1,
              results: req.segments.map((seg) => ({
                key: seg.key,
                status: "ok",
                translation: `ok:${req.provider}`,
                error: null,
              })),
            }),
            stderr: "",
          };
        };

        probeState = { lmsOk: options.lmsOk, desktopOk: options.desktopOk };
        const bridge = await startTrackedBridge({
          stateDir: makeTempDir(),
          runHaken: runner,
          now: () => clockMs,
          isOnBatteryPower: () => options.onBattery,
        });

        const send = (text: string, contentType?: string) =>
          realFetch(`${bridge.baseUrl}/v1/translate`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              [BRIDGE_TOKEN_HEADER]: bridge.token,
            },
            body: JSON.stringify({
              from: "en",
              to: "zh-Hans",
              pageUrl: "https://x.com/user/status/1",
              segments: [{ key: "0", text }],
              ...(contentType !== undefined ? { contentType } : {}),
            }),
          });

        if (options.poisonWarmProvider) {
          await send("poison-warm");
          providersUsed.length = 0;
          clockMs += 9_000;
        }
        const res = await send("Hello subtitle", options.contentType);
        const body = (await res.json()) as { provider?: string };
        return { firstProvider: providersUsed[0], reportedProvider: body.provider };
      };

      // 1. 插电且 M3 在跑 -> lms_gemma
      const acM3Up = await runScenario({
        provider: "desktop_translate",
        fallbackProvider: "lms_gemma",
        onBattery: false,
        lmsOk: true,
        desktopOk: true,
        contentType: "subtitle",
      });
      assert.strictEqual(acM3Up.firstProvider, "lms_gemma");

      // 2. 插电且 M3 没跑（即使先被 rc=0 失败误记为热态）-> desktop_translate
      const acM3Down = await runScenario({
        provider: "lms_gemma",
        fallbackProvider: "desktop_translate",
        onBattery: false,
        lmsOk: false,
        desktopOk: true,
        contentType: "subtitle",
        poisonWarmProvider: "lms_gemma",
      });
      assert.strictEqual(acM3Down.firstProvider, "desktop_translate");

      // 3. 电池且台式机可达 -> desktop_translate
      const batDesktopUp = await runScenario({
        provider: "lms_gemma",
        fallbackProvider: "desktop_translate",
        onBattery: true,
        lmsOk: true,
        desktopOk: true,
        contentType: "subtitle",
      });
      assert.strictEqual(batDesktopUp.firstProvider, "desktop_translate");

      // 4. 电池、台式机不可达且 M3 在跑 -> lms_gemma
      const batDesktopDown = await runScenario({
        provider: "desktop_translate",
        fallbackProvider: "lms_gemma",
        onBattery: true,
        lmsOk: true,
        desktopOk: false,
        contentType: "subtitle",
      });
      assert.strictEqual(batDesktopDown.firstProvider, "lms_gemma");

      // 5. 两边都不可达 -> 照配置顺序
      const bothDown = await runScenario({
        provider: "lms_gemma",
        fallbackProvider: "desktop_translate",
        onBattery: false,
        lmsOk: false,
        desktopOk: false,
        contentType: "subtitle",
      });
      assert.strictEqual(bothDown.firstProvider, "lms_gemma");

      // 非这一对 provider -> 照配置顺序
      const nonPair = await runScenario({
        provider: "volcengine",
        fallbackProvider: "tencent",
        onBattery: false,
        lmsOk: true,
        desktopOk: true,
        contentType: "subtitle",
      });
      assert.strictEqual(nonPair.firstProvider, "volcengine");

      // 旧请求无 contentType -> 保持网页行为（配置优先 desktop_translate）
      const legacyWeb = await runScenario({
        provider: "desktop_translate",
        fallbackProvider: "lms_gemma",
        onBattery: false,
        lmsOk: true,
        desktopOk: true,
      });
      assert.strictEqual(legacyWeb.firstProvider, "desktop_translate");

      // 未知 contentType 按普通网页处理
      const unknownType = await runScenario({
        provider: "desktop_translate",
        fallbackProvider: "lms_gemma",
        onBattery: false,
        lmsOk: true,
        desktopOk: true,
        contentType: "article",
      });
      assert.strictEqual(unknownType.firstProvider, "desktop_translate");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("localizes translation and dubbing errors with the same codes and response fields", async () => {
    const handle = await startTrackedBridge({
      env: isolatedEnv(),
      dubFetch: async () => new Response("invalid audio"),
    });
    const call = (route: string, body: unknown) =>
      fetch(handle.baseUrl + route, {
        method: "POST",
        headers: { [BRIDGE_TOKEN_HEADER]: handle.token },
        body: JSON.stringify(body),
      });
    try {
      for (const expected of [
        {
          locale: "en",
          translate: "Missing required field: pageUrl",
          dub: "The local dubbing service returned no usable WAV audio",
        },
        {
          locale: "zh",
          translate: "缺少必填字段 pageUrl",
          dub: "本机配音服务没有返回可用的 wav 音频",
        },
      ]) {
        await setLocale(expected.locale);
        const translate = await call("/v1/translate", {});
        assert.strictEqual(translate.status, 400);
        assert.deepStrictEqual(await translate.json(), {
          schema_version: 1,
          status: "error",
          code: "translate_invalid_input",
          message: expected.translate,
        });
        const dub = await call("/v1/dub", { text: "你好" });
        assert.strictEqual(dub.status, 502);
        assert.deepStrictEqual(await dub.json(), {
          schema_version: 1,
          status: "error",
          code: "dub_bad_output",
          message: expected.dub,
        });
      }
    } finally {
      await setLocale("en");
    }
  });

  it("starts local dubbing only for an authenticated /v1/dub request that carries text", async () => {
    const env = isolatedEnv();
    const starts = NodePath.join(env.HOME!, "starts");
    const up = NodePath.join(env.HOME!, "up");
    const command = makeExecutable(NodePath.join(env.HOME!, ".local/bin/dub-tts"));
    NodeFS.writeFileSync(command, `#!/bin/sh\necho "$1" >> "${starts}"\n: > "${up}"\n`);
    const handle = await startTrackedBridge({
      env,
      runHaken: async () => ({ code: 1, stdout: "", stderr: "", timedOut: false }),
      dubFetch: async () => {
        if (NodeFS.existsSync(up)) return new Response(FAKE_WAV);
        throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
      },
    });
    const call = (path: string, body?: unknown, token = handle.token) =>
      fetch(`${handle.baseUrl}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { [BRIDGE_TOKEN_HEADER]: token },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

    await call("/v1/health");
    await call(SCRIPTS_LIST_ROUTE);
    assert.strictEqual((await call("/v1/dub", { text: "你好" }, "wrong")).status, 403);
    assert.strictEqual((await call("/v1/dub", { text: " " })).status, 400);
    assert.isFalse(NodeFS.existsSync(starts));

    const spoken = await call("/v1/dub", { text: "你好", voice: "冰糖" });
    assert.strictEqual(spoken.status, 200);
    assert.deepStrictEqual(await spoken.json(), {
      schema_version: 1,
      status: "ok",
      audio: FAKE_WAV.toString("base64"),
    });
    assert.strictEqual(NodeFS.readFileSync(starts, "utf8"), "start\n");
  });

  it("aborts the local synthesis and frees the slot when the page gives up on /v1/dub", async () => {
    let reached = 0;
    let aborted = 0;
    const handle = await startTrackedBridge({
      env: isolatedEnv(),
      dubFetch: (_url, init) => {
        if (String(init?.body).includes("当前句")) return Promise.resolve(new Response(FAKE_WAV));
        reached += 1;
        return new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener("abort", () => {
            aborted += 1;
            reject(init!.signal!.reason);
          });
        });
      },
    });
    const call = (text: string, signal?: AbortSignal) =>
      fetch(`${handle.baseUrl}/v1/dub`, {
        method: "POST",
        headers: { [BRIDGE_TOKEN_HEADER]: handle.token },
        body: JSON.stringify({ text }),
        ...(signal ? { signal } : {}),
      });
    const page = new AbortController();
    const stale = ["旧一", "旧二"].map((text) => call(text, page.signal));
    await vi.waitFor(() => assert.strictEqual(reached, 2));
    page.abort();
    await Promise.all(stale.map((pending) => assertRejects(pending)));
    await vi.waitFor(() => assert.strictEqual(aborted, 2));
    assert.strictEqual((await call("当前句")).status, 200);
  });

  it("neither synthesizes nor starts when the page leaves while sending the body", async () => {
    const env = isolatedEnv();
    const starts = NodePath.join(env.HOME!, "starts");
    const command = makeExecutable(NodePath.join(env.HOME!, ".local/bin/dub-tts"));
    NodeFS.writeFileSync(command, `#!/bin/sh\necho "$1" >> "${starts}"\n`);
    let posted = 0;
    const handle = await startTrackedBridge({
      env,
      dubFetch: async () => {
        posted += 1;
        throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
      },
    });
    const body = JSON.stringify({ text: "你好" });
    const { port } = new URL(handle.baseUrl);
    await new Promise<void>((resolve) => {
      const socket = NodeNet.connect(Number(port), "127.0.0.1", () => {
        // 声明的长度比实际发出的多一字节，然后直接断开。
        socket.write(
          `POST /v1/dub HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n` +
            `${BRIDGE_TOKEN_HEADER}: ${handle.token}\r\n` +
            `Content-Length: ${Buffer.byteLength(body) + 1}\r\n\r\n${body}`,
          () => socket.end(),
        );
      });
      socket.resume();
      socket.once("close", () => resolve());
    });
    assert.strictEqual(posted, 0);
    assert.isFalse(NodeFS.existsSync(starts));
  });
});
