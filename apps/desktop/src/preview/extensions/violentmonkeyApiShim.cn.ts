// oxlint-disable effecttsgo/global-fetch -- Serialized into the extension page main world outside any Effect runtime.
import type { ScriptPanelMessages } from "../../i18n/previewMessages.cn.ts";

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
  rawBridgeBaseUrl?: string,
  copy?: ScriptPanelMessages,
): boolean {
  const g = globalThis as typeof globalThis & {
    chrome?: ViolentmonkeyChromeApi;
    browser?: ViolentmonkeyChromeApi;
    __T3_CN_BRIDGE_URL__?: string;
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

  if (
    rawApi == null &&
    typeof location !== "undefined" &&
    location.pathname === "/options/index.html"
  ) {
    const runtime = (browserApi ?? chromeApi).runtime;
    const sendRuntimeMessage = (message: unknown): Promise<unknown> => {
      try {
        const res = runtime?.sendMessage?.(message);
        return Promise.resolve(res);
      } catch {
        return Promise.resolve(null);
      }
    };

    if (location.hash.startsWith("#t3-install=")) {
      let targetUrl = "";
      try {
        targetUrl = decodeURIComponent(location.hash.slice("#t3-install=".length));
      } catch {
        targetUrl = "";
      }
      if (/^http:\/\/127\.0\.0\.1:\d+\/scripts\/[a-z0-9._-]+\.user\.js$/i.test(targetUrl)) {
        const sendInstall = () => {
          void sendRuntimeMessage({
            cmd: "ConfirmInstall",
            data: { url: targetUrl, from: targetUrl },
          }).catch(() => undefined);
        };
        if (typeof document !== "undefined" && document.readyState === "loading") {
          document.addEventListener("DOMContentLoaded", sendInstall, { once: true });
        } else {
          void Promise.resolve().then(sendInstall);
        }
      }
      return true;
    }

    const resolveBridgeUrl = (): string | null => {
      const candidate = (rawBridgeBaseUrl ?? g.__T3_CN_BRIDGE_URL__ ?? "").trim();
      return /^http:\/\/127\.0\.0\.1:\d+$/i.test(candidate) ? candidate : null;
    };

    const mountManagedScriptsPanel = () => {
      const bridgeUrl = resolveBridgeUrl();
      if (!bridgeUrl || !copy || typeof document === "undefined") return;
      if (document.getElementById("t3cn-managed-scripts-host")) return;

      const style = document.createElement("style");
      style.id = "t3cn-managed-scripts-style";
      style.textContent = [
        "#t3cn-managed-scripts-host{margin:10px 16px 6px;border:1px solid color-mix(in srgb,currentColor 16%,transparent);border-radius:8px;padding:10px 12px;font-size:13px;background:color-mix(in srgb,currentColor 3%,transparent);box-sizing:border-box;max-width:100%;overflow:hidden;}",
        "#t3cn-managed-scripts-host[data-hidden='true']{display:none;}",
        ".t3cn-ms-head{display:flex;align-items:center;gap:8px;justify-content:space-between;flex-wrap:wrap;}",
        ".t3cn-ms-title{font-weight:600;display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap;}",
        ".t3cn-ms-sub{font-size:11px;opacity:.68;font-weight:400;}",
        ".t3cn-ms-actions{display:flex;align-items:center;gap:6px;flex-shrink:0;}",
        ".t3cn-ms-btn{border:1px solid color-mix(in srgb,currentColor 22%,transparent);background:transparent;color:inherit;border-radius:5px;padding:3px 9px;font-size:12px;cursor:pointer;line-height:1.4;flex-shrink:0;white-space:nowrap;}",
        ".t3cn-ms-btn:hover{background:color-mix(in srgb,currentColor 8%,transparent);}",
        ".t3cn-ms-btn-primary{background:#2563eb;border-color:#2563eb;color:#fff;}",
        ".t3cn-ms-btn-primary:hover{background:#1d4ed8;}",
        ".t3cn-ms-list{margin-top:8px;display:grid;grid-template-columns:minmax(0,1fr);gap:6px;}",
        ".t3cn-ms-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 9px;border-radius:6px;border:1px solid color-mix(in srgb,currentColor 11%,transparent);background:color-mix(in srgb,currentColor 2%,transparent);min-width:0;max-width:100%;box-sizing:border-box;}",
        ".t3cn-ms-meta{min-width:0;flex:1;overflow:hidden;}",
        ".t3cn-ms-name{font-weight:600;display:flex;align-items:center;gap:6px;flex-wrap:wrap;}",
        ".t3cn-ms-ver{font-size:11px;opacity:.7;font-family:ui-monospace,monospace;}",
        ".t3cn-ms-badge{font-size:11px;padding:1px 6px;border-radius:999px;border:1px solid color-mix(in srgb,currentColor 18%,transparent);}",
        ".t3cn-ms-badge-ok{color:#16a34a;border-color:color-mix(in srgb,#16a34a 40%,transparent);}",
        ".t3cn-ms-badge-up{color:#d97706;border-color:color-mix(in srgb,#d97706 45%,transparent);}",
        ".t3cn-ms-desc{font-size:12px;opacity:.75;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}",
        ".t3cn-ms-empty{font-size:12px;opacity:.68;margin-top:6px;}",
      ].join("");
      document.head?.appendChild(style);

      const host = document.createElement("section");
      host.id = "t3cn-managed-scripts-host";
      host.setAttribute("aria-label", copy.label);

      const head = document.createElement("div");
      head.className = "t3cn-ms-head";
      const title = document.createElement("div");
      title.className = "t3cn-ms-title";
      const titleLabel = document.createElement("span");
      titleLabel.textContent = copy.title;
      const subLabel = document.createElement("span");
      subLabel.className = "t3cn-ms-sub";
      subLabel.textContent = copy.source;
      title.append(titleLabel, subLabel);

      const actions = document.createElement("div");
      actions.className = "t3cn-ms-actions";
      const refreshBtn = document.createElement("button");
      refreshBtn.type = "button";
      refreshBtn.className = "t3cn-ms-btn";
      refreshBtn.textContent = copy.refresh;
      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "t3cn-ms-btn";
      toggleBtn.textContent = copy.collapse;
      actions.append(refreshBtn, toggleBtn);
      head.append(title, actions);

      const listEl = document.createElement("div");
      listEl.className = "t3cn-ms-list";
      host.append(head, listEl);

      let collapsed = false;
      toggleBtn.addEventListener("click", () => {
        collapsed = !collapsed;
        listEl.style.display = collapsed ? "none" : "grid";
        toggleBtn.textContent = collapsed ? copy.expand : copy.collapse;
      });

      const isScriptsTabActive = () => {
        const hash = location.hash || "";
        return hash === "" || hash === "#scripts" || hash.startsWith("#scripts/");
      };

      const syncVisibility = () => {
        host.setAttribute("data-hidden", isScriptsTabActive() ? "false" : "true");
      };

      const attachToDashboard = () => {
        if (host.isConnected) return;
        const container =
          document.querySelector(".tab-installed") ??
          document.querySelector(".page-options main") ??
          document.querySelector("main") ??
          document.body;
        if (!container) return;
        const headerBar = container.querySelector("header");
        if (headerBar && headerBar.parentElement === container) {
          headerBar.insertAdjacentElement("afterend", host);
        } else {
          container.prepend(host);
        }
      };

      interface ManagedScriptItem {
        readonly id: string;
        readonly fileName: string;
        readonly name: string;
        readonly version: string | null;
        readonly description: string | null;
        readonly url: string;
      }

      const renderScripts = async () => {
        attachToDashboard();
        syncVisibility();
        try {
          const [scriptsRes, vmData] = await Promise.all([
            fetch(`${bridgeUrl}/v1/scripts`).then((r) => (r.ok ? r.json() : null)),
            sendRuntimeMessage({ cmd: "GetData", data: { sizes: false } }),
          ]);
          const items: ReadonlyArray<ManagedScriptItem> = Array.isArray(scriptsRes?.scripts)
            ? (scriptsRes.scripts as ReadonlyArray<ManagedScriptItem>)
            : [];
          const installedByName = new Map<string, string | null>();
          const vmScripts = (
            vmData as {
              readonly scripts?: ReadonlyArray<{
                readonly meta?: { readonly name?: string; readonly version?: string };
              }>;
            } | null
          )?.scripts;
          if (Array.isArray(vmScripts)) {
            for (const entry of vmScripts) {
              const name = entry?.meta?.name?.trim();
              if (name) installedByName.set(name, entry?.meta?.version?.trim() ?? null);
            }
          }

          listEl.replaceChildren();
          if (items.length === 0) {
            const empty = document.createElement("div");
            empty.className = "t3cn-ms-empty";
            empty.textContent = copy.empty;
            listEl.appendChild(empty);
            return;
          }

          for (const item of items) {
            const row = document.createElement("div");
            row.className = "t3cn-ms-row";
            row.setAttribute("data-t3cn-managed-script", item.id);

            const meta = document.createElement("div");
            meta.className = "t3cn-ms-meta";
            const nameLine = document.createElement("div");
            nameLine.className = "t3cn-ms-name";
            const nameSpan = document.createElement("span");
            nameSpan.textContent = item.name;
            nameLine.appendChild(nameSpan);
            if (item.version) {
              const verSpan = document.createElement("span");
              verSpan.className = "t3cn-ms-ver";
              verSpan.textContent = `v${item.version}`;
              nameLine.appendChild(verSpan);
            }

            const installedVer = installedByName.has(item.name)
              ? installedByName.get(item.name)
              : undefined;
            const isInstalled = installedVer !== undefined;
            const hasUpdate = isInstalled && item.version !== null && installedVer !== item.version;

            if (isInstalled) {
              const badge = document.createElement("span");
              badge.className = hasUpdate
                ? "t3cn-ms-badge t3cn-ms-badge-up"
                : "t3cn-ms-badge t3cn-ms-badge-ok";
              badge.textContent = hasUpdate
                ? installedVer
                  ? copy.updateAvailable.replace("{version}", () => installedVer)
                  : copy.updateAvailableUnknown
                : copy.installed;
              nameLine.appendChild(badge);
            }
            meta.appendChild(nameLine);

            if (item.description) {
              const desc = document.createElement("div");
              desc.className = "t3cn-ms-desc";
              desc.textContent = item.description;
              desc.title = item.description;
              meta.appendChild(desc);
            }

            const btn = document.createElement("button");
            btn.type = "button";
            btn.className =
              !isInstalled || hasUpdate ? "t3cn-ms-btn t3cn-ms-btn-primary" : "t3cn-ms-btn";
            btn.setAttribute("data-t3cn-install-script", item.id);
            btn.textContent = !isInstalled
              ? copy.install
              : hasUpdate
                ? copy.update
                : copy.reinstall;
            btn.addEventListener("click", () => {
              void sendRuntimeMessage({
                cmd: "ConfirmInstall",
                data: { url: item.url, from: item.url },
              }).catch(() => undefined);
            });

            row.append(meta, btn);
            listEl.appendChild(row);
          }
        } catch {
          listEl.replaceChildren();
          const err = document.createElement("div");
          err.className = "t3cn-ms-empty";
          err.textContent = copy.loadFailed;
          listEl.appendChild(err);
        }
      };

      refreshBtn.addEventListener("click", () => {
        void renderScripts();
      });
      window.addEventListener("hashchange", syncVisibility);

      const observer = new MutationObserver(() => {
        if (!host.isConnected && document.querySelector(".tab-installed")) {
          attachToDashboard();
        }
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
      void renderScripts();
    };

    if (typeof document !== "undefined" && document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", mountManagedScriptsPanel, { once: true });
    } else {
      void Promise.resolve().then(mountManagedScriptsPanel);
    }
  }

  return true;
}
