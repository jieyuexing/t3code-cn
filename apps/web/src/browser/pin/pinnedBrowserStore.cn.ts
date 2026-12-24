import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { createContext, useContext } from "react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import {
  getLocalStorageItem,
  removeLocalStorageItem,
  setLocalStorageItem,
} from "~/hooks/useLocalStorage";
import { resolveStorage } from "~/lib/storage";

export const PINNED_BROWSER_STORAGE_KEY = "t3code-cn:pinned-browser:v1";
export const PINNED_BROWSER_WIDTH_STORAGE_KEY = "t3code-cn:pinned-browser-width";

// 固定时网页仍属于源会话，用户主动添加的内容进入屏幕上的聊天草稿。
export const BrowserComposerContext = createContext<ScopedThreadRef | null>(null);
export function useBrowserComposerRef(owner: ScopedThreadRef): ScopedThreadRef {
  return useContext(BrowserComposerContext) ?? owner;
}

const WidthSchema = Schema.Finite;

interface PinnedBrowserState {
  readonly sourceThreadRef: ScopedThreadRef | null;
  readonly pin: (threadRef: ScopedThreadRef) => void;
  readonly unpin: () => void;
  readonly toggle: (threadRef: ScopedThreadRef) => void;
}

export function isSamePinnedThreadRef(
  left: ScopedThreadRef | null | undefined,
  right: ScopedThreadRef | null | undefined,
): boolean {
  if (!left || !right) return false;
  return left.environmentId === right.environmentId && left.threadId === right.threadId;
}

function normalizePersistedThreadRef(raw: unknown): ScopedThreadRef | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as { readonly environmentId?: unknown; readonly threadId?: unknown };
  if (
    typeof candidate.environmentId !== "string" ||
    candidate.environmentId.length === 0 ||
    typeof candidate.threadId !== "string" ||
    candidate.threadId.length === 0
  ) {
    return null;
  }
  return scopeThreadRef(
    EnvironmentId.make(candidate.environmentId),
    ThreadId.make(candidate.threadId),
  );
}

function seedPinnedBrowserWidthFromThread(threadRef: ScopedThreadRef): void {
  if (typeof window === "undefined") return;
  try {
    const threadWidthKey = `t3code:preview-panel-width:${scopedThreadKey(threadRef)}`;
    const width = getLocalStorageItem(threadWidthKey, WidthSchema);
    if (width === null) {
      removeLocalStorageItem(PINNED_BROWSER_WIDTH_STORAGE_KEY);
    } else {
      setLocalStorageItem(PINNED_BROWSER_WIDTH_STORAGE_KEY, width, WidthSchema);
    }
  } catch {
    // 本机存储不可用时仍允许固定。
  }
}

export const usePinnedBrowserStore = create<PinnedBrowserState>()(
  persist(
    (set, get) => ({
      sourceThreadRef: null,
      pin: (threadRef) => {
        const normalized = scopeThreadRef(threadRef.environmentId, threadRef.threadId);
        seedPinnedBrowserWidthFromThread(normalized);
        set({ sourceThreadRef: normalized });
      },
      unpin: () => {
        if (get().sourceThreadRef === null) return;
        set({ sourceThreadRef: null });
      },
      toggle: (threadRef) => {
        if (isSamePinnedThreadRef(get().sourceThreadRef, threadRef)) {
          set({ sourceThreadRef: null });
        } else {
          get().pin(threadRef);
        }
      },
    }),
    {
      name: PINNED_BROWSER_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({ sourceThreadRef: state.sourceThreadRef }),
      merge: (persisted, current) => {
        const raw = persisted as { readonly sourceThreadRef?: unknown } | undefined;
        return {
          ...current,
          sourceThreadRef: normalizePersistedThreadRef(raw?.sourceThreadRef),
        };
      },
    },
  ),
);

export function readPinnedBrowserSource(): ScopedThreadRef | null {
  return usePinnedBrowserStore.getState().sourceThreadRef;
}
