import { useSyncExternalStore } from "react";

const STORAGE_KEY = "t3code-cn:browser-vertical-tabs-collapsed:v1";

/** Failure criterion (fork-notes): if nobody uses the bar, flip this to collapsed by default. */
const DEFAULT_COLLAPSED = false;

const listeners = new Set<() => void>();

export function getBrowserVerticalTabsCollapsed(): boolean {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored === null ? DEFAULT_COLLAPSED : stored === "true";
  } catch {
    return DEFAULT_COLLAPSED;
  }
}

export function setBrowserVerticalTabsCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(collapsed));
  } catch {
    return;
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useBrowserVerticalTabsCollapsed(): boolean {
  return useSyncExternalStore(subscribe, getBrowserVerticalTabsCollapsed, () => DEFAULT_COLLAPSED);
}
