import { describe, expect, it, vi } from "vite-plus/test";

import { BROWSER_EXCERPT_SELECTION_SCRIPT } from "../../preview/browserExcerptSelection.cn.ts";
import { makeBrowserExcerptConfirmation } from "./browserExcerpts.cn.ts";

const pageUrl = "https://example.com/story";
const input = { guestId: 4, pageUrl };
const selected = {
  kind: "selection",
  url: pageUrl,
  text: "Actual selected text",
  position: "doc:1:8",
};
const allowed = () => false;

function harness() {
  let clock = 0;
  const listeners = new Set<() => void>();
  const guest = {
    isDestroyed: () => false,
    getType: () => "webview" as const,
    getURL: () => pageUrl,
    getTitle: () => "Actual guest title",
    isLoadingMainFrame: () => false,
    hostWebContents: { id: 5 },
    session: { isPersistent: () => true },
    executeJavaScriptInIsolatedWorld: vi.fn<() => Promise<unknown>>(async () => selected),
    on: (_event: string, callback: () => void) => {
      listeners.add(callback);
    },
    removeListener: (_event: string, callback: () => void) => {
      listeners.delete(callback);
    },
  };
  const sink = vi.fn(async () => ({ ok: true, privacy: "local_only", status: "saved" }) as const);
  const controller = makeBrowserExcerptConfirmation(() => clock);
  const prepare = async () => {
    const result = await controller.prepare(input, 5, guest, allowed);
    if (!result.ok) throw new Error(result.code);
    return result;
  };
  const save = (token: string) =>
    controller.save({ ...input, token, privacy: "local_only" }, 5, guest, allowed, sink);
  return {
    controller,
    prepare,
    save,
    guest,
    sink,
    listeners,
    navigate: () => {
      for (const listener of listeners) listener();
    },
    expire: () => {
      clock += 60_001;
    },
  };
}

describe("browser excerpt guest verification", () => {
  it("only previews the owned persistent guest and writes exactly the confirmed selection once", async () => {
    const { controller, prepare, save, guest, sink, listeners } = harness();
    expect(await controller.prepare(input, 8, guest, allowed)).toEqual({
      ok: false,
      code: "unavailable_page",
    });
    expect(
      await controller.prepare(
        input,
        5,
        { ...guest, session: { isPersistent: () => false } },
        allowed,
      ),
    ).toEqual({ ok: false, code: "incognito" });
    expect(await controller.prepare(input, 5, guest, () => true)).toEqual({
      ok: false,
      code: "blocked_site",
    });
    expect(guest.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();

    const prepared = await prepare();
    expect(prepared).toMatchObject({
      ok: true,
      title: "Actual guest title",
      url: pageUrl,
      text: selected.text,
    });
    expect(guest.executeJavaScriptInIsolatedWorld).toHaveBeenCalledWith(1003, [
      { code: BROWSER_EXCERPT_SELECTION_SCRIPT },
    ]);
    expect(sink).not.toHaveBeenCalled();
    expect(
      await controller.save(
        { ...input, token: prepared.token, privacy: "local_only" },
        8,
        guest,
        allowed,
        sink,
      ),
    ).toEqual({ ok: false, code: "selection_expired" });
    const [first, second] = await Promise.all([save(prepared.token), save(prepared.token)]);
    expect(first).toMatchObject({ ok: true });
    expect(second).toEqual({ ok: false, code: "selection_expired" });
    expect(sink).toHaveBeenCalledExactlyOnceWith(
      { url: new URL(pageUrl), title: "Actual guest title", text: selected.text },
      "local_only",
    );
    expect(listeners.size).toBe(0);
  });

  it("rejects a mismatched URL and navigation while extracting a confirmation", async () => {
    const { controller, guest, sink, navigate } = harness();
    expect(
      await controller.prepare(
        { ...input, pageUrl: "https://example.com/elsewhere" },
        5,
        guest,
        allowed,
      ),
    ).toEqual({ ok: false, code: "page_changed" });
    guest.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce({
      ...selected,
      url: "https://example.com/forged",
    });
    expect(await controller.prepare(input, 5, guest, allowed)).toEqual({
      ok: false,
      code: "page_changed",
    });
    guest.executeJavaScriptInIsolatedWorld.mockImplementationOnce(async () => {
      navigate();
      return selected;
    });
    expect(await controller.prepare(input, 5, guest, allowed)).toEqual({
      ok: false,
      code: "page_changed",
    });
    expect(sink).not.toHaveBeenCalled();
  });

  it("rejects same-address reloads, script replacements, and changes to the selected range", async () => {
    const { guest, prepare, save, sink, navigate } = harness();
    let prepared = await prepare();
    navigate();
    guest.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce({
      ...selected,
      text: "New document, same title",
    });
    expect(await save(prepared.token)).toEqual({ ok: false, code: "page_changed" });
    guest.executeJavaScriptInIsolatedWorld.mockReset().mockResolvedValue(selected);

    prepared = await prepare();
    guest.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce({
      ...selected,
      text: "Changed on this document",
    });
    expect(await save(prepared.token)).toEqual({ ok: false, code: "selection_changed" });

    prepared = await prepare();
    guest.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce({
      ...selected,
      position: "doc:2:9",
    });
    expect(await save(prepared.token)).toEqual({ ok: false, code: "selection_changed" });

    prepared = await prepare();
    guest.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce({ kind: "no_selection" });
    expect(await save(prepared.token)).toEqual({ ok: false, code: "no_selection" });

    prepared = await prepare();
    guest.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce({ kind: "protected_selection" });
    expect(await save(prepared.token)).toEqual({ ok: false, code: "protected_selection" });
    expect(sink).not.toHaveBeenCalled();
  });

  it("discards cancelled, expired, superseded and newly restricted confirmations", async () => {
    const { controller, guest, prepare, save, sink, expire, listeners } = harness();
    let prepared = await prepare();
    controller.cancel(5, prepared.token);
    expect(await save(prepared.token)).toEqual({ ok: false, code: "selection_expired" });

    prepared = await prepare();
    expire();
    expect(await save(prepared.token)).toEqual({ ok: false, code: "selection_expired" });

    const previous = await prepare();
    prepared = await prepare();
    expect(await save(previous.token)).toEqual({ ok: false, code: "selection_expired" });
    expect(
      await controller.save(
        { ...input, token: prepared.token, privacy: "local_only" },
        5,
        guest,
        () => true,
        sink,
      ),
    ).toEqual({ ok: false, code: "blocked_site" });

    prepared = await prepare();
    guest.executeJavaScriptInIsolatedWorld.mockImplementationOnce(async () => {
      controller.cancel(5, prepared.token);
      return selected;
    });
    expect(await save(prepared.token)).toEqual({ ok: false, code: "selection_expired" });
    expect(sink).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
  });
});
