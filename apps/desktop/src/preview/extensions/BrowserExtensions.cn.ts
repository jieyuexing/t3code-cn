// oxlint-disable effecttsgo/node-builtin-import -- Extension resource probing uses synchronous Node fs/path checks in the Electron main process.
import type { DesktopPreviewExtensionsCn } from "@t3tools/contracts/browserExtensions.cn";
import { normalizePreviewUrl } from "@t3tools/shared/preview";
import type { Session } from "electron";
import { app, ipcMain, powerMonitor } from "electron";
import * as Effect from "effect/Effect";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { getScriptPanelMessages } from "../../i18n/previewMessages.cn.ts";
import {
  BRIDGE_URL_ARGUMENT_PREFIX,
  BRIDGE_URL_SYNC_CHANNEL,
  SCRIPT_PANEL_MESSAGES_SYNC_CHANNEL,
} from "./ExtensionProtocol.cn.ts";
import {
  BRIDGE_TOKEN_HEADER,
  KISS_SCRIPT_ROUTE,
  SCRIPTS_ROUTE_PREFIX,
  X_TRANSLATOR_SCRIPT_ROUTE,
  startBrowserTranslateBridge,
  type BrowserTranslateBridgeHandle,
  type BrowserTranslateBridgeOptions,
} from "./BrowserTranslateBridge.cn.ts";
import {
  VIOLENTMONKEY_HOMEPAGE,
  VIOLENTMONKEY_INSTALL_HASH_PREFIX,
} from "./violentmonkeyApiShim.cn.ts";

const MANAGED_VIOLENTMONKEY_VERSION = "2.50.0";
export const MANAGED_VIOLENTMONKEY_DIRECTORY = `violentmonkey-${MANAGED_VIOLENTMONKEY_VERSION}`;
export const VIOLENTMONKEY_PRELOAD_ID = "t3code-cn-violentmonkey-api-shim";
const VIOLENTMONKEY_SHIM_FILENAME = "violentmonkey-api-shim.cn.cjs";
const KISS_SCRIPT_FILENAME = "kiss-translator-haken.user.js";
const X_TRANSLATOR_SCRIPT_FILENAME = "x-native-translator.user.js";

const EXTENSION_ID_PATTERN = /^[a-p]{32}$/;

export interface BrowserExtensionsRuntimePaths {
  readonly dirname: string;
  readonly appPath: string;
  readonly resourcesPath: string;
  readonly stateDir?: string;
}

interface SessionExtensionsLike {
  readonly getAllExtensions?: () => ReadonlyArray<{
    readonly id: string;
    readonly path?: string;
    readonly manifest?: { readonly homepage_url?: unknown };
  }>;
  readonly loadExtension?: (
    path: string,
    options?: { readonly allowFileAccess: boolean },
  ) => Promise<{
    readonly id: string;
    readonly path?: string;
    readonly manifest?: { readonly homepage_url?: unknown };
  }>;
  readonly removeExtension?: (extensionId: string) => void;
}

export interface ManagedExtensionSessionLike {
  readonly isPersistent?: () => boolean;
  readonly registerPreloadScript?: (script: {
    readonly id: string;
    readonly type: "frame";
    readonly filePath: string;
  }) => string;
  readonly extensions?: SessionExtensionsLike;
}

const extensionIdBySession = new WeakMap<object, string>();
const loadPromiseBySession = new WeakMap<object, Promise<string | null>>();
const registeredShimSessions = new WeakSet<object>();
const loadedExtensionIds = new Set<string>();

let runtimePaths: BrowserExtensionsRuntimePaths | null = null;
let bridgeStartPromise: Promise<BrowserTranslateBridgeHandle | null> | null = null;
let activeBridge: BrowserTranslateBridgeHandle | null = null;
let quitHookInstalled = false;
let bridgeUrlIpcInstalled = false;

function ensureBridgeUrlIpcInstalled(): void {
  if (bridgeUrlIpcInstalled || typeof ipcMain?.on !== "function") return;
  bridgeUrlIpcInstalled = true;
  ipcMain.on(BRIDGE_URL_SYNC_CHANNEL, (event) => {
    const senderUrl = event.senderFrame?.url || event.sender.getURL();
    event.returnValue = isAllowedExtensionUrl(senderUrl) ? (activeBridge?.baseUrl ?? null) : null;
  });
  ipcMain.on(SCRIPT_PANEL_MESSAGES_SYNC_CHANNEL, (event) => {
    const senderUrl = event.senderFrame?.url || event.sender.getURL();
    event.returnValue = isAllowedExtensionUrl(senderUrl) ? getScriptPanelMessages() : null;
  });
}

export function configureRuntimePaths(paths: BrowserExtensionsRuntimePaths): void {
  runtimePaths = paths;
}

function resolveRuntimePaths(): BrowserExtensionsRuntimePaths {
  if (runtimePaths !== null) return runtimePaths;
  let appPath = "";
  try {
    appPath = typeof app?.getAppPath === "function" ? app.getAppPath() : "";
  } catch {}
  const resourcesPath = typeof process.resourcesPath === "string" ? process.resourcesPath : "";
  return {
    dirname: typeof __dirname === "string" ? __dirname : "",
    appPath,
    resourcesPath,
  };
}

export function createManagedViolentmonkeyResourceCandidates(
  paths: Pick<BrowserExtensionsRuntimePaths, "dirname" | "appPath" | "resourcesPath">,
): ReadonlyArray<string> {
  const candidates = [
    NodePath.join(
      paths.dirname,
      "../resources/browser-extensions",
      MANAGED_VIOLENTMONKEY_DIRECTORY,
    ),
    NodePath.join(
      paths.dirname,
      "../../../resources/browser-extensions",
      MANAGED_VIOLENTMONKEY_DIRECTORY,
    ),
    ...(paths.appPath
      ? [
          NodePath.join(
            paths.appPath,
            "resources/browser-extensions",
            MANAGED_VIOLENTMONKEY_DIRECTORY,
          ),
          NodePath.join(
            paths.appPath,
            "../resources/browser-extensions",
            MANAGED_VIOLENTMONKEY_DIRECTORY,
          ),
          NodePath.join(
            paths.appPath,
            "apps/desktop/resources/browser-extensions",
            MANAGED_VIOLENTMONKEY_DIRECTORY,
          ),
        ]
      : []),
    ...(paths.resourcesPath
      ? [
          NodePath.join(paths.resourcesPath, "browser-extensions", MANAGED_VIOLENTMONKEY_DIRECTORY),
          NodePath.join(
            paths.resourcesPath,
            "resources/browser-extensions",
            MANAGED_VIOLENTMONKEY_DIRECTORY,
          ),
        ]
      : []),
  ];
  return [...new Set(candidates)];
}

export function createViolentmonkeyApiShimResourceCandidates(
  paths: Pick<BrowserExtensionsRuntimePaths, "dirname" | "appPath" | "resourcesPath">,
): ReadonlyArray<string> {
  const candidates = [
    ...(paths.resourcesPath
      ? [
          NodePath.join(paths.resourcesPath, "browser-extensions", VIOLENTMONKEY_SHIM_FILENAME),
          NodePath.join(
            paths.resourcesPath,
            "resources/browser-extensions",
            VIOLENTMONKEY_SHIM_FILENAME,
          ),
        ]
      : []),
    NodePath.join(paths.dirname, VIOLENTMONKEY_SHIM_FILENAME),
    NodePath.join(paths.dirname, "../../../dist-electron", VIOLENTMONKEY_SHIM_FILENAME),
    ...(paths.appPath
      ? [
          NodePath.join(paths.appPath, "dist-electron", VIOLENTMONKEY_SHIM_FILENAME),
          NodePath.join(paths.appPath, "apps/desktop/dist-electron", VIOLENTMONKEY_SHIM_FILENAME),
        ]
      : []),
  ];
  return [...new Set(candidates)];
}

function createBundledScriptCandidates(
  paths: Pick<BrowserExtensionsRuntimePaths, "dirname" | "appPath" | "resourcesPath">,
  fileName: string,
): ReadonlyArray<string> {
  const candidates = [
    ...(paths.resourcesPath
      ? [NodePath.join(paths.resourcesPath, "browser-extensions/scripts", fileName)]
      : []),
    NodePath.join(paths.dirname, "../resources/browser-extensions/scripts", fileName),
    ...(paths.appPath
      ? [NodePath.join(paths.appPath, "resources/browser-extensions/scripts", fileName)]
      : []),
  ];
  return [...new Set(candidates)];
}

function isValidViolentmonkeyDir(dirPath: string): boolean {
  try {
    const manifestPath = NodePath.join(dirPath, "manifest.json");
    if (!NodeFS.statSync(manifestPath).isFile()) return false;
    const manifest = JSON.parse(NodeFS.readFileSync(manifestPath, "utf8")) as {
      homepage_url?: unknown;
      manifest_version?: unknown;
    };
    return manifest.homepage_url === VIOLENTMONKEY_HOMEPAGE && manifest.manifest_version === 2;
  } catch {
    return false;
  }
}

function isExistingFile(filePath: string): boolean {
  try {
    return NodeFS.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function resolveManagedViolentmonkeyDir(
  paths: Pick<
    BrowserExtensionsRuntimePaths,
    "dirname" | "appPath" | "resourcesPath"
  > = resolveRuntimePaths(),
): string | null {
  for (const candidate of createManagedViolentmonkeyResourceCandidates(paths)) {
    if (isValidViolentmonkeyDir(candidate)) return NodePath.resolve(candidate);
  }
  return null;
}

function resolveViolentmonkeyApiShimPath(
  paths: Pick<
    BrowserExtensionsRuntimePaths,
    "dirname" | "appPath" | "resourcesPath"
  > = resolveRuntimePaths(),
): string | null {
  for (const candidate of createViolentmonkeyApiShimResourceCandidates(paths)) {
    if (isExistingFile(candidate)) return NodePath.resolve(candidate);
  }
  return null;
}

function isPersistentExtensionPartition(
  partition: string,
  persistent: boolean,
  browserSession: ManagedExtensionSessionLike,
): boolean {
  if (!persistent || !partition.startsWith("persist:")) return false;
  if (typeof browserSession.isPersistent === "function" && !browserSession.isPersistent()) {
    return false;
  }
  return true;
}

export function isAllowedExtensionUrl(
  rawUrl: string,
  allowedIds: ReadonlySet<string> = loadedExtensionIds,
): boolean {
  if (allowedIds.size === 0) return false;
  const parsed = URL.parse(rawUrl.trim());
  if (parsed === null || parsed.protocol !== "chrome-extension:") return false;
  const host = parsed.hostname.toLowerCase();
  return EXTENSION_ID_PATTERN.test(host) && allowedIds.has(host);
}

/** Allows only the managed Violentmonkey extension origin; all other URLs stay under upstream normalization. */
export function normalizeDesktopPreviewUrl(
  rawUrl: string,
  allowedIds: ReadonlySet<string> = loadedExtensionIds,
): string {
  const trimmed = rawUrl.trim();
  if (isAllowedExtensionUrl(trimmed, allowedIds)) {
    return new URL(trimmed).href;
  }
  return normalizePreviewUrl(rawUrl);
}

export function shouldBlockExtensionUrl(
  rawUrl: string | undefined,
  allowedIds: ReadonlySet<string> = loadedExtensionIds,
): boolean {
  if (!rawUrl) return false;
  const parsed = URL.parse(rawUrl.trim());
  if (parsed === null || parsed.protocol !== "chrome-extension:") return false;
  return !isAllowedExtensionUrl(rawUrl, allowedIds);
}

export function getLoadedExtensionId(browserSession: object): string | null {
  return extensionIdBySession.get(browserSession) ?? null;
}

export function registerLoadedExtensionForSession(
  browserSession: object,
  extensionId: string,
): void {
  const normalized = extensionId.toLowerCase();
  if (!EXTENSION_ID_PATTERN.test(normalized)) return;
  extensionIdBySession.set(browserSession, normalized);
  loadedExtensionIds.add(normalized);
}

export function resetExtensionStateForTesting(): void {
  loadedExtensionIds.clear();
  runtimePaths = null;
  bridgeStartPromise = null;
  activeBridge = null;
}

export interface EnsureSessionViolentmonkeyOptions {
  readonly browserSession: ManagedExtensionSessionLike;
  readonly partition: string;
  readonly persistent: boolean;
  readonly extensionDir?: string | null;
  readonly shimPath?: string | null;
}

export function ensureSessionViolentmonkeyLoaded(
  options: EnsureSessionViolentmonkeyOptions,
): Promise<string | null> {
  const { browserSession, partition, persistent } = options;
  if (!isPersistentExtensionPartition(partition, persistent, browserSession)) {
    return Promise.resolve(null);
  }
  const existingPromise = loadPromiseBySession.get(browserSession);
  if (existingPromise !== undefined) return existingPromise;

  const loadPromise = (async (): Promise<string | null> => {
    const extensions = browserSession.extensions;
    if (typeof extensions?.loadExtension !== "function") {
      return null;
    }

    const shimPath =
      options.shimPath !== undefined ? options.shimPath : resolveViolentmonkeyApiShimPath();
    if (
      shimPath !== null &&
      !registeredShimSessions.has(browserSession) &&
      typeof browserSession.registerPreloadScript === "function"
    ) {
      try {
        browserSession.registerPreloadScript({
          id: VIOLENTMONKEY_PRELOAD_ID,
          type: "frame",
          filePath: shimPath,
        });
        registeredShimSessions.add(browserSession);
      } catch {
        // Missing or duplicate preload registration must not abort preview session setup.
      }
    }

    const existing = extensions
      .getAllExtensions?.()
      .find((ext) => ext.manifest?.homepage_url === VIOLENTMONKEY_HOMEPAGE);
    if (existing) {
      registerLoadedExtensionForSession(browserSession, existing.id);
      return existing.id;
    }

    const extensionDir =
      options.extensionDir !== undefined ? options.extensionDir : resolveManagedViolentmonkeyDir();
    if (extensionDir === null) return null;

    try {
      const loaded = await extensions.loadExtension(extensionDir, { allowFileAccess: false });
      if (loaded.manifest?.homepage_url !== VIOLENTMONKEY_HOMEPAGE) {
        extensions.removeExtension?.(loaded.id);
        return null;
      }
      registerLoadedExtensionForSession(browserSession, loaded.id);
      return loaded.id;
    } catch {
      return null;
    }
  })();

  loadPromiseBySession.set(browserSession, loadPromise);
  return loadPromise;
}

function ensureTranslateBridgeStarted(
  options?: BrowserTranslateBridgeOptions,
): Promise<BrowserTranslateBridgeHandle | null> {
  ensureBridgeUrlIpcInstalled();
  if (activeBridge !== null) return Promise.resolve(activeBridge);
  if (bridgeStartPromise !== null) return bridgeStartPromise;
  const paths = resolveRuntimePaths();
  bridgeStartPromise = startBrowserTranslateBridge({
    ...(paths.stateDir ? { stateDir: paths.stateDir } : {}),
    bundledScriptCandidates: createBundledScriptCandidates(paths, KISS_SCRIPT_FILENAME),
    bundledXTranslatorScriptCandidates: createBundledScriptCandidates(
      paths,
      X_TRANSLATOR_SCRIPT_FILENAME,
    ),
    isOnBatteryPower: () => powerMonitor?.isOnBatteryPower?.() ?? false,
    ...options,
  })
    .then((handle) => {
      activeBridge = handle;
      if (!quitHookInstalled && typeof app?.once === "function") {
        quitHookInstalled = true;
        app.once("will-quit", () => {
          void shutdownTranslateBridge();
        });
      }
      return handle;
    })
    .catch(() => {
      bridgeStartPromise = null;
      return null;
    });
  return bridgeStartPromise;
}

async function shutdownTranslateBridge(): Promise<void> {
  const handle = activeBridge;
  activeBridge = null;
  bridgeStartPromise = null;
  if (handle) await handle.close();
}

function getBridgeBaseUrl(): string | null {
  return activeBridge?.baseUrl ?? null;
}

export function bridgePreloadAdditionalArgument(partition: string): string | null {
  if (!partition.startsWith("persist:")) return null;
  const baseUrl = getBridgeBaseUrl();
  return baseUrl ? `${BRIDGE_URL_ARGUMENT_PREFIX}${baseUrl}` : null;
}

const withoutHeader = (
  headers: Record<string, string>,
  lowerName: string,
): Record<string, string> =>
  Object.fromEntries(Object.entries(headers).filter(([key]) => key.toLowerCase() !== lowerName));

export interface BridgeHeaderRequestDetails {
  readonly url: string;
  readonly resourceType?: string | undefined;
  /** Electron 44+ exposes `initiatorOrigin` on WebRequest details; `initiator` kept for tests/compat. */
  readonly initiatorOrigin?: string | undefined;
  readonly initiator?: string | undefined;
}

/**
 * Injects `x-t3-bridge-token` only for requests targeting the loopback bridge from the session's
 * loaded Violentmonkey extension (or a browser-initiated mainFrame load of the managed userscript).
 */
export function decorateBridgeRequestHeaders(
  browserSession: object,
  details: BridgeHeaderRequestDetails,
  requestHeaders: Record<string, string>,
  bridgeOverride?: Pick<BrowserTranslateBridgeHandle, "baseUrl" | "token"> | null,
  extensionIdOverride?: string | null,
): Record<string, string> {
  const bridge = bridgeOverride !== undefined ? bridgeOverride : activeBridge;
  if (bridge === null) return requestHeaders;

  const parsedUrl = URL.parse(details.url);
  if (parsedUrl === null || parsedUrl.origin !== bridge.baseUrl) {
    return requestHeaders;
  }

  const sanitized = withoutHeader(requestHeaders, BRIDGE_TOKEN_HEADER);
  const vmExtensionId =
    extensionIdOverride !== undefined ? extensionIdOverride : getLoadedExtensionId(browserSession);
  if (vmExtensionId === null) {
    return sanitized;
  }

  const initiator = details.initiatorOrigin ?? details.initiator;
  const expectedOrigin = `chrome-extension://${vmExtensionId}`;
  const isFromViolentmonkey = initiator === expectedOrigin;
  const isBrowserScriptInstallNavigation =
    details.resourceType === "mainFrame" &&
    initiator === undefined &&
    parsedUrl.pathname.startsWith(SCRIPTS_ROUTE_PREFIX) &&
    /^[a-z0-9._-]+\.user\.js$/i.test(parsedUrl.pathname.slice(SCRIPTS_ROUTE_PREFIX.length));

  if (isFromViolentmonkey || isBrowserScriptInstallNavigation) {
    return {
      ...sanitized,
      [BRIDGE_TOKEN_HEADER]: bridge.token,
    };
  }
  return sanitized;
}

export function attachToSession(
  browserSession: Session,
  partition: string,
  persistent: boolean,
): Effect.Effect<void> {
  if (!isPersistentExtensionPartition(partition, persistent, browserSession)) {
    return Effect.void;
  }
  return Effect.promise(async () => {
    const hasExtensionApi =
      typeof (browserSession as unknown as ManagedExtensionSessionLike).extensions
        ?.loadExtension === "function";
    if (!hasExtensionApi) return;
    await Promise.all([
      ensureTranslateBridgeStarted(),
      ensureSessionViolentmonkeyLoaded({ browserSession, partition, persistent }),
    ]);
  }).pipe(Effect.ignore);
}

export function getWebviewConfigExtras(
  browserSession: object,
  persistent: boolean,
): DesktopPreviewExtensionsCn {
  if (!persistent) {
    return {
      supported: false,
      violentmonkeyId: null,
      dashboardUrl: null,
      bridgeBaseUrl: null,
      kissScriptUrl: null,
      xTranslatorScriptUrl: null,
    };
  }
  const vmId = getLoadedExtensionId(browserSession);
  const bridgeBaseUrl = activeBridge?.baseUrl ?? null;
  const dashboardUrl = vmId ? `chrome-extension://${vmId}/options/index.html` : null;
  const toInstallUrl = (route: string) =>
    dashboardUrl && bridgeBaseUrl
      ? `${dashboardUrl}${VIOLENTMONKEY_INSTALL_HASH_PREFIX}${encodeURIComponent(`${bridgeBaseUrl}${route}`)}`
      : null;
  const hasScript = activeBridge?.resolveKissScriptPath() !== null;
  const hasXScript = activeBridge?.resolveXTranslatorScriptPath() !== null;
  return {
    supported: true,
    violentmonkeyId: vmId,
    dashboardUrl,
    bridgeBaseUrl,
    kissScriptUrl: hasScript ? toInstallUrl(KISS_SCRIPT_ROUTE) : null,
    xTranslatorScriptUrl: hasXScript ? toInstallUrl(X_TRANSLATOR_SCRIPT_ROUTE) : null,
  };
}
