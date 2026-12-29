import type {
  BrowserExcerpt,
  BrowserExcerptErrorCode,
  BrowserExcerptGuest,
  BrowserExcerptPrepareResult,
  BrowserExcerptRange,
  BrowserExcerptReadResult,
  BrowserExcerptListResult,
  BrowserExcerptSaveInput,
  BrowserExcerptSaveResult,
  DesktopBrowserExcerptsBridge,
} from "@t3tools/contracts/browserExcerpts.cn";
import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { BookOpen, BookmarkPlus, ExternalLink, NotebookPen, Quote } from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useCompanionPage } from "~/browser/companion/useCompanionPage.cn";
import { restoreSideBySide } from "~/browser/mode/browserMode.cn";
import { isPseudoPanelRef } from "~/browser/mode/browserMode.logic.cn";
import { openUrlInPreview } from "~/browser/openFileInPreview";
import { useBrowserComposerRef } from "~/browser/pin/pinnedBrowserStore.cn";
import { useRendersServerTabNatively } from "~/browser/previewRuntime";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import { requestWorkspaceFocus } from "~/lib/workspaceFocus";
import { useThreadPreviewState } from "~/previewStateStore";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";

import { QuoteTargetDialog } from "./QuoteTargetDialog.cn";
import { deliverQuoteToThread } from "./quoteDelivery.cn";
import { findPreviewWebviewElement } from "./readPreviewPageQuote.cn";
import { normalizeQuotePageUrl, type ExtractedPageQuote } from "./types.cn";

const messages = {
  unsupported_platform: msg("Browser excerpts are available on macOS."),
  unavailable_page: msg("Open the page in the desktop browser and try again."),
  page_changed: msg("The page changed. Select the text again before saving."),
  selection_changed: msg("The selection changed. Select the text again before saving."),
  selection_expired: msg("The selection preview expired. Select the text again before saving."),
  invalid_range: msg("Choose a valid local date or minute."),
  excerpt_changed: msg("This excerpt is no longer available. Reload the history before quoting."),
  blocked_site: msg("Excerpts are disabled for this site or address."),
  incognito: msg("Excerpts are unavailable in incognito tabs."),
  no_selection: msg("Select text on the page before saving an excerpt."),
  protected_selection: msg("Text from forms or protected pages cannot be saved."),
  too_large: msg("The selection or page title is too long. Try a shorter selection."),
  missing: msg("Saving and reading excerpts are unavailable on this Mac."),
  outdated: msg("The local version does not support browser excerpts."),
  migration_required: msg("Stored data must be migrated before it can be used."),
  read_denied: msg(
    "Excerpt history is unavailable. Reading requires global and Web reading permission and an audit entry.",
  ),
  rejected: msg("Could not save this excerpt because it was rejected."),
  timeout: msg("The operation timed out. Try again."),
  output_limit: msg("The excerpt response is too large to display."),
  bad_output: msg("Could not read the excerpt response."),
  failed: msg("Could not complete the excerpt operation."),
} satisfies Record<BrowserExcerptErrorCode, string>;

type Guest = BrowserExcerptGuest;
type Prepared = Extract<BrowserExcerptPrepareResult, { ok: true }>;
type ReadableExcerpt = Extract<BrowserExcerptReadResult, { ok: true }>["excerpt"];

function localExcerptRange(date: string, minute: string): BrowserExcerptRange | null {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date)) return null;
  const start = new Date(`${date}T${minute || "00:00"}`);
  if (!Number.isFinite(start.getTime())) return null;
  if (
    minute &&
    (start.getHours() !== Number(minute.slice(0, 2)) ||
      start.getMinutes() !== Number(minute.slice(3)))
  ) {
    return null;
  }
  const end = new Date(start);
  if (minute) end.setTime(start.getTime() + 60_000);
  else end.setHours(24, 0, 0, 0);
  return { from: start.toISOString(), to: end.toISOString() };
}

type History = BrowserExcerptListResult | "loading";

export function BrowserExcerptsMenu(props: {
  readonly bridge: DesktopBrowserExcerptsBridge;
  readonly readGuest: () => Guest | null;
  readonly saveDisabled: boolean;
  readonly disabled: boolean;
  readonly onOpenSource: (url: string) => Promise<boolean>;
  readonly onQuote: (excerpt: ReadableExcerpt) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [saveGuest, setSaveGuest] = useState<Guest | null>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const prepareRequest = useRef(0);
  const prepareToken = useRef<string | null>(null);
  const [saving, setSaving] = useState(false);
  const saveInProgress = useRef(false);
  const [privacy, setPrivacy] = useState<BrowserExcerptSaveInput["privacy"]>("local_only");
  const [saveError, setSaveError] = useState<BrowserExcerptErrorCode | null>(null);
  const [history, setHistory] = useState<History | null>(null);
  const historyRequest = useRef(0);
  const [quoting, setQuoting] = useState(false);
  const quoteRequest = useRef<number | null>(null);
  const [date, setDate] = useState("");
  const [minute, setMinute] = useState("");
  const [requestedRange, setRequestedRange] = useState<BrowserExcerptRange>();

  const { bridge } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 释放切页或卸载后主进程中的临时选区。
  useEffect(
    () => () => {
      prepareRequest.current += 1;
      historyRequest.current += 1;
      const token = prepareToken.current;
      prepareToken.current = null;
      if (token) void bridge.cancel({ token }).catch(() => undefined);
    },
    [bridge],
  );

  const cancelSave = () => {
    prepareRequest.current += 1;
    const token = prepareToken.current;
    prepareToken.current = null;
    if (token) void bridge.cancel({ token }).catch(() => undefined);
    setSaveGuest(null);
    setPrepared(null);
  };

  const prepareSave = async () => {
    const guest = props.readGuest();
    if (!guest) {
      toastManager.add({ type: "info", title: resolve(messages.unavailable_page) });
      return;
    }
    const request = ++prepareRequest.current;
    setPrivacy("local_only");
    setSaveError(null);
    setPrepared(null);
    setSaveGuest(guest);
    const result = await bridge
      .prepare(guest)
      .catch((): BrowserExcerptPrepareResult => ({ ok: false, code: "failed" }));
    if (request !== prepareRequest.current) {
      if (result.ok) void bridge.cancel({ token: result.token }).catch(() => undefined);
      return;
    }
    if (!result.ok) {
      setSaveError(result.code);
      return;
    }
    prepareToken.current = result.token;
    setPrepared(result);
  };

  const submitSave = async () => {
    if (!saveGuest || !prepared || saveInProgress.current) return;
    const current = props.readGuest();
    if (current?.guestId !== saveGuest.guestId || current.pageUrl !== saveGuest.pageUrl) {
      prepareToken.current = null;
      void bridge.cancel({ token: prepared.token }).catch(() => undefined);
      setPrepared(null);
      setSaveError("page_changed");
      return;
    }
    const request = prepareRequest.current;
    saveInProgress.current = true;
    setSaving(true);
    setSaveError(null);
    const result = await bridge
      .save({ ...saveGuest, token: prepared.token, privacy })
      .catch((): BrowserExcerptSaveResult => ({ ok: false, code: "failed" }));
    saveInProgress.current = false;
    if (request !== prepareRequest.current) return;
    prepareToken.current = null;
    setPrepared(null);
    setSaving(false);
    if (!result.ok) {
      setSaveError(result.code);
      return;
    }
    setSaveGuest(null);
    toastManager.add({
      type: "success",
      title: result.status === "unchanged" ? gt`Excerpt already saved` : gt`Excerpt saved`,
      ...(result.privacy === "local_only"
        ? {
            description: gt`The excerpt text is stored locally and is unavailable in browser history.`,
          }
        : {}),
    });
  };

  const loadHistory = async (range?: BrowserExcerptRange) => {
    const request = ++historyRequest.current;
    quoteRequest.current = null;
    setQuoting(false);
    setRequestedRange(range);
    setHistory("loading");
    const result = await bridge
      .list(range)
      .catch((): BrowserExcerptListResult => ({ ok: false, code: "failed" }));
    if (request === historyRequest.current) setHistory(result);
  };
  const closeHistory = () => {
    historyRequest.current += 1;
    quoteRequest.current = null;
    setQuoting(false);
    setHistory(null);
  };

  const quoteFromHistory = async (excerpt: BrowserExcerpt) => {
    if (quoteRequest.current !== null || excerpt.text === null) return;
    const request = historyRequest.current;
    quoteRequest.current = request;
    setQuoting(true);
    const result = await bridge
      .readForQuote({ key: excerpt.key, savedAt: excerpt.savedAt })
      .catch((): BrowserExcerptReadResult => ({ ok: false, code: "failed" }));
    if (request !== historyRequest.current) return;
    quoteRequest.current = null;
    setQuoting(false);
    if (!result.ok) {
      setHistory(result);
      return;
    }
    closeHistory();
    props.onQuote(result.excerpt);
  };

  const searchHistory = () => {
    const range = localExcerptRange(date, minute);
    if (!range) {
      setHistory({ ok: false, code: "invalid_range" });
      return;
    }
    void loadHistory(range);
  };

  const openSource = async (url: string) => {
    const request = historyRequest.current;
    const opened = await props.onOpenSource(url).catch(() => false);
    if (request !== historyRequest.current) return;
    if (opened) {
      closeHistory();
    } else {
      toastManager.add({ type: "error", title: gt`Could not open the excerpt source` });
    }
  };

  if (props.disabled) return null;

  return (
    <>
      <Menu>
        <MenuTrigger
          render={
            <Button
              variant="ghost"
              size="compact"
              type="button"
              aria-label={gt`Browser excerpts`}
              title={gt`Browser excerpts`}
            />
          }
        >
          <NotebookPen />
        </MenuTrigger>
        <MenuPopup align="end" sideOffset={6}>
          <MenuItem disabled={props.saveDisabled} onClick={() => void prepareSave()}>
            <BookmarkPlus />
            <T>Save selection…</T>
          </MenuItem>
          <MenuItem onClick={() => void loadHistory(requestedRange)}>
            <BookOpen />
            <T>Saved excerpts</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
      {saveGuest ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !saving) cancelSave();
          }}
        >
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>
                <T>Save browser selection</T>
              </DialogTitle>
              <DialogDescription>
                <T>Save the selected text, page title, and web address.</T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              {prepared ? (
                <div className="mb-4 space-y-1">
                  <p className="break-words text-sm font-medium">{prepared.title}</p>
                  <p className="break-all text-xs text-muted-foreground">{prepared.url}</p>
                  <p className="max-h-44 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2.5 text-sm">
                    {prepared.text}
                  </p>
                </div>
              ) : !saveError ? (
                <p role="status" className="mb-4 text-sm text-muted-foreground">
                  <T>Reading the selection…</T>
                </p>
              ) : null}
              <fieldset disabled={saving || !prepared} className="grid gap-3 text-sm">
                <legend className="sr-only">
                  <T>Excerpt privacy</T>
                </legend>
                <label className="flex items-start gap-2">
                  <input
                    type="radio"
                    className="mt-1"
                    name="excerpt-privacy"
                    checked={privacy === "local_only"}
                    onChange={() => setPrivacy("local_only")}
                  />
                  <span>
                    <span className="block font-medium">
                      <T>Local only</T>
                    </span>
                    <span className="text-muted-foreground">
                      <T>
                        T3 cannot read the saved text back. When global and Web reading are on,
                        history shows only the title and address.
                      </T>
                    </span>
                  </span>
                </label>
                <label className="flex items-start gap-2">
                  <input
                    type="radio"
                    className="mt-1"
                    name="excerpt-privacy"
                    checked={privacy === "private"}
                    onChange={() => setPrivacy("private")}
                  />
                  <span>
                    <span className="block font-medium">
                      <T>Allow controlled reading</T>
                    </span>
                    <span className="text-muted-foreground">
                      <T>
                        When global and Web reading are enabled, the excerpt history and other
                        authorized callers can read and quote this text. Reads are recorded in the
                        audit log.
                      </T>
                    </span>
                  </span>
                </label>
              </fieldset>
              {saveError ? (
                <p className="mt-3 text-sm text-destructive" role="alert">
                  {resolve(messages[saveError])}
                </p>
              ) : null}
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" disabled={saving} onClick={cancelSave}>
                <T>Cancel</T>
              </Button>
              <Button disabled={saving || !prepared} onClick={() => void submitSave()}>
                {saving ? <T>Saving…</T> : <T>Save selection</T>}
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
      {history !== null ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) closeHistory();
          }}
        >
          <DialogPopup className="sm:max-w-xl">
            <DialogHeader>
              <DialogTitle>
                <T>Saved excerpts</T>
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <form
                className="mb-4 space-y-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  searchHistory();
                }}
              >
                <div className="flex flex-wrap items-end gap-2">
                  <label className="grid gap-1 text-xs text-muted-foreground">
                    <T>Date</T>
                    <Input
                      type="date"
                      value={date}
                      onChange={(event) => setDate(event.target.value)}
                      required
                    />
                  </label>
                  <label className="grid gap-1 text-xs text-muted-foreground">
                    <T>Time (optional)</T>
                    <Input
                      type="time"
                      value={minute}
                      onChange={(event) => setMinute(event.target.value)}
                    />
                  </label>
                  <Button variant="outline" type="submit" disabled={!date || quoting}>
                    <T>Find excerpts</T>
                  </Button>
                  {requestedRange ? (
                    <Button
                      variant="ghost"
                      type="button"
                      disabled={quoting}
                      onClick={() => {
                        setDate("");
                        setMinute("");
                        void loadHistory();
                      }}
                    >
                      <T>Show all</T>
                    </Button>
                  ) : null}
                </div>
                {requestedRange ? (
                  <p className="text-xs text-muted-foreground">
                    {gt`Local time range: ${{ from: new Date(requestedRange.from).toLocaleString() }} to ${{ to: new Date(requestedRange.to).toLocaleString() }} (end excluded)`}
                  </p>
                ) : null}
              </form>
              {history === "loading" ? (
                <p role="status" className="text-sm text-muted-foreground">
                  <T>Loading saved excerpts…</T>
                </p>
              ) : !history.ok ? (
                <p role="alert" className="text-sm">
                  {history.code === "output_limit"
                    ? requestedRange
                      ? gt`Too many excerpts in this range. Try a date with a specific time to search one minute.`
                      : gt`The full history is too large to open. Choose a date to search one day.`
                    : resolve(messages[history.code])}
                </p>
              ) : history.excerpts.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {requestedRange ? (
                    <T>No excerpts in this time range.</T>
                  ) : (
                    <T>No saved excerpts yet.</T>
                  )}
                </p>
              ) : (
                <ul className="divide-y">
                  {history.excerpts.map((excerpt) => (
                    <li key={excerpt.key} className="space-y-2 py-3 first:pt-0">
                      <div className="min-w-0 space-y-1">
                        <p className="break-words text-sm font-medium">{excerpt.title}</p>
                        <p className="break-all text-xs text-muted-foreground">{excerpt.url}</p>
                        <time
                          className="block text-xs text-muted-foreground"
                          dateTime={excerpt.savedAt}
                        >
                          {new Date(excerpt.savedAt).toLocaleString()}
                        </time>
                      </div>
                      {excerpt.text === null ? (
                        <p className="text-sm text-muted-foreground">
                          <T>Title and address only. The original text is unavailable.</T>
                        </p>
                      ) : (
                        <p className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2.5 text-sm">
                          {excerpt.text}
                        </p>
                      )}
                      <div className="flex flex-wrap gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void openSource(excerpt.url)}
                        >
                          <ExternalLink />
                          <T>Open source</T>
                        </Button>
                        {excerpt.text !== null ? (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={quoting}
                            onClick={() => void quoteFromHistory(excerpt)}
                          >
                            <Quote />
                            <T>Quote in a draft</T>
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </DialogPanel>
            <DialogFooter>
              {history !== "loading" && !history.ok && history.code !== "output_limit" ? (
                <Button variant="outline" onClick={() => void loadHistory(requestedRange)}>
                  <T>Retry</T>
                </Button>
              ) : null}
              <Button variant="outline" onClick={closeHistory}>
                <T>Close</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}

export function BrowserExcerpts(props: {
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string | null | undefined;
}) {
  const { threadRef } = props;
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge?.browserExcerpts;
  const page = useCompanionPage(threadRef, props.tabId);
  const state = useThreadPreviewState(threadRef);
  const composerRef = useBrowserComposerRef(threadRef);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const snapshot = page.tabId ? state.sessions[page.tabId] : undefined;
  const nativeServerTab = useRendersServerTabNatively(threadRef.environmentId, snapshot);
  const incognito = snapshot?.profileId === INCOGNITO_BROWSER_PROFILE_ID;
  const pageUrl = normalizeQuotePageUrl(page.url);
  if (!bridge) return null;

  function readGuest() {
    if (!page.tabId || !pageUrl || incognito) return null;
    const runtimeTabId = previewRuntimeTabId(threadRef, state.serverEpoch, page.tabId);
    const view = findPreviewWebviewElement(document, runtimeTabId);
    try {
      const guestId = view?.getWebContentsId?.();
      return typeof guestId === "number" && guestId > 0 ? { guestId, pageUrl } : null;
    } catch {
      return null;
    }
  }

  async function openSource(url: string) {
    const result = await openUrlInPreview({ threadRef, url, openPreview });
    return result._tag === "Success";
  }

  return (
    <BrowserExcerptsSession
      key={JSON.stringify([
        threadRef,
        composerRef,
        state.serverEpoch,
        page.tabId,
        pageUrl,
        incognito,
      ])}
      bridge={bridge}
      threadRef={threadRef}
      composerRef={composerRef}
      disabled={incognito}
      saveDisabled={!pageUrl || (snapshot?.runtime === "server" && !nativeServerTab)}
      readGuest={readGuest}
      openSource={openSource}
    />
  );
}

function toExtractedQuote(excerpt: ReadableExcerpt): ExtractedPageQuote {
  return {
    kind: "selection",
    title: excerpt.title,
    url: excerpt.url,
    text: excerpt.text,
    source: "网页选区",
    truncated: false,
    partial: false,
    translated: false,
    fallback: false,
  };
}

function BrowserExcerptsSession(props: {
  readonly bridge: DesktopBrowserExcerptsBridge;
  readonly threadRef: ScopedThreadRef;
  readonly composerRef: ScopedThreadRef;
  readonly disabled: boolean;
  readonly saveDisabled: boolean;
  readonly readGuest: () => Guest | null;
  readonly openSource: (url: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { composerRef, threadRef } = props;
  const [quote, setQuote] = useState<ReadableExcerpt | null>(null);

  const quoteExcerpt = (excerpt: ReadableExcerpt) => {
    if (isPseudoPanelRef(composerRef)) {
      setQuote(excerpt);
      return;
    }
    try {
      deliverQuoteToThread(composerRef, toExtractedQuote(excerpt), resolve);
      restoreSideBySide(threadRef);
      requestWorkspaceFocus({ area: "composer" });
      toastManager.add({ type: "success", title: gt`Excerpt added to the draft` });
    } catch {
      toastManager.add({ type: "error", title: gt`Could not write to the composer` });
    }
  };

  return (
    <>
      <BrowserExcerptsMenu
        bridge={props.bridge}
        readGuest={props.readGuest}
        saveDisabled={props.saveDisabled}
        disabled={props.disabled}
        onOpenSource={props.openSource}
        onQuote={quoteExcerpt}
      />
      {quote ? (
        <QuoteTargetDialog
          quote={toExtractedQuote(quote)}
          currentThreadRef={composerRef}
          onClose={() => setQuote(null)}
          refreshQuote={async () => {
            const result = await props.bridge
              .readForQuote({ key: quote.key, savedAt: quote.savedAt })
              .catch((): BrowserExcerptReadResult => ({ ok: false, code: "failed" }));
            if (!result.ok) {
              setQuote((current) => (current === quote ? null : current));
              throw new Error(resolve(messages[result.code]));
            }
            return toExtractedQuote(result.excerpt);
          }}
        />
      ) : null}
    </>
  );
}
