import { part, plural, useMessages, useGT, T } from "gt-react";
import { pageQuoteNotice } from "./types.cn";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  BookOpenText,
  Bot,
  FileText,
  HelpCircle,
  Languages,
  Layers,
  ListChecks,
  MessageSquareText,
  PenLine,
  Send,
  StickyNote,
  VolumeX,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { useBrowserComposerRef } from "~/browser/pin/pinnedBrowserStore.cn";
import { useCompanionPage } from "~/browser/companion/useCompanionPage.cn";
import { restoreSideBySide } from "~/browser/mode/browserMode.cn";
import {
  appendPromptText,
  BROWSER_AI_PRESETS,
  isPseudoPanelRef,
  listQuotableTabs,
  QUOTE_ALL_TABS_LIMIT,
  type BrowserAiPreset,
  type BrowserAiPresetId,
} from "~/browser/mode/browserMode.logic.cn";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { refreshHakenStatus, requestBrowserCompose } from "~/browser/study/browserStudy.cn";
import {
  hakenStatusNote,
  studyEnabledFor,
  studyPageHost,
  useBrowserStudyStore,
} from "~/browser/study/browserStudyStore.cn";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { useComposerDraftStore } from "~/composerDraftStore";
import { requestWorkspaceFocus } from "~/lib/workspaceFocus";
import {
  previewNavStatus,
  readThreadPreviewState,
  useThreadPreviewState,
} from "~/previewStateStore";

import { deliverQuoteToThread, formatQuoteKindLabel } from "./quoteDelivery.cn";
import { QuoteTargetDialog } from "./QuoteTargetDialog.cn";
import { readPreviewPageQuote } from "./readPreviewPageQuote.cn";
import { normalizeQuotePageUrl, type ExtractedPageQuote } from "./types.cn";

const PRESET_ICONS: Record<BrowserAiPresetId, ReactNode> = {
  summarize: <FileText />,
  translate: <Languages />,
  explain: <HelpCircle />,
  todos: <ListChecks />,
};

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The browser toolbar's AI menu: quote the page (selection first) into a thread's composer, alone
 * or with a preset ask, and step out of browser mode so chat sits beside the page. Never sends.
 */
export function BrowserQuoteMenu(props: {
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string | null | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const composerRef = useBrowserComposerRef(props.threadRef);
  const page = useCompanionPage(props.threadRef, props.tabId);
  const previewState = useThreadPreviewState(props.threadRef);
  const [extracting, setExtracting] = useState(false);
  const [dialogQuote, setDialogQuote] = useState<ExtractedPageQuote | null>(null);
  const hasComposer = !isPseudoPanelRef(props.threadRef);

  const normalizedUrl = normalizeQuotePageUrl(page.url);
  const study = useBrowserStudyStore();
  const studyHost = studyPageHost(page.url);
  const hakenNote = resolve(hakenStatusNote(study.hakenStatus));

  const extractTab = (tabId: string | null, url: string, title: string | null) =>
    readPreviewPageQuote({
      url,
      title,
      runtimeTabId:
        tabId !== null
          ? previewRuntimeTabId(props.threadRef, previewState.serverEpoch, tabId)
          : null,
      tabId,
    });

  const extractCurrentPage = async () => {
    if (normalizedUrl === null || extracting) return null;
    setExtracting(true);
    const extracted = await extractTab(page.tabId, normalizedUrl, page.title).catch(() => null);
    setExtracting(false);
    return extracted;
  };

  const toChat = (message: string, description?: string) => {
    restoreSideBySide(props.threadRef);
    requestWorkspaceFocus({ area: "composer" });
    toastManager.add({ type: "success", title: message, ...(description ? { description } : {}) });
  };

  const deliver = (quote: ExtractedPageQuote) => {
    try {
      deliverQuoteToThread(composerRef, quote, resolve);
      return true;
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Could not write to the composer`,
        description: errorText(error),
      });
      return false;
    }
  };

  const handleAsk = async (preset: BrowserAiPreset | null) => {
    const extracted = await extractCurrentPage();
    if (!extracted) return;
    if (preset?.needsSelection && extracted.kind !== "selection") {
      toastManager.add({ type: "info", title: gt`Select the text to explain on the page first` });
      return;
    }
    if (!deliver(extracted)) return;
    if (preset) {
      const store = useComposerDraftStore.getState();
      const current = store.getComposerDraft(composerRef)?.prompt ?? "";
      store.setPrompt(composerRef, appendPromptText(current, preset.prompt));
    }
    const kindLabel = formatQuoteKindLabel(extracted.kind, resolve);
    toChat(
      preset
        ? gt`Added “${{ preset: resolve(preset.label) }}” to the draft. Review before sending.`
        : gt`Added to the draft (${{ kindLabel }})`,
      extracted.notice
        ? `${extracted.title} · ${pageQuoteNotice(extracted.notice, resolve)}`
        : extracted.title,
    );
  };

  const handleQuoteCurrent = async () => {
    const extracted = await extractCurrentPage();
    if (!extracted || !deliver(extracted)) return;
    toastManager.add({
      type: "success",
      title: gt`Quoted in this thread (${{ kind: formatQuoteKindLabel(extracted.kind, resolve) }})`,
      description: extracted.notice
        ? `${extracted.title} · ${pageQuoteNotice(extracted.notice, resolve)}`
        : extracted.title,
    });
  };

  const handleQuoteAllTabs = async () => {
    if (extracting) return;
    const state = readThreadPreviewState(props.threadRef);
    const tabs = listQuotableTabs(
      Object.entries(state.sessions).map(([tabId, snapshot]) => {
        const status = previewNavStatus(snapshot, state.desktopByTabId[tabId] ?? null);
        return {
          tabId,
          url: status._tag === "Idle" ? "" : status.url,
          title: status._tag === "Idle" ? null : (status.title ?? null),
        };
      }),
      state.activeTabId,
    );
    if (tabs.length === 0) return;
    setExtracting(true);
    const quotes = await Promise.all(
      tabs.map((tab) => extractTab(tab.tabId, tab.url, tab.title).catch(() => null)),
    );
    setExtracting(false);
    const delivered = quotes.filter((quote) => quote !== null && deliver(quote)).length;
    if (delivered > 0) {
      toChat(
        gt`${plural({ count: delivered }, { one: part`Quoted ${{ count: delivered }} tab in the draft`, other: part`Quoted ${{ count: delivered }} tabs in the draft` })}`,
        tabs.length === QUOTE_ALL_TABS_LIMIT
          ? gt`Quote limit: ${{ limit: QUOTE_ALL_TABS_LIMIT }} tabs`
          : undefined,
      );
    }
  };

  const handleCompose = () => {
    if (page.tabId === null) return;
    const runtimeTabId = previewRuntimeTabId(props.threadRef, previewState.serverEpoch, page.tabId);
    if (!requestBrowserCompose(runtimeTabId)) {
      toastManager.add({ type: "info", title: gt`The page is still loading. Try again shortly.` });
    }
  };

  const handleOpenOtherDialog = async () => {
    const extracted = await extractCurrentPage();
    if (extracted) setDialogQuote(extracted);
  };

  if (normalizedUrl === null) {
    const disabledLabel = gt`Open a page to use AI`;
    return (
      <SharedTooltipTrigger render={<span className="inline-flex" />} label={disabledLabel}>
        <Button
          variant="ghost"
          size="compact"
          type="button"
          disabled
          aria-label={disabledLabel}
          data-browser-quote-trigger
        >
          <Bot />
          AI
        </Button>
      </SharedTooltipTrigger>
    );
  }

  return (
    <>
      <Menu
        onOpenChange={(open) => {
          if (open) void refreshHakenStatus();
        }}
      >
        <SharedTooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="compact"
                  type="button"
                  disabled={extracting}
                  aria-label={gt`AI: share page with a thread`}
                  data-browser-quote-trigger
                />
              }
            />
          }
          label={gt`AI: share page with a thread`}
        >
          <Bot />
          AI
        </SharedTooltipTrigger>
        <MenuPopup align="end" sideOffset={6}>
          {hasComposer ? (
            <>
              <MenuItem data-browser-ai-ask onClick={() => void handleAsk(null)}>
                <MessageSquareText />
                <span>
                  <T>Ask AI (split view)</T>
                </span>
              </MenuItem>
              {BROWSER_AI_PRESETS.map((preset) => (
                <MenuItem
                  key={preset.id}
                  data-browser-ai-preset={preset.id}
                  onClick={() => void handleAsk(preset)}
                >
                  {PRESET_ICONS[preset.id]}
                  <span>{resolve(preset.label)}</span>
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuItem data-browser-quote-current onClick={() => void handleQuoteCurrent()}>
                <StickyNote />
                <span>
                  <T>Quote in this thread</T>
                </span>
              </MenuItem>
              <MenuItem data-browser-quote-all onClick={() => void handleQuoteAllTabs()}>
                <Layers />
                <span>{gt`Quote all browser tabs (up to ${{ limit: QUOTE_ALL_TABS_LIMIT }})`}</span>
              </MenuItem>
            </>
          ) : null}
          <MenuItem data-browser-quote-other onClick={() => void handleOpenOtherDialog()}>
            <Send />
            <span>
              <T>Send to another thread…</T>
            </span>
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            data-browser-compose
            disabled={page.tabId === null || !studyEnabledFor(study, page.url)}
            onClick={handleCompose}
          >
            <PenLine />
            <span>
              <T>To English / polish (⌥E)</T>
            </span>
          </MenuItem>
          <MenuCheckboxItem
            data-browser-study-toggle
            checked={study.enabled && hakenNote === null}
            disabled={hakenNote !== null}
            onCheckedChange={(checked) => study.setEnabled(checked)}
          >
            <span className="inline-flex items-center gap-2">
              <BookOpenText className="size-4" />
              {hakenNote === null
                ? gt`Learn English from selections`
                : gt`Learn English from selections (${{ hakenNote }})`}
            </span>
          </MenuCheckboxItem>
          {studyHost !== null ? (
            <MenuCheckboxItem
              data-browser-study-site
              checked={study.blockedHosts.includes(studyHost)}
              disabled={!study.enabled || hakenNote !== null}
              onCheckedChange={(checked) => study.setHostBlocked(studyHost, checked)}
            >
              <span className="inline-flex min-w-0 items-center gap-2">
                <VolumeX className="size-4" />
                <span className="truncate">{gt`Disable on this site (${{ studyHost }})`}</span>
              </span>
            </MenuCheckboxItem>
          ) : null}
        </MenuPopup>
      </Menu>
      {dialogQuote ? (
        <QuoteTargetDialog
          quote={dialogQuote}
          currentThreadRef={composerRef}
          onClose={() => setDialogQuote(null)}
        />
      ) : null}
    </>
  );
}
