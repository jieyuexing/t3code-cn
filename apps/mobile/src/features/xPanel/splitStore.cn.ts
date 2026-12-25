import { useSyncExternalStore } from "react";

import { readStoredJson, writeStoredJson } from "./browserStorage.cn";
import { parseSplitPreference, type SplitPreference } from "./splitLayout.cn";

// 分屏状态放在组件外：工作区根屏、标签容器和链接跳转都要读或改它。
const SPLIT_FILE = "split.json";
let preference: SplitPreference | null = null;
let drawerOpen = false;
const listeners = new Set<() => void>();
const readPreference = () => (preference ??= parseSplitPreference(readStoredJson(SPLIT_FILE)));

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emit() {
  for (const listener of listeners) listener();
}

export const useSplitPreference = () => useSyncExternalStore(subscribe, readPreference);

export function saveSplitPreference(patch: Partial<SplitPreference>) {
  preference = { ...readPreference(), ...patch };
  void writeStoredJson(SPLIT_FILE, preference);
  emit();
}

/** 有链接要在浏览器里打开时，整屏会话退回分屏，否则网页被会话盖着看不见。 */
export function revealSplitBrowser() {
  if (readPreference().full === "chat") saveSplitPreference({ full: null });
}

export function setSplitDrawerOpen(next: boolean) {
  if (drawerOpen === next) return;
  drawerOpen = next;
  emit();
}

/** 浏览器分屏的会话抽屉是否呼出。 */
export const useSplitDrawerOpen = () => useSyncExternalStore(subscribe, () => drawerOpen);
