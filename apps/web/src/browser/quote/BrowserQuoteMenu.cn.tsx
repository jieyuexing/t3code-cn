/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Quote, Send, StickyNote } from "lucide-react";
import { useState } from "react";

import { useCompanionPage } from "~/browser/companion/useCompanionPage.cn";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { useThreadPreviewState } from "~/previewStateStore";

import { deliverQuoteToThread, formatQuoteKindLabel } from "./quoteDelivery.cn";
import { QuoteTargetDialog } from "./QuoteTargetDialog.cn";
import { readPreviewPageQuote } from "./readPreviewPageQuote.cn";
import { normalizeQuotePageUrl, type ExtractedPageQuote } from "./types.cn";

export function BrowserQuoteMenu(props: {
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string | null | undefined;
}) {
  const page = useCompanionPage(props.threadRef, props.tabId);
  const previewState = useThreadPreviewState(props.threadRef);
  const [extracting, setExtracting] = useState(false);
  const [dialogQuote, setDialogQuote] = useState<ExtractedPageQuote | null>(null);

  const normalizedUrl = normalizeQuotePageUrl(page.url);
  const runtimeTabId =
    page.tabId !== null
      ? previewRuntimeTabId(props.threadRef, previewState.serverEpoch, page.tabId)
      : null;

  const extractCurrentPage = async () => {
    if (normalizedUrl === null || extracting) return null;
    setExtracting(true);
    try {
      const extracted = await readPreviewPageQuote({
        url: normalizedUrl,
        title: page.title,
        runtimeTabId,
        tabId: page.tabId,
      });
      setExtracting(false);
      return extracted;
    } catch {
      setExtracting(false);
      return null;
    }
  };

  const handleQuoteCurrent = async () => {
    const extracted = await extractCurrentPage();
    if (!extracted) return;
    try {
      deliverQuoteToThread(props.threadRef, extracted);
      const kindLabel = formatQuoteKindLabel(extracted.kind);
      toastManager.add({
        type: "success",
        title: `已引用到当前会话（${kindLabel}）`,
        description: extracted.notice
          ? `${extracted.title} · ${extracted.notice}`
          : extracted.title,
      });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "引用到当前会话失败",
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const handleOpenOtherDialog = async () => {
    const extracted = await extractCurrentPage();
    if (!extracted) return;
    setDialogQuote(extracted);
  };

  if (normalizedUrl === null) {
    const disabledLabel = "打开网页后可引用到会话";
    return (
      <SharedTooltipTrigger render={<span className="inline-flex" />} label={disabledLabel}>
        <Button
          variant="ghost"
          size="icon-xs"
          type="button"
          disabled
          aria-label={disabledLabel}
          data-browser-quote-trigger
        >
          <Quote />
        </Button>
      </SharedTooltipTrigger>
    );
  }

  return (
    <>
      <Menu>
        <SharedTooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  type="button"
                  disabled={extracting}
                  aria-label="引用到会话"
                  data-browser-quote-trigger
                />
              }
            />
          }
          label="引用到会话"
        >
          <Quote />
        </SharedTooltipTrigger>
        <MenuPopup align="end" sideOffset={6}>
          <MenuItem data-browser-quote-current onClick={() => void handleQuoteCurrent()}>
            <StickyNote />
            <span>引用到当前会话</span>
          </MenuItem>
          <MenuItem data-browser-quote-other onClick={() => void handleOpenOtherDialog()}>
            <Send />
            <span>发送到其他会话…</span>
          </MenuItem>
        </MenuPopup>
      </Menu>
      {dialogQuote ? (
        <QuoteTargetDialog
          quote={dialogQuote}
          currentThreadRef={props.threadRef}
          onClose={() => setDialogQuote(null)}
        />
      ) : null}
    </>
  );
}
