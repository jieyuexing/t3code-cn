interface ChromeEventStub {
  addListener(listener: (...args: ReadonlyArray<unknown>) => void): void;
  removeListener(listener: (...args: ReadonlyArray<unknown>) => void): void;
  hasListener(listener: (...args: ReadonlyArray<unknown>) => boolean): boolean;
  hasListeners(): boolean;
}

export interface ViolentmonkeyChromeApi {
  runtime?: {
    id?: string;
    getManifest?(): { homepage_url?: string };
    sendMessage?: (message: unknown) => unknown;
    openOptionsPage?: (...args: ReadonlyArray<unknown>) => unknown;
  };
  extension?: {
    isAllowedFileSchemeAccess?: (...args: ReadonlyArray<unknown>) => unknown;
  };
  windows?: Record<string, unknown>;
  browserAction?: Record<string, unknown>;
  contextMenus?: Record<string, unknown>;
  commands?: Record<string, unknown>;
  notifications?: Record<string, unknown>;
  permissions?: Record<string, unknown>;
  cookies?: Record<string, unknown>;
  downloads?: Record<string, unknown>;
  webNavigation?: Record<string, unknown>;
  tabs?: Record<string, unknown>;
}

export const VIOLENTMONKEY_HOMEPAGE = "https://violentmonkey.github.io/";
export const VIOLENTMONKEY_INSTALL_HASH_PREFIX = "#t3-install=";

/** Patches both `chrome` and native `browser` (Chromium 148) with Promise-compatible MV2 stubs. */
export function installViolentmonkeyApiShim(
  rawApi?: ViolentmonkeyChromeApi,
  rawBrowserApi?: ViolentmonkeyChromeApi,
): boolean {
  const g = globalThis as typeof globalThis & {
    chrome?: ViolentmonkeyChromeApi;
    browser?: ViolentmonkeyChromeApi;
  };
  const chromeApi = rawApi ?? g.chrome;
  const homepage = "https://violentmonkey.github.io/";
  if (!chromeApi?.runtime?.id) return false;
  try {
    if (chromeApi.runtime.getManifest?.().homepage_url !== homepage) return false;
  } catch {
    return false;
  }

  const findCallback = (
    args: ReadonlyArray<unknown>,
  ): ((...callbackArgs: ReadonlyArray<unknown>) => void) | undefined => {
    for (let index = args.length - 1; index >= 0; index -= 1) {
      if (typeof args[index] === "function") {
        return args[index] as (...callbackArgs: ReadonlyArray<unknown>) => void;
      }
    }
    return undefined;
  };

  const wrapAsync =
    <T>(produce: (...args: ReadonlyArray<unknown>) => T) =>
    (...args: ReadonlyArray<unknown>): Promise<T> | undefined => {
      const callback = findCallback(args);
      const value = produce(...args);
      if (callback) {
        callback(value);
        return undefined;
      }
      return Promise.resolve(value);
    };

  const emptyEvent: ChromeEventStub = {
    addListener: () => undefined,
    removeListener: () => undefined,
    hasListener: () => false,
    hasListeners: () => false,
  };

  const patchTarget = (api: ViolentmonkeyChromeApi | undefined): void => {
    if (!api) return;
    api.windows ??= {
      WINDOW_ID_NONE: -1,
      WINDOW_ID_CURRENT: -2,
      get: wrapAsync(() => ({ id: 1, focused: true, type: "normal" })),
      getAll: wrapAsync(() => []),
      getCurrent: wrapAsync(() => ({ id: 1, focused: true, type: "normal" })),
      getLastFocused: wrapAsync(() => ({ id: 1, focused: true, type: "normal" })),
      update: wrapAsync(() => ({ id: 1, focused: true, type: "normal" })),
      onCreated: emptyEvent,
      onRemoved: emptyEvent,
      onFocusChanged: emptyEvent,
    };
    if (api.extension) {
      api.extension.isAllowedFileSchemeAccess ??= wrapAsync(() => false);
    }
    api.browserAction ??= {
      onClicked: emptyEvent,
      setIcon: wrapAsync(() => undefined),
      setBadgeText: wrapAsync(() => undefined),
      setBadgeBackgroundColor: wrapAsync(() => undefined),
      setBadgeTextColor: wrapAsync(() => undefined),
      setTitle: wrapAsync(() => undefined),
      setPopup: wrapAsync(() => undefined),
      getBadgeText: wrapAsync(() => ""),
    };
    api.contextMenus ??= {
      onClicked: emptyEvent,
      create: wrapAsync((props) =>
        String((props as { readonly id?: unknown } | undefined)?.id ?? ""),
      ),
      update: wrapAsync(() => undefined),
      remove: wrapAsync(() => undefined),
      removeAll: wrapAsync(() => undefined),
    };
    api.commands ??= {
      onCommand: emptyEvent,
      getAll: wrapAsync(() => []),
    };
    api.notifications ??= {
      onClicked: emptyEvent,
      onClosed: emptyEvent,
      onButtonClicked: emptyEvent,
      create: wrapAsync((id) => (typeof id === "string" ? id : "t3code-cn-notification")),
      clear: wrapAsync(() => true),
    };
    api.permissions ??= {
      contains: wrapAsync(() => false),
      getAll: wrapAsync(() => ({ permissions: [], origins: [] })),
      request: wrapAsync(() => false),
      remove: wrapAsync(() => false),
      onAdded: emptyEvent,
      onRemoved: emptyEvent,
    };
    api.cookies ??= {
      getAll: wrapAsync(() => []),
      set: wrapAsync(() => null),
      remove: wrapAsync(() => null),
      onChanged: emptyEvent,
    };
    api.downloads ??= {
      download: wrapAsync(() => 1),
      onChanged: emptyEvent,
    };
    api.webNavigation ??= {
      onCommitted: emptyEvent,
      onHistoryStateUpdated: emptyEvent,
      onBeforeNavigate: emptyEvent,
      onCompleted: emptyEvent,
      onDOMContentLoaded: emptyEvent,
      onErrorOccurred: emptyEvent,
      getAllFrames: wrapAsync(() => []),
    };
    if (api.tabs) {
      api.tabs.create ??= wrapAsync((props) => ({
        id: 999999,
        url: String((props as { readonly url?: unknown } | undefined)?.url ?? ""),
        active: true,
      }));
      api.tabs.remove ??= wrapAsync(() => undefined);
      api.tabs.getCurrent ??= wrapAsync(() => undefined);
      api.tabs.insertCSS ??= wrapAsync(() => undefined);
      api.tabs.removeCSS ??= wrapAsync(() => undefined);
    }
    if (api.runtime) {
      api.runtime.openOptionsPage ??= wrapAsync(() => undefined);
    }
  };

  patchTarget(chromeApi);
  const browserApi = rawBrowserApi ?? g.browser;
  if (browserApi && browserApi !== chromeApi) {
    patchTarget(browserApi);
  }

  // Trigger Violentmonkey's native ConfirmInstall flow when opened with `#t3-install=<bridgeScriptUrl>`.
  if (
    rawApi === undefined &&
    typeof location !== "undefined" &&
    location.pathname === "/options/index.html" &&
    location.hash.startsWith("#t3-install=")
  ) {
    let targetUrl = "";
    try {
      targetUrl = decodeURIComponent(location.hash.slice("#t3-install=".length));
    } catch {
      targetUrl = "";
    }
    if (/^http:\/\/127\.0\.0\.1:\d+\/scripts\/[a-z0-9._-]+\.user\.js$/i.test(targetUrl)) {
      const runtime = (browserApi ?? chromeApi).runtime;
      const sendInstall = () => {
        try {
          const result = runtime?.sendMessage?.({
            cmd: "ConfirmInstall",
            data: { url: targetUrl, from: targetUrl },
          });
          if (result && typeof (result as Promise<unknown>).catch === "function") {
            void (result as Promise<unknown>).catch(() => undefined);
          }
        } catch {}
      };
      if (typeof document !== "undefined" && document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", sendInstall, { once: true });
      } else {
        void Promise.resolve().then(sendInstall);
      }
    }
  }

  return true;
}
