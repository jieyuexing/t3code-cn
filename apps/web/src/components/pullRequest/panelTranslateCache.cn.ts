import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { LRUCache } from "~/lib/lruCache";

export const PANEL_TRANSLATE_CACHE_MAX_ENTRIES = 120;
export const PANEL_TRANSLATE_CACHE_MAX_BYTES = 2 * 1024 * 1024;
export const DEFAULT_PANEL_TARGET_LANG = "zh-CN";

export interface PanelTranslateResult {
  readonly title?: string;
  readonly body: string;
  readonly viaCli: boolean;
  readonly truncated: boolean;
}

export type PanelTranslateOutcome =
  | { readonly ok: true; readonly result: PanelTranslateResult }
  | { readonly ok: false; readonly aborted: true }
  | { readonly ok: false; readonly aborted: false; readonly message: string };

function fnv1a32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function computeTranslateCacheKey(input: {
  readonly targetLang?: string | undefined;
  readonly title?: string | null | undefined;
  readonly body: string;
}): string {
  const targetLang = input.targetLang?.trim() || DEFAULT_PANEL_TARGET_LANG;
  const raw = `${targetLang}\0${input.title ?? ""}\0${input.body}`;
  const h1 = fnv1a32(raw, 0x811c9dc5).toString(16).padStart(8, "0");
  const h2 = fnv1a32(raw, 0x243f6a88).toString(16).padStart(8, "0");
  return `${h1}:${h2}:${raw.length}`;
}

function estimateTranslateResultBytes(result: PanelTranslateResult): number {
  return 64 + ((result.title?.length ?? 0) + result.body.length) * 2;
}

interface InFlightEntry {
  readonly controller: AbortController;
  readonly subscribers: Set<symbol>;
  readonly promise: Promise<PanelTranslateOutcome>;
}

export interface PanelTranslateCoordinator {
  readonly getCached: (key: string) => PanelTranslateResult | null;
  readonly isPending: (key: string) => boolean;
  readonly request: (input: {
    readonly key: string;
    readonly execute: (signal: AbortSignal) => Promise<PanelTranslateOutcome>;
    readonly signal?: AbortSignal;
  }) => Promise<PanelTranslateOutcome>;
  readonly clear: () => void;
}

export function createPanelTranslateCoordinator(): PanelTranslateCoordinator {
  const cache = new LRUCache<PanelTranslateResult>(
    PANEL_TRANSLATE_CACHE_MAX_ENTRIES,
    PANEL_TRANSLATE_CACHE_MAX_BYTES,
  );
  const inFlight = new Map<string, InFlightEntry>();

  const getCached = (key: string): PanelTranslateResult | null => cache.get(key);

  const isPending = (key: string): boolean => inFlight.has(key);

  const request: PanelTranslateCoordinator["request"] = ({ key, execute, signal }) => {
    const cached = cache.get(key);
    if (cached !== null) {
      return Promise.resolve({ ok: true, result: cached });
    }
    if (signal?.aborted) {
      return Promise.resolve({ ok: false, aborted: true });
    }

    let entry = inFlight.get(key);
    if (entry === undefined) {
      const controller = new AbortController();
      const subscribers = new Set<symbol>();
      const promise = execute(controller.signal)
        .then((outcome) => {
          if (inFlight.get(key)?.controller === controller) {
            inFlight.delete(key);
          }
          if (outcome.ok) {
            const bytes = estimateTranslateResultBytes(outcome.result);
            if (bytes <= PANEL_TRANSLATE_CACHE_MAX_BYTES) {
              cache.set(key, outcome.result, bytes);
            }
          }
          return outcome;
        })
        .catch((error: unknown) => {
          if (inFlight.get(key)?.controller === controller) {
            inFlight.delete(key);
          }
          if (controller.signal.aborted) {
            return { ok: false, aborted: true } satisfies PanelTranslateOutcome;
          }
          return {
            ok: false,
            aborted: false,
            message:
              error instanceof Error ? error.message : m(msg("Translation failed. Try again.")),
          } satisfies PanelTranslateOutcome;
        });
      entry = { controller, subscribers, promise };
      inFlight.set(key, entry);
    }

    const token = Symbol();
    const activeEntry = entry;
    activeEntry.subscribers.add(token);

    if (signal === undefined) {
      return activeEntry.promise.finally(() => {
        activeEntry.subscribers.delete(token);
      });
    }

    return new Promise<PanelTranslateOutcome>((resolve) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        activeEntry.subscribers.delete(token);
        if (activeEntry.subscribers.size === 0 && inFlight.get(key) === activeEntry) {
          inFlight.delete(key);
          activeEntry.controller.abort();
        }
        resolve({ ok: false, aborted: true });
      };

      signal.addEventListener("abort", onAbort, { once: true });
      void activeEntry.promise.then((outcome) => {
        signal.removeEventListener("abort", onAbort);
        if (settled) return;
        settled = true;
        activeEntry.subscribers.delete(token);
        resolve(outcome);
      });
    });
  };

  const clear = () => {
    for (const entry of inFlight.values()) {
      entry.controller.abort();
    }
    inFlight.clear();
    cache.clear();
  };

  return { getCached, isPending, request, clear };
}

export const panelTranslateCoordinator = createPanelTranslateCoordinator();
