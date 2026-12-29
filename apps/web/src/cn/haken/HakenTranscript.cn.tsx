import type { HakenMeetingDetail } from "@t3tools/contracts/hakenDesktop.cn";
import { QuoteIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { textDirection } from "~/textDirection";

import type { HakenDesktopCopy } from "./copy.cn";
import {
  paragraphMark,
  transcriptExcerpt,
  transcriptParagraphs,
  type MeetingQuoteSource,
  type TranscriptExcerpt,
} from "./meetingQuote.logic";

const PARAGRAPHS_PER_PAGE = 40;

function readTranscriptSelection(
  transcript: HTMLElement,
  paragraphs: ReadonlyArray<string>,
): TranscriptExcerpt | null {
  const selection = transcript.ownerDocument.getSelection();
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const node = range.startContainer;
  const paragraph = node.parentElement;
  if (
    node.nodeType !== Node.TEXT_NODE ||
    !paragraph?.hasAttribute("data-transcript-paragraph") ||
    !transcript.contains(paragraph)
  ) {
    return null;
  }
  const index = Number(paragraph.dataset.transcriptParagraph);
  if (paragraphs[index - 1] !== node.textContent) return null;
  if (range.endContainer === node) {
    return transcriptExcerpt(paragraphs, index, range.startOffset, range.endOffset);
  }
  // 浏览器三击可能包含段尾换行，跨节点时只接受这一段的正文。
  const text = node.textContent ?? "";
  if (range.toString().trimEnd() !== text.slice(range.startOffset).trimEnd()) return null;
  return transcriptExcerpt(paragraphs, index, range.startOffset, text.length);
}

function focusSource(element: HTMLElement | null) {
  element?.focus({ preventScroll: true });
  element?.scrollIntoView({ block: "nearest" });
}

export function HakenTranscript({
  meeting,
  source,
  copy,
  onQuote,
}: {
  readonly meeting: HakenMeetingDetail;
  readonly source: MeetingQuoteSource | null;
  readonly copy: HakenDesktopCopy;
  readonly onQuote: ((excerpt: TranscriptExcerpt) => void) | null;
}) {
  const paragraphs = transcriptParagraphs(meeting);
  const [selection, setSelection] = useState<{
    readonly meeting: HakenMeetingDetail;
    readonly excerpt: TranscriptExcerpt;
  } | null>(null);
  const selected = selection?.meeting === meeting ? selection.excerpt : null;
  const transcript = useRef<HTMLDivElement>(null);
  const pointedParagraph = source ? paragraphs[source.paragraph - 1] : undefined;
  const sourceMatches =
    source !== null &&
    pointedParagraph !== undefined &&
    paragraphMark(meeting, pointedParagraph) === source.mark;
  const [page, setPage] = useState(() =>
    sourceMatches ? Math.floor((source.paragraph - 1) / PARAGRAPHS_PER_PAGE) : 0,
  );
  const totalPages = Math.max(1, Math.ceil(paragraphs.length / PARAGRAPHS_PER_PAGE));
  const currentPage = Math.min(page, totalPages - 1);
  const firstIndex = currentPage * PARAGRAPHS_PER_PAGE;
  const turnPage = (next: number) => {
    setSelection(null);
    setPage(next);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- native DOM selection is external state
  useEffect(() => {
    const element = transcript.current;
    if (!onQuote || !element) return;
    const update = () => {
      const excerpt = readTranscriptSelection(element, paragraphs);
      setSelection(excerpt ? { meeting, excerpt } : null);
    };
    element.ownerDocument.addEventListener("selectionchange", update);
    return () => element.ownerDocument.removeEventListener("selectionchange", update);
  }, [meeting, onQuote, paragraphs]);

  return (
    <div ref={transcript} className="min-w-0 space-y-3">
      {source && !sourceMatches ? (
        <p role="status" className="text-sm text-muted-foreground">
          {copy.meetingParagraphChanged}
        </p>
      ) : null}
      {onQuote ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">{copy.quoteSelectionHint}</p>
          {!selected ? (
            <Button size="xs" variant="outline" disabled>
              <QuoteIcon />
              {copy.quoteSelection}
            </Button>
          ) : null}
        </div>
      ) : null}
      {totalPages > 1 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
          <Button
            size="sm"
            variant="outline"
            disabled={currentPage === 0}
            onClick={() => turnPage(currentPage - 1)}
          >
            {copy.prevPage}
          </Button>
          <span className="text-xs text-muted-foreground" role="status">
            {copy.transcriptPage(currentPage + 1, totalPages)}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={currentPage + 1 === totalPages}
            onClick={() => turnPage(currentPage + 1)}
          >
            {copy.nextPage}
          </Button>
        </div>
      ) : null}
      {paragraphs.slice(firstIndex, firstIndex + PARAGRAPHS_PER_PAGE).map((line, index) => {
        const paragraph = firstIndex + index + 1;
        const current = sourceMatches && source.paragraph === paragraph;
        const complete = transcriptExcerpt(paragraphs, paragraph, 0, line.length);
        const selectionHere = selected?.paragraph === paragraph ? selected : null;
        const quoteTarget = selectionHere ?? complete;
        return (
          <section
            key={paragraph}
            ref={current ? focusSource : undefined}
            tabIndex={current ? -1 : undefined}
            aria-current={current ? "location" : undefined}
            className={
              current
                ? "space-y-2 rounded-md border border-primary/70 bg-accent/50 p-3"
                : "space-y-2 rounded-md border border-border/60 p-3"
            }
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <h4 className="text-xs font-medium text-muted-foreground">
                {copy.meetingParagraph(paragraph)}
              </h4>
              {onQuote && quoteTarget ? (
                <Button
                  size="xs"
                  variant={selectionHere ? "outline" : "ghost"}
                  aria-label={
                    selectionHere ? copy.quoteSelection : copy.quoteParagraphAt(paragraph)
                  }
                  onMouseDown={(event) => {
                    if (selectionHere) event.preventDefault();
                  }}
                  onClick={(event) => {
                    event.currentTarget.focus({ preventScroll: true });
                    onQuote(quoteTarget);
                  }}
                >
                  <QuoteIcon />
                  {selectionHere ? copy.quoteSelection : copy.quoteParagraph}
                </Button>
              ) : null}
            </div>
            <p
              data-transcript-paragraph={paragraph}
              className="whitespace-pre-wrap wrap-break-word text-sm leading-relaxed"
              dir={textDirection(line)}
            >
              {line}
            </p>
          </section>
        );
      })}
    </div>
  );
}
