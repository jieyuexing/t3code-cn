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
  };
  extension?: {
    isAllowedFileSchemeAccess?: (callback: (allowed: boolean) => void) => void;
  };
  windows?: Record<string, unknown>;
  browserAction?: Record<string, unknown>;
  contextMenus?: Record<string, unknown>;
  commands?: Record<string, unknown>;
  notifications?: Record<string, unknown>;
}

export const VIOLENTMONKEY_HOMEPAGE = "https://violentmonkey.github.io/";

/**
 * Self-contained installer so `contextBridge.executeInMainWorld` can serialize and run it in
 * context-isolated extension frames (e.g., `<webview>` loading Violentmonkey's options/confirm UI).
 */
export function installViolentmonkeyApiShim(rawApi?: ViolentmonkeyChromeApi): boolean {
  const api =
    rawApi ?? (globalThis as typeof globalThis & { chrome?: ViolentmonkeyChromeApi }).chrome;
  const homepage = "https://violentmonkey.github.io/";
  if (!api?.runtime?.id) return false;
  try {
    if (api.runtime.getManifest?.().homepage_url !== homepage) return false;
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

  const emptyEvent: ChromeEventStub = {
    addListener: () => undefined,
    removeListener: () => undefined,
    hasListener: () => false,
    hasListeners: () => false,
  };
  const complete = (...args: ReadonlyArray<unknown>): void => {
    findCallback(args)?.();
  };

  api.windows ??= {
    WINDOW_ID_NONE: -1,
    WINDOW_ID_CURRENT: -2,
    get: (...args: ReadonlyArray<unknown>) => {
      findCallback(args)?.({ id: 1, focused: true, type: "normal" });
    },
    getAll: (...args: ReadonlyArray<unknown>) => {
      findCallback(args)?.([]);
    },
    getCurrent: (...args: ReadonlyArray<unknown>) => {
      findCallback(args)?.({ id: 1, focused: true, type: "normal" });
    },
    getLastFocused: (...args: ReadonlyArray<unknown>) => {
      findCallback(args)?.({ id: 1, focused: true, type: "normal" });
    },
    update: (...args: ReadonlyArray<unknown>) => {
      findCallback(args)?.({ id: 1, focused: true, type: "normal" });
    },
    onCreated: emptyEvent,
    onRemoved: emptyEvent,
    onFocusChanged: emptyEvent,
  };
  if (api.extension) {
    api.extension.isAllowedFileSchemeAccess ??= (callback) => {
      callback(false);
    };
  }
  api.browserAction ??= {
    onClicked: emptyEvent,
    setIcon: complete,
    setBadgeText: complete,
    setBadgeBackgroundColor: complete,
    setBadgeTextColor: complete,
    setTitle: complete,
    setPopup: complete,
    getBadgeText: (...args: ReadonlyArray<unknown>) => {
      findCallback(args)?.("");
    },
  };
  api.contextMenus ??= {
    onClicked: emptyEvent,
    create: (...args: ReadonlyArray<unknown>) => {
      complete(...args);
      const properties = args[0] as { id?: unknown } | undefined;
      return String(properties?.id ?? "");
    },
    update: complete,
    remove: complete,
    removeAll: complete,
  };
  api.commands ??= {
    onCommand: emptyEvent,
    getAll: (callback?: (commands: ReadonlyArray<unknown>) => void) => {
      callback?.([]);
    },
  };
  api.notifications ??= {
    onClicked: emptyEvent,
    onClosed: emptyEvent,
    onButtonClicked: emptyEvent,
    create: (...args: ReadonlyArray<unknown>) => {
      const id = typeof args[0] === "string" ? args[0] : "t3code-cn-notification";
      findCallback(args)?.(id);
    },
    clear: (_id: string, callback?: (cleared: boolean) => void) => {
      callback?.(true);
    },
  };
  return true;
}
