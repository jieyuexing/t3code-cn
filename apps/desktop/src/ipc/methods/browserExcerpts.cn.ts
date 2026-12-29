import {
  BROWSER_EXCERPT_MAX_TEXT,
  BROWSER_EXCERPT_MAX_TITLE,
  BrowserExcerptCancelInputSchema,
  BrowserExcerptGuestSchema,
  BrowserExcerptListResultSchema,
  BrowserExcerptPrepareResultSchema,
  BrowserExcerptRangeSchema,
  BrowserExcerptReadInputSchema,
  BrowserExcerptReadResultSchema,
  BrowserExcerptSaveInputSchema,
  BrowserExcerptSaveResultSchema,
  type BrowserExcerptGuest,
  type BrowserExcerptPrepareResult,
  type BrowserExcerptSaveInput,
  type BrowserExcerptSaveResult,
} from "@t3tools/contracts/browserExcerpts.cn";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { makeBrowserExcerptService } from "../../haken/browserExcerpts.cn.ts";
import { BROWSER_EXCERPT_SELECTION_SCRIPT } from "../../preview/browserExcerptSelection.cn.ts";
import { safeBrowserExcerptSource } from "../../preview/browserExcerptSource.cn.ts";
import {
  createBrowserCompanyPatternsLoader,
  studySiteBlock,
} from "../../preview/extensions/BrowserTranslateBridge.cn.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

const ISOLATED_WORLD_ID = 1003;
const SELECTION_TIMEOUT_MS = 3_000;
const CONFIRMATION_TIMEOUT_MS = 60_000;
const unavailable = { ok: false, code: "unavailable_page" } as const;
const pageChanged = { ok: false, code: "page_changed" } as const;
const expired = { ok: false, code: "selection_expired" } as const;
const blocked = { ok: false, code: "blocked_site" } as const;
const unsupported = { ok: false, code: "unsupported_platform" } as const;

type SelectionGuest = Pick<
  Electron.WebContents,
  | "isDestroyed"
  | "getType"
  | "getURL"
  | "getTitle"
  | "isLoadingMainFrame"
  | "executeJavaScriptInIsolatedWorld"
> & {
  readonly hostWebContents: { readonly id: number } | null;
  readonly session: Pick<Electron.Session, "isPersistent">;
  on(event: "did-start-navigation", callback: (details?: { isMainFrame?: boolean }) => void): void;
  removeListener(
    event: "did-start-navigation",
    callback: (details?: { isMainFrame?: boolean }) => void,
  ): void;
};

type Selected = { url: URL; title: string; text: string; position: string };
type Save = ReturnType<typeof makeBrowserExcerptService>["save"];
type SiteBlock = (url: string, title: string) => boolean;

function checkGuest(
  input: BrowserExcerptGuest,
  senderId: number,
  guest: SelectionGuest,
  siteBlocked: SiteBlock,
) {
  if (
    guest.isDestroyed() ||
    guest.getType() !== "webview" ||
    guest.hostWebContents?.id !== senderId
  ) {
    return unavailable;
  }
  if (!guest.session.isPersistent()) return { ok: false, code: "incognito" } as const;
  const url = safeBrowserExcerptSource(guest.getURL());
  if (!url) return blocked;
  if (URL.parse(input.pageUrl)?.href !== url.href || guest.isLoadingMainFrame()) return pageChanged;
  const title = guest.getTitle();
  if (title.length > BROWSER_EXCERPT_MAX_TITLE) return { ok: false, code: "too_large" } as const;
  if (siteBlocked(url.href, title)) return blocked;
  return { ok: true, url, title } as const;
}

async function readSelection(
  input: BrowserExcerptGuest,
  senderId: number,
  guest: SelectionGuest,
  siteBlocked: SiteBlock,
) {
  const before = checkGuest(input, senderId, guest, siteBlocked);
  if (!before.ok) return before;

  let timer: ReturnType<typeof setTimeout> | undefined;
  let raw: unknown;
  try {
    raw = await Promise.race([
      guest.executeJavaScriptInIsolatedWorld(ISOLATED_WORLD_ID, [
        { code: BROWSER_EXCERPT_SELECTION_SCRIPT },
      ]),
      new Promise<null>((resolve) => {
        // oxlint-disable-next-line effecttsgo/global-timers -- 限制 Electron 浏览器脚本的等待时间。
        timer = setTimeout(() => resolve(null), SELECTION_TIMEOUT_MS);
      }),
    ]);
  } catch {
    return guest.isDestroyed() ? pageChanged : unavailable;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  const after = checkGuest(input, senderId, guest, siteBlocked);
  if (!after.ok) return after;
  if (after.title !== before.title || after.url.href !== before.url.href) return pageChanged;
  if (raw === null) return { ok: false, code: "timeout" } as const;
  if (typeof raw !== "object" || !("kind" in raw)) return unavailable;
  if (
    raw.kind === "no_selection" ||
    raw.kind === "protected_selection" ||
    raw.kind === "too_large"
  ) {
    return { ok: false, code: raw.kind } as const;
  }
  if (
    raw.kind !== "selection" ||
    !("url" in raw) ||
    typeof raw.url !== "string" ||
    !("text" in raw) ||
    typeof raw.text !== "string" ||
    !("position" in raw) ||
    typeof raw.position !== "string"
  ) {
    return unavailable;
  }
  if (raw.url !== before.url.href) return pageChanged;
  if (!raw.text.trim()) return { ok: false, code: "no_selection" } as const;
  if (raw.text.length > BROWSER_EXCERPT_MAX_TEXT) return { ok: false, code: "too_large" } as const;
  return {
    ok: true,
    selection: { url: before.url, title: before.title, text: raw.text, position: raw.position },
  } as const;
}

export function makeBrowserExcerptConfirmation(now = () => performance.now()) {
  const pending = new Map<
    number,
    {
      token: string;
      guest: SelectionGuest;
      target: BrowserExcerptGuest;
      selection: Selected | null;
      expires: number;
      navigated: boolean;
      confirming: boolean;
      dispose: () => void;
    }
  >();

  const cancel = (senderId: number, token: string) => {
    const current = pending.get(senderId);
    if (current?.token !== token) return;
    pending.delete(senderId);
    current.dispose();
  };

  const prepare = async (
    target: BrowserExcerptGuest,
    senderId: number,
    guest: SelectionGuest | undefined,
    siteBlocked: SiteBlock,
  ): Promise<BrowserExcerptPrepareResult> => {
    const old = pending.get(senderId);
    if (old) cancel(senderId, old.token);
    if (!guest) return unavailable;
    const ready = checkGuest(target, senderId, guest, siteBlocked);
    if (!ready.ok) return ready;

    // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- 临时令牌由 Electron 主进程产生，与 guest 回调同生命周期。
    const token = crypto.randomUUID();
    const current = {
      token,
      guest,
      target,
      selection: null as Selected | null,
      expires: now() + CONFIRMATION_TIMEOUT_MS,
      navigated: false,
      confirming: false,
      dispose: () => {
        clearTimeout(timer);
        guest.removeListener("did-start-navigation", didNavigate);
      },
    };
    const didNavigate = (details?: { isMainFrame?: boolean }) => {
      if (details?.isMainFrame === false) return;
      current.navigated = true;
      current.selection = null;
    };
    // oxlint-disable-next-line effecttsgo/global-timers -- 限时清理未提交的选区和导航监听。
    const timer = setTimeout(() => cancel(senderId, token), CONFIRMATION_TIMEOUT_MS);
    timer.unref();
    pending.set(senderId, current);
    guest.on("did-start-navigation", didNavigate);
    const result = await readSelection(target, senderId, guest, siteBlocked);
    if (pending.get(senderId) !== current) return expired;
    if (current.navigated) {
      cancel(senderId, token);
      return pageChanged;
    }
    if (!result.ok) {
      cancel(senderId, token);
      return result;
    }
    current.selection = result.selection;
    return {
      ok: true,
      token,
      title: result.selection.title || result.selection.url.hostname,
      url: result.selection.url.href,
      text: result.selection.text,
    };
  };

  const save = async (
    input: BrowserExcerptSaveInput,
    senderId: number,
    guest: SelectionGuest | undefined,
    siteBlocked: SiteBlock,
    write: Save,
  ): Promise<BrowserExcerptSaveResult> => {
    const current = pending.get(senderId);
    if (current?.token !== input.token || current.confirming) return expired;
    current.confirming = true;
    try {
      if (
        current.navigated ||
        !guest ||
        guest !== current.guest ||
        input.guestId !== current.target.guestId ||
        input.pageUrl !== current.target.pageUrl
      )
        return pageChanged;
      const original = current.selection;
      if (!original || now() >= current.expires) return expired;
      const observed = await readSelection(input, senderId, guest, siteBlocked);
      if (current.navigated) return pageChanged;
      if (pending.get(senderId) !== current || now() >= current.expires) return expired;
      if (!observed.ok) return observed;
      if (
        observed.selection.url.href !== original.url.href ||
        observed.selection.title !== original.title
      ) {
        return pageChanged;
      }
      if (
        observed.selection.text !== original.text ||
        observed.selection.position !== original.position
      ) {
        return { ok: false, code: "selection_changed" };
      }
      const { url, title, text } = original;
      return write({ url, title, text }, input.privacy);
    } finally {
      cancel(senderId, current.token);
    }
  };

  return { prepare, cancel, save };
}

const confirmation = makeBrowserExcerptConfirmation();

const browserSiteBlock = (stateDir: string) => {
  const loadCompanyPatterns = createBrowserCompanyPatternsLoader(stateDir);
  return (url: string, title: string) => studySiteBlock(url, title, loadCompanyPatterns()) !== null;
};

export const browserExcerptPrepare = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.BROWSER_EXCERPT_PREPARE_CHANNEL,
  payload: BrowserExcerptGuestSchema,
  result: BrowserExcerptPrepareResultSchema,
  handler: Effect.fn("desktop.ipc.browserExcerpt.prepare")(function* (input, event) {
    const { platform, stateDir } = yield* DesktopEnvironment.DesktopEnvironment;
    if (platform !== "darwin") return unsupported;
    return yield* Effect.promise(async () => {
      if (!event) return unavailable;
      const { webContents } = await import("electron");
      return confirmation.prepare(
        input,
        event.sender.id,
        webContents.fromId(input.guestId),
        browserSiteBlock(stateDir),
      );
    });
  }),
});

export const browserExcerptCancel = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.BROWSER_EXCERPT_CANCEL_CHANNEL,
  payload: BrowserExcerptCancelInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.browserExcerpt.cancel")(function* ({ token }, event) {
    if (event) yield* Effect.sync(() => confirmation.cancel(event.sender.id, token));
  }),
});

export const browserExcerptSave = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.BROWSER_EXCERPT_SAVE_CHANNEL,
  payload: BrowserExcerptSaveInputSchema,
  result: BrowserExcerptSaveResultSchema,
  handler: Effect.fn("desktop.ipc.browserExcerpt.save")(function* (input, event) {
    const { platform, stateDir } = yield* DesktopEnvironment.DesktopEnvironment;
    if (platform !== "darwin") return unsupported;
    const siteBlocked = browserSiteBlock(stateDir);
    const { save } = makeBrowserExcerptService({ siteBlocked });
    return yield* Effect.promise(async () => {
      if (!event) return unavailable;
      const { webContents } = await import("electron");
      return confirmation.save(
        input,
        event.sender.id,
        webContents.fromId(input.guestId),
        siteBlocked,
        save,
      );
    });
  }),
});

export const browserExcerptList = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.BROWSER_EXCERPT_LIST_CHANNEL,
  payload: Schema.UndefinedOr(BrowserExcerptRangeSchema),
  result: BrowserExcerptListResultSchema,
  handler: Effect.fn("desktop.ipc.browserExcerpt.list")(function* (range) {
    const { platform, stateDir } = yield* DesktopEnvironment.DesktopEnvironment;
    if (platform !== "darwin") return unsupported;
    const { list } = makeBrowserExcerptService({ siteBlocked: browserSiteBlock(stateDir) });
    return yield* Effect.promise(() => list(range));
  }),
});

export const browserExcerptReadForQuote = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.BROWSER_EXCERPT_READ_FOR_QUOTE_CHANNEL,
  payload: BrowserExcerptReadInputSchema,
  result: BrowserExcerptReadResultSchema,
  handler: Effect.fn("desktop.ipc.browserExcerpt.readForQuote")(function* (input) {
    const { platform, stateDir } = yield* DesktopEnvironment.DesktopEnvironment;
    if (platform !== "darwin") return unsupported;
    const { readForQuote } = makeBrowserExcerptService({ siteBlocked: browserSiteBlock(stateDir) });
    return yield* Effect.promise(() => readForQuote(input));
  }),
});
