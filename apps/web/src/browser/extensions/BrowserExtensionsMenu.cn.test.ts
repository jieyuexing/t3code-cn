import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import { assert, describe, it } from "vite-plus/test";

import {
  deriveBrowserExtensionsMenuState,
  shouldShowBrowserExtensionsMenu,
} from "./BrowserExtensionsMenu.cn";

describe("BrowserExtensionsMenu", () => {
  it("stays visible on local desktop-rendered server tabs and hides only on streamed server tabs", () => {
    assert.strictEqual(
      shouldShowBrowserExtensionsMenu({
        hasPreviewBridge: true,
        runtime: "server",
        nativeServerTab: true,
      }),
      true,
    );
    assert.strictEqual(
      shouldShowBrowserExtensionsMenu({
        hasPreviewBridge: true,
        runtime: "desktop",
        nativeServerTab: false,
      }),
      true,
    );
    assert.strictEqual(
      shouldShowBrowserExtensionsMenu({
        hasPreviewBridge: true,
        runtime: "server",
        nativeServerTab: false,
      }),
      false,
    );
    assert.strictEqual(
      shouldShowBrowserExtensionsMenu({
        hasPreviewBridge: false,
        runtime: "desktop",
        nativeServerTab: false,
      }),
      false,
    );
  });
  it("reports incognito as unsupported", () => {
    assert.deepStrictEqual(
      deriveBrowserExtensionsMenuState(INCOGNITO_BROWSER_PROFILE_ID, {
        supported: true,
        violentmonkeyId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        dashboardUrl: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/options/index.html",
        bridgeBaseUrl: "http://127.0.0.1:45678",
        kissScriptUrl: "http://127.0.0.1:45678/scripts/kiss-translator-haken.user.js",
        xTranslatorScriptUrl: "http://127.0.0.1:45678/scripts/x-native-translator.user.js",
      }),
      {
        isIncognito: true,
        dashboardUrl: null,
        kissScriptUrl: null,
        xTranslatorScriptUrl: null,
      },
    );
  });

  it("exposes dashboard and script URLs on persistent profiles when available", () => {
    assert.deepStrictEqual(
      deriveBrowserExtensionsMenuState(DEFAULT_BROWSER_PROFILE_ID, {
        supported: true,
        violentmonkeyId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        dashboardUrl: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/options/index.html",
        bridgeBaseUrl: "http://127.0.0.1:45678",
        kissScriptUrl: "http://127.0.0.1:45678/scripts/kiss-translator-haken.user.js",
        xTranslatorScriptUrl: "http://127.0.0.1:45678/scripts/x-native-translator.user.js",
      }),
      {
        isIncognito: false,
        dashboardUrl: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/options/index.html",
        kissScriptUrl: "http://127.0.0.1:45678/scripts/kiss-translator-haken.user.js",
        xTranslatorScriptUrl: "http://127.0.0.1:45678/scripts/x-native-translator.user.js",
      },
    );
  });

  it("keeps script install disabled when the script file is not built yet", () => {
    assert.deepStrictEqual(
      deriveBrowserExtensionsMenuState(DEFAULT_BROWSER_PROFILE_ID, {
        supported: true,
        violentmonkeyId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        dashboardUrl: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/options/index.html",
        bridgeBaseUrl: "http://127.0.0.1:45678",
        kissScriptUrl: null,
        xTranslatorScriptUrl: null,
      }),
      {
        isIncognito: false,
        dashboardUrl: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/options/index.html",
        kissScriptUrl: null,
        xTranslatorScriptUrl: null,
      },
    );
  });
});
