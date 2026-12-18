// oxlint-disable effecttsgo/node-builtin-import -- Reads bundled Violentmonkey manifest and lockfile directly from disk.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { beforeEach, vi } from "vite-plus/test";

import { exposeBridgeUrlFromArgv } from "./BridgeUrlPreload.cn.ts";
import { BRIDGE_URL_ARGUMENT_PREFIX, extractBridgeBaseUrl } from "./ExtensionProtocol.cn.ts";
import {
  createManagedViolentmonkeyResourceCandidates,
  createViolentmonkeyApiShimResourceCandidates,
  decorateBridgeRequestHeaders,
  ensureSessionViolentmonkeyLoaded,
  getLoadedExtensionId,
  getWebviewConfigExtras,
  isAllowedExtensionUrl,
  MANAGED_VIOLENTMONKEY_DIRECTORY,
  normalizeDesktopPreviewUrl,
  registerLoadedExtensionForSession,
  resetExtensionStateForTesting,
  resolveManagedViolentmonkeyDir,
  shouldBlockExtensionUrl,
  VIOLENTMONKEY_PRELOAD_ID,
  type ManagedExtensionSessionLike,
} from "./BrowserExtensions.cn.ts";
import {
  BRIDGE_TOKEN_HEADER,
  KISS_SCRIPT_ROUTE,
  X_TRANSLATOR_SCRIPT_ROUTE,
} from "./BrowserTranslateBridge.cn.ts";
import { VIOLENTMONKEY_HOMEPAGE } from "./violentmonkeyApiShim.cn.ts";

const VM_ID = "abcdefghijklmnopabcdefghijklmnop";
const OTHER_ID = "ponmlkjihgfedcbaponmlkjihgfedcba";

function makeFakeSession(options: {
  readonly persistent: boolean;
  readonly loadedId?: string;
  readonly homepageUrl?: string;
}) {
  const registerPreloadScript = vi.fn(() => VIOLENTMONKEY_PRELOAD_ID);
  const loaded: Array<{ id: string; manifest: { homepage_url: string } }> = [];
  const loadExtension = vi.fn(async () => {
    const ext = {
      id: options.loadedId ?? VM_ID,
      manifest: { homepage_url: options.homepageUrl ?? VIOLENTMONKEY_HOMEPAGE },
    };
    loaded.push(ext);
    return ext;
  });
  const removeExtension = vi.fn();
  const getAllExtensions = vi.fn(() => loaded);
  const session: ManagedExtensionSessionLike = {
    isPersistent: () => options.persistent,
    registerPreloadScript,
    extensions: {
      getAllExtensions,
      loadExtension,
      removeExtension,
    },
  };
  return { session, registerPreloadScript, loadExtension, removeExtension, getAllExtensions };
}

describe("BrowserExtensions", () => {
  beforeEach(() => {
    resetExtensionStateForTesting();
  });

  it("bundles verified Violentmonkey v2.50.0 MV2 resources with matching lockfile", () => {
    const desktopRoot = NodePath.resolve(import.meta.dirname, "../../..");
    const extensionDir = resolveManagedViolentmonkeyDir({
      dirname: NodePath.join(desktopRoot, "dist-electron"),
      appPath: desktopRoot,
      resourcesPath: "",
    });
    assert.isNotNull(extensionDir);
    assert.isTrue(extensionDir.endsWith(MANAGED_VIOLENTMONKEY_DIRECTORY));

    const lockPath = NodePath.join(
      desktopRoot,
      "resources/browser-extensions/violentmonkey.lock.json",
    );
    const lock = JSON.parse(NodeFS.readFileSync(lockPath, "utf8")) as {
      version: string;
      manifestVersion: number;
      manifestSha256: string;
    };
    assert.strictEqual(lock.version, "2.50.0");
    assert.strictEqual(lock.manifestVersion, 2);

    const manifestBytes = NodeFS.readFileSync(NodePath.join(extensionDir, "manifest.json"));
    const actualSha = NodeCrypto.createHash("sha256").update(manifestBytes).digest("hex");
    assert.strictEqual(actualSha, lock.manifestSha256);
  });

  it("includes both dev and packaged extraResources candidates", () => {
    const dirCandidates = createManagedViolentmonkeyResourceCandidates({
      dirname: "/repo/apps/desktop/dist-electron",
      appPath: "/Applications/T3.app/Contents/Resources/app.asar",
      resourcesPath: "/Applications/T3.app/Contents/Resources",
    });
    assert.include(
      dirCandidates,
      NodePath.join(
        "/Applications/T3.app/Contents/Resources",
        "browser-extensions",
        MANAGED_VIOLENTMONKEY_DIRECTORY,
      ),
    );

    const shimCandidates = createViolentmonkeyApiShimResourceCandidates({
      dirname: "/repo/apps/desktop/dist-electron",
      appPath: "/Applications/T3.app/Contents/Resources/app.asar",
      resourcesPath: "/Applications/T3.app/Contents/Resources",
    });
    assert.strictEqual(
      shimCandidates[0],
      NodePath.join(
        "/Applications/T3.app/Contents/Resources",
        "browser-extensions",
        "violentmonkey-api-shim.cn.cjs",
      ),
    );
    assert.include(
      shimCandidates,
      NodePath.join("/repo/apps/desktop/dist-electron", "violentmonkey-api-shim.cn.cjs"),
    );
  });

  it("loads Violentmonkey idempotently on persistent sessions and isolates per account", async () => {
    const accountA = makeFakeSession({ persistent: true, loadedId: VM_ID });
    const accountB = makeFakeSession({ persistent: true, loadedId: VM_ID });

    const firstA = await ensureSessionViolentmonkeyLoaded({
      browserSession: accountA.session,
      partition: "persist:t3code-preview-account-a",
      persistent: true,
      extensionDir: "/fake/vm",
      shimPath: "/fake/shim.cjs",
    });
    const secondA = await ensureSessionViolentmonkeyLoaded({
      browserSession: accountA.session,
      partition: "persist:t3code-preview-account-a",
      persistent: true,
      extensionDir: "/fake/vm",
      shimPath: "/fake/shim.cjs",
    });
    const firstB = await ensureSessionViolentmonkeyLoaded({
      browserSession: accountB.session,
      partition: "persist:t3code-preview-profile-account-b",
      persistent: true,
      extensionDir: "/fake/vm",
      shimPath: "/fake/shim.cjs",
    });

    assert.strictEqual(firstA, VM_ID);
    assert.strictEqual(secondA, VM_ID);
    assert.strictEqual(firstB, VM_ID);
    assert.strictEqual(accountA.loadExtension.mock.calls.length, 1);
    assert.strictEqual(accountA.registerPreloadScript.mock.calls.length, 1);
    assert.deepStrictEqual(accountA.loadExtension.mock.calls[0], [
      "/fake/vm",
      { allowFileAccess: false },
    ]);
    assert.strictEqual(accountB.loadExtension.mock.calls.length, 1);
    assert.strictEqual(getLoadedExtensionId(accountA.session), VM_ID);
    assert.strictEqual(getLoadedExtensionId(accountB.session), VM_ID);
  });

  it("skips loading without throwing on incognito or non-persistent partitions", async () => {
    const incognito = makeFakeSession({ persistent: false });
    const resultA = await ensureSessionViolentmonkeyLoaded({
      browserSession: incognito.session,
      partition: "t3code-preview-ephemeral-profile-incognito",
      persistent: false,
      extensionDir: "/fake/vm",
      shimPath: "/fake/shim.cjs",
    });
    const persistentFlagMismatch = makeFakeSession({ persistent: true });
    const resultB = await ensureSessionViolentmonkeyLoaded({
      browserSession: persistentFlagMismatch.session,
      partition: "t3code-preview-ephemeral-no-persist",
      persistent: true,
      extensionDir: "/fake/vm",
      shimPath: "/fake/shim.cjs",
    });

    assert.isNull(resultA);
    assert.isNull(resultB);
    assert.strictEqual(incognito.loadExtension.mock.calls.length, 0);
    assert.strictEqual(incognito.registerPreloadScript.mock.calls.length, 0);
    assert.strictEqual(persistentFlagMismatch.loadExtension.mock.calls.length, 0);

    const extras = getWebviewConfigExtras(incognito.session, false);
    assert.deepStrictEqual(extras, {
      supported: false,
      violentmonkeyId: null,
      dashboardUrl: null,
      bridgeBaseUrl: null,
      kissScriptUrl: null,
      xTranslatorScriptUrl: null,
    });
  });

  it("removes and rejects a spoofed extension whose homepage does not match Violentmonkey", async () => {
    const spoofed = makeFakeSession({
      persistent: true,
      loadedId: OTHER_ID,
      homepageUrl: "https://evil.example/",
    });
    const loadedId = await ensureSessionViolentmonkeyLoaded({
      browserSession: spoofed.session,
      partition: "persist:t3code-preview-spoof",
      persistent: true,
      extensionDir: "/fake/spoof",
      shimPath: "/fake/shim.cjs",
    });

    assert.isNull(loadedId);
    assert.strictEqual(spoofed.removeExtension.mock.calls.length, 1);
    assert.isFalse(isAllowedExtensionUrl(`chrome-extension://${OTHER_ID}/options/index.html`));
  });

  it("allows only the loaded Violentmonkey chrome-extension origin and blocks unknown extension IDs", () => {
    const session = {};
    registerLoadedExtensionForSession(session, VM_ID);

    const vmOptionsUrl = `chrome-extension://${VM_ID}/options/index.html`;
    const unknownExtUrl = `chrome-extension://${OTHER_ID}/options/index.html`;

    assert.isTrue(isAllowedExtensionUrl(vmOptionsUrl));
    assert.strictEqual(normalizeDesktopPreviewUrl(vmOptionsUrl), vmOptionsUrl);
    assert.isFalse(shouldBlockExtensionUrl(vmOptionsUrl));

    // Known bad samples: unknown extension ID and non-web schemes must stay blocked.
    assert.isFalse(isAllowedExtensionUrl(unknownExtUrl));
    assert.isTrue(shouldBlockExtensionUrl(unknownExtUrl));
    assert.throws(() => normalizeDesktopPreviewUrl(unknownExtUrl));
    assert.throws(() => normalizeDesktopPreviewUrl("chrome://settings"));
    assert.throws(() => normalizeDesktopPreviewUrl("file:///etc/passwd"));
    assert.throws(() => normalizeDesktopPreviewUrl("javascript:alert(1)"));
    assert.strictEqual(
      normalizeDesktopPreviewUrl("https://example.com/a"),
      "https://example.com/a",
    );
  });

  it("injects bridge token only for the session's Violentmonkey initiator and strips spoofed headers", () => {
    const session = {};
    registerLoadedExtensionForSession(session, VM_ID);
    const bridge = { baseUrl: "http://127.0.0.1:45678", token: "secret-hex-token" };

    // Violentmonkey background page request (Electron 44 `initiatorOrigin`) -> gets token.
    const vmHeaders = decorateBridgeRequestHeaders(
      session,
      {
        url: `${bridge.baseUrl}/v1/translate`,
        resourceType: "xhr",
        initiatorOrigin: `chrome-extension://${VM_ID}`,
      },
      { "Content-Type": "application/json", "Sec-GPC": "1" },
      bridge,
    );
    assert.strictEqual(vmHeaders[BRIDGE_TOKEN_HEADER], "secret-hex-token");
    assert.strictEqual(vmHeaders["Sec-GPC"], "1");

    // Normal webpage trying to call bridge (even with a forged header) -> token stripped, not injected.
    const webHeaders = decorateBridgeRequestHeaders(
      session,
      {
        url: `${bridge.baseUrl}/v1/translate`,
        resourceType: "xhr",
        initiatorOrigin: "https://evil.example",
      },
      { "X-T3-Bridge-Token": "forged", Accept: "application/json" },
      bridge,
    );
    assert.isUndefined(webHeaders[BRIDGE_TOKEN_HEADER]);
    assert.isUndefined(webHeaders["X-T3-Bridge-Token"]);
    assert.strictEqual(webHeaders.Accept, "application/json");

    // Unknown chrome-extension -> rejected (no token).
    const otherExtHeaders = decorateBridgeRequestHeaders(
      session,
      {
        url: `${bridge.baseUrl}/v1/vocab`,
        resourceType: "xhr",
        initiator: `chrome-extension://${OTHER_ID}`,
      },
      {},
      bridge,
    );
    assert.isUndefined(otherExtHeaders[BRIDGE_TOKEN_HEADER]);

    // Browser-initiated mainFrame navigation to managed userscripts -> allowed for VM install capture.
    for (const route of [KISS_SCRIPT_ROUTE, X_TRANSLATOR_SCRIPT_ROUTE]) {
      const installHeaders = decorateBridgeRequestHeaders(
        session,
        {
          url: `${bridge.baseUrl}${route}`,
          resourceType: "mainFrame",
          initiator: undefined,
        },
        {},
        bridge,
      );
      assert.strictEqual(installHeaders[BRIDGE_TOKEN_HEADER], "secret-hex-token");
    }

    // Browser-initiated navigation to /v1/vocab (not userscript route) -> no token.
    const navVocabHeaders = decorateBridgeRequestHeaders(
      session,
      {
        url: `${bridge.baseUrl}/v1/vocab`,
        resourceType: "mainFrame",
        initiator: undefined,
      },
      {},
      bridge,
    );
    assert.isUndefined(navVocabHeaders[BRIDGE_TOKEN_HEADER]);

    // Unrelated external website -> headers untouched.
    const externalHeaders = decorateBridgeRequestHeaders(
      session,
      {
        url: "https://example.com/api",
        resourceType: "xhr",
        initiator: `chrome-extension://${VM_ID}`,
      },
      { "Sec-GPC": "1" },
      bridge,
    );
    assert.deepStrictEqual(externalHeaders, { "Sec-GPC": "1" });
  });

  it("exposes only loopback bridge origin in preload without any token", () => {
    assert.strictEqual(
      extractBridgeBaseUrl(["--foo", `${BRIDGE_URL_ARGUMENT_PREFIX}http://127.0.0.1:43210`]),
      "http://127.0.0.1:43210",
    );
    // Reject non-loopback or URLs containing paths/credentials.
    assert.isNull(extractBridgeBaseUrl([`${BRIDGE_URL_ARGUMENT_PREFIX}https://evil.example`]));
    assert.isNull(
      extractBridgeBaseUrl([`${BRIDGE_URL_ARGUMENT_PREFIX}http://127.0.0.1:43210/secret`]),
    );

    const exposed = new Map<string, unknown>();
    const result = exposeBridgeUrlFromArgv(
      [`${BRIDGE_URL_ARGUMENT_PREFIX}http://127.0.0.1:43210`],
      {
        exposeInMainWorld: (key, value) => {
          exposed.set(key, value);
        },
      },
    );
    assert.strictEqual(result, "http://127.0.0.1:43210");
    assert.strictEqual(exposed.get("__T3_CN_BRIDGE_URL__"), "http://127.0.0.1:43210");
  });
});
