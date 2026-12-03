import { describe, expect, it, vi } from "vite-plus/test";

import {
  computeTranslateCacheKey,
  createPanelTranslateCoordinator,
  PANEL_TRANSLATE_CACHE_MAX_BYTES,
  PANEL_TRANSLATE_CACHE_MAX_ENTRIES,
  type PanelTranslateOutcome,
  type PanelTranslateResult,
} from "./panelTranslateCache.cn";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("panelTranslateCache", () => {
  it("computes deterministic content-hash keys across targetLang, title, and body", () => {
    const k1 = computeTranslateCacheKey({ targetLang: "zh-CN", title: "Fix", body: "Body" });
    const k2 = computeTranslateCacheKey({ targetLang: "zh-CN", title: "Fix", body: "Body" });
    const k3 = computeTranslateCacheKey({ targetLang: "zh-CN", title: "Fix", body: "Body2" });
    const k4 = computeTranslateCacheKey({ targetLang: "en", title: "Fix", body: "Body" });
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k1).not.toBe(k4);
  });

  it("evicts least recently used entries above 120 items and skips entries over 2 MB", async () => {
    const coordinator = createPanelTranslateCoordinator();

    for (let i = 0; i < PANEL_TRANSLATE_CACHE_MAX_ENTRIES + 5; i += 1) {
      const key = `k-${i}`;
      await coordinator.request({
        key,
        execute: async () => ({
          ok: true,
          result: { body: `v-${i}`, viaCli: false, truncated: false },
        }),
      });
    }

    expect(coordinator.getCached("k-0")).toBeNull();
    expect(coordinator.getCached("k-4")).toBeNull();
    expect(coordinator.getCached(`k-${PANEL_TRANSLATE_CACHE_MAX_ENTRIES + 4}`)).not.toBeNull();

    const oversized: PanelTranslateResult = {
      body: "x".repeat(PANEL_TRANSLATE_CACHE_MAX_BYTES),
      viaCli: false,
      truncated: false,
    };
    await coordinator.request({
      key: "huge",
      execute: async () => ({ ok: true, result: oversized }),
    });
    expect(coordinator.getCached("huge")).toBeNull();
  });

  it("deduplicates concurrent requests for the same key and aborts only when all subscribers cancel", async () => {
    const coordinator = createPanelTranslateCoordinator();
    const pending = deferred<PanelTranslateOutcome>();
    const abortSignals: Array<AbortSignal> = [];
    const execute = vi.fn((signal: AbortSignal) => {
      abortSignals.push(signal);
      return pending.promise;
    });

    const c1 = new AbortController();
    const c2 = new AbortController();
    const p1 = coordinator.request({ key: "same", execute, signal: c1.signal });
    const p2 = coordinator.request({ key: "same", execute, signal: c2.signal });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(coordinator.isPending("same")).toBe(true);

    // Cancelling the first subscriber keeps the shared request alive for the second.
    c1.abort();
    expect(await p1).toEqual({ ok: false, aborted: true });
    expect(abortSignals[0]?.aborted).toBe(false);
    expect(coordinator.isPending("same")).toBe(true);

    // Cancelling the last subscriber immediately aborts the underlying controller and clears state.
    c2.abort();
    expect(await p2).toEqual({ ok: false, aborted: true });
    expect(abortSignals[0]?.aborted).toBe(true);
    expect(coordinator.isPending("same")).toBe(false);

    // Unblock deferred promise so nothing hangs.
    pending.resolve({ ok: false, aborted: true });
  });
});
