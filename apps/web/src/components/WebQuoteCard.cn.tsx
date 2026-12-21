import { webQuoteDisplay } from "@t3tools/shared/composerQuote";
import { ExternalLinkIcon } from "lucide-react";
import type { ReactNode } from "react";

import type { ReviewCommentContext } from "~/reviewCommentContext";
import { textDirection } from "~/textDirection";

/** Card body for `quote:` items in both draft popovers and sent messages. */
export function WebQuoteCard({
  comment,
  note,
}: {
  comment: Pick<ReviewCommentContext, "sectionTitle" | "filePath" | "rangeLabel" | "diff">;
  note?: ReactNode;
}) {
  const quote = webQuoteDisplay(comment);
  const body = comment.diff.trim();
  const showBody = body.length > 0 && body !== quote.url;
  const titleIsUrl = quote.url !== null && quote.title === quote.url;

  return (
    <div className="space-y-2 overflow-hidden rounded-lg border border-border/70 bg-background/70 p-3">
      <div className="min-w-0 space-y-0.5">
        <div className="min-w-0 text-xs font-medium text-foreground">
          {titleIsUrl && quote.url ? (
            <a
              href={quote.url}
              target="_blank"
              rel="noopener noreferrer"
              dir="ltr"
              className="inline-flex max-w-full items-center gap-1 break-all hover:underline"
            >
              <span className="min-w-0 truncate">{quote.url}</span>
              <ExternalLinkIcon className="size-3 shrink-0 text-muted-foreground" />
            </a>
          ) : (
            <div className="wrap-break-word" dir={textDirection(quote.title)}>
              {quote.title}
            </div>
          )}
        </div>
        {!titleIsUrl && quote.url ? (
          <a
            href={quote.url}
            target="_blank"
            rel="noopener noreferrer"
            dir="ltr"
            className="inline-flex max-w-full items-center gap-1 text-2xs text-muted-foreground hover:text-foreground hover:underline"
          >
            <span className="min-w-0 truncate">{quote.url}</span>
            <ExternalLinkIcon className="size-3 shrink-0" />
          </a>
        ) : null}
        {quote.source.length > 0 ? (
          <div className="text-2xs text-muted-foreground" dir={textDirection(quote.source)}>
            {quote.source}
          </div>
        ) : null}
      </div>
      {note}
      {showBody ? (
        <div
          className="max-h-64 overflow-auto whitespace-pre-wrap wrap-break-word rounded-md border border-border/60 bg-muted/40 px-2.5 py-2 text-xs leading-relaxed text-foreground"
          dir={textDirection(body)}
        >
          {body}
        </div>
      ) : null}
    </div>
  );
}
