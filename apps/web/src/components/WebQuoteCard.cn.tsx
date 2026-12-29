import { Link } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { msg, useMessages, type M } from "gt-react";
import { webQuoteDisplay } from "@t3tools/shared/composerQuote";
import { ExternalLinkIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useHakenDesktopCopy } from "~/cn/haken/copy.cn";
import { parseMeetingQuotePath, quoteSourceToken } from "~/cn/haken/meetingQuote.logic";
import { hostEnvironmentIdAtom } from "~/state/primaryEnvironment";
import type { ReviewCommentContext } from "~/reviewCommentContext";
import { textDirection } from "~/textDirection";

const quoteSources = new Map([
  ["网页选区", msg("Web selection")],
  ["网页正文", msg("Page text")],
  ["仅网页链接（未能读取正文）", msg("Page link only (could not read text)")],
  ["视频当前进度", msg("Video at current time")],
  ["X 页面机翻", msg("X machine translation")],
]);

const subtitleSources = new Map([
  ["已加载字幕", msg("Loaded subtitles")],
  ["KISS 双语字幕", msg("KISS bilingual subtitles")],
  ["仅视频链接（未读取到字幕）", msg("Video link only (no subtitles)")],
]);

export function webQuoteSourceText(source: string, resolve: M): string {
  const fixed = quoteSources.get(source);
  if (fixed !== undefined) return resolve(fixed);
  const author = /^网页正文 · (.+)$/u.exec(source)?.[1];
  if (author !== undefined) return resolve(msg`Page text · ${{ author }}`);

  const video =
    /^视频(?:进度 (\d+:\d{2}(?::\d{2})?(?: \/ \d+:\d{2}(?::\d{2})?)?))?(?: · 第 (\d+)\/(\d+) 个视频)? · (.+)$/u.exec(
      source,
    );
  if (video === null) return source;
  const [, progress, index, total, label] = video;
  const subtitle = label === undefined ? undefined : subtitleSources.get(label);
  if (subtitle === undefined) return source;
  const subtitles = resolve(subtitle);
  if (index !== undefined && total !== undefined) {
    return progress === undefined
      ? resolve(msg`Video · Video ${{ index }}/${{ total }} · ${{ subtitles }}`)
      : resolve(msg`Video ${{ progress }} · Video ${{ index }}/${{ total }} · ${{ subtitles }}`);
  }
  return progress === undefined
    ? resolve(msg`Video · ${{ subtitles }}`)
    : resolve(msg`Video ${{ progress }} · ${{ subtitles }}`);
}

function MeetingQuoteLink({ path }: { readonly path: string }) {
  const host = useAtomValue(hostEnvironmentIdAtom);
  const copy = useHakenDesktopCopy();
  const source = parseMeetingQuotePath(path);
  if (!source || source.host !== host) return null;
  return (
    <Link
      to="/meetings"
      search={{ ref: quoteSourceToken(source) }}
      className="inline-flex max-w-full items-center gap-1 text-2xs text-muted-foreground hover:text-foreground hover:underline"
    >
      {copy.openMeetingSource(source.paragraph)}
    </Link>
  );
}

/** Card body for `quote:` items in both draft popovers and sent messages. */
export function WebQuoteCard({
  comment,
  note,
}: {
  comment: Pick<ReviewCommentContext, "sectionTitle" | "filePath" | "rangeLabel" | "diff">;
  note?: ReactNode;
}) {
  const resolve = useMessages();
  const quote = webQuoteDisplay(comment);
  const source = webQuoteSourceText(quote.source, resolve);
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
        {comment.filePath.startsWith("/meetings?") ? (
          <MeetingQuoteLink path={comment.filePath} />
        ) : null}
        {source.length > 0 ? (
          <div className="text-2xs text-muted-foreground" dir={textDirection(source)}>
            {source}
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
