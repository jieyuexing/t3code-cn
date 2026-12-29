import type {
  DesktopHakenBridge,
  HakenMeetingDetail,
  HakenMeetingKind,
} from "@t3tools/contracts/hakenDesktop.cn";
import { useLocale } from "gt-react";
import { FileTextIcon, MicIcon, NotebookTextIcon, RefreshCwIcon, SearchIcon } from "lucide-react";
import { type FormEvent, useLayoutEffect, useRef, useState } from "react";
import { QUOTE_TITLE_MAX_CHARS } from "@t3tools/shared/composerQuote";

import type { ComposerQuote } from "~/browser/composerQuote";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

import type { HakenDesktopCopy } from "./copy.cn";
import { HakenTranscript } from "./HakenTranscript.cn";
import { MeetingQuoteDialog } from "./MeetingQuoteDialog.cn";
import {
  isMeetingId,
  meetingQuotePath,
  paragraphMark,
  parseMeetingSourceToken,
  quoteSourceToken,
  transcriptParagraphs,
  type MeetingQuoteSource,
  type TranscriptExcerpt,
} from "./meetingQuote.logic";
import {
  createRequestGate,
  formatMeetingRange,
  formatMeetingStartTime,
  formatMeetingTimeRangeLabel,
  formatMeetingTimestamp,
  HAKEN_MEETING_PAGE_SIZE,
  meetingBodyText,
  meetingKindParam,
  meetingListStateFromResult,
  type MeetingListViewState,
} from "./hakenDesktop.logic";

type RecordingStatusState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly active: boolean }
  | { readonly status: "error"; readonly message: string };

type DetailViewState =
  | { readonly status: "idle" }
  | { readonly status: "loading"; readonly id: string }
  | {
      readonly status: "ready";
      readonly meeting: HakenMeetingDetail;
      readonly source: MeetingQuoteSource | null;
    }
  | {
      readonly status: "error";
      readonly id: string;
      readonly message: string;
      readonly source: MeetingQuoteSource | null;
    };

function focusMeetingTitle(element: HTMLHeadingElement | null) {
  element?.focus({ preventScroll: true });
  element?.scrollIntoView({ block: "nearest" });
}

export function HakenMeetingsWorkspace(props: {
  readonly bridge: DesktopHakenBridge;
  readonly copy: HakenDesktopCopy;
  readonly host: string | null;
  readonly source: MeetingQuoteSource | null;
}) {
  const { bridge, copy, host, source } = props;
  const locale = useLocale();

  const [recordingStatus, setRecordingStatus] = useState<RecordingStatusState>({ status: "idle" });
  const [listState, setListState] = useState<MeetingListViewState>({ status: "idle" });
  const [filterKind, setFilterKind] = useState<"all" | HakenMeetingKind>("all");
  const [queryDraft, setQueryDraft] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailState, setDetailState] = useState<DetailViewState>({ status: "idle" });

  const [excerpt, setExcerpt] = useState<TranscriptExcerpt | null>(null);
  const [checkingQuote, setCheckingQuote] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [changedQuote, setChangedQuote] = useState(false);

  const statusGate = useRef(createRequestGate());
  const listGate = useRef(createRequestGate());
  const detailGate = useRef(createRequestGate());
  const quoteGate = useRef(createRequestGate());
  const quoteBusy = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- in-flight IPC reads must stop affecting the page when its route closes
  useLayoutEffect(() => {
    const gates = [statusGate.current, listGate.current, detailGate.current, quoteGate.current];
    return () => {
      for (const gate of gates) gate.invalidate();
    };
  }, []);

  const closeQuote = () => {
    quoteGate.current.invalidate();
    quoteBusy.current = false;
    setExcerpt(null);
    setCheckingQuote(false);
    setQuoteError(null);
  };

  // Wipe all cached meeting summaries and bodies whenever the voice switch denies reads.
  const clearMeetingsForReadDenied = () => {
    listGate.current.invalidate();
    detailGate.current.invalidate();
    setSelectedId(null);
    setDetailState({ status: "idle" });
    setListState({ status: "read_denied" });
    closeQuote();
    setChangedQuote(false);
  };

  const refreshRecordingStatus = async () => {
    const token = statusGate.current.next();
    setRecordingStatus({ status: "loading" });
    const result = await bridge.getMeetingStatus().catch(() => null);
    if (!statusGate.current.isCurrent(token)) return;
    if (result === null) {
      setRecordingStatus({ status: "error", message: copy.errors.command_failed });
      return;
    }
    if (!result.ok) {
      setRecordingStatus({ status: "error", message: copy.errors[result.code] });
      return;
    }
    setRecordingStatus({ status: "ready", active: result.active });
  };

  const loadMeetings = async (params: {
    readonly kind: "all" | HakenMeetingKind;
    readonly query: string;
    readonly nextOffset: number;
  }) => {
    const token = listGate.current.next();
    detailGate.current.invalidate();
    setListState({ status: "loading" });
    closeQuote();
    setChangedQuote(false);
    setFilterKind(params.kind);
    setAppliedQuery(params.query);
    setOffset(params.nextOffset);
    setSelectedId(null);
    setDetailState({ status: "idle" });

    const trimmedQuery = params.query.trim();
    const kind = meetingKindParam(params.kind);
    const result = await bridge
      .listMeetings({
        limit: HAKEN_MEETING_PAGE_SIZE,
        offset: params.nextOffset,
        ...(kind !== undefined ? { kind } : {}),
        ...(trimmedQuery.length > 0 ? { query: trimmedQuery } : {}),
      })
      .catch(() => null);
    if (!listGate.current.isCurrent(token)) return;
    if (result === null) {
      setListState({ status: "error", code: "command_failed" });
      return;
    }
    if (!result.ok && result.code === "read_denied") {
      clearMeetingsForReadDenied();
      return;
    }
    setListState(meetingListStateFromResult(result));
  };

  const selectMeeting = async (id: string, reference: MeetingQuoteSource | null = null) => {
    if (!isMeetingId(id) || (reference && reference.host !== host)) return;
    const token = detailGate.current.next();
    closeQuote();
    setChangedQuote(false);
    setSelectedId(id);
    setDetailState({ status: "loading", id });
    const result = await bridge.getMeeting({ id }).catch(() => null);
    if (!detailGate.current.isCurrent(token)) return;
    if (result && !result.ok && result.code === "read_denied") {
      clearMeetingsForReadDenied();
      return;
    }
    if (
      !result?.ok ||
      result.meeting.id !== id ||
      (reference && result.meeting.kind !== "transcript")
    ) {
      const code = result?.ok === false ? result.code : "command_failed";
      setDetailState({ status: "error", id, message: copy.errors[code], source: reference });
      return;
    }
    setDetailState({ status: "ready", meeting: result.meeting, source: reference });
  };

  const handleSearchSubmit = (event: FormEvent) => {
    event.preventDefault();
    void loadMeetings({ kind: filterKind, query: queryDraft, nextOffset: 0 });
  };

  const pageNumber = Math.floor(offset / HAKEN_MEETING_PAGE_SIZE) + 1;
  const displayTitle = (entry: {
    readonly kind: HakenMeetingKind;
    readonly title: string | null;
    readonly startedAt: string;
  }) => {
    const trimmed = entry.title?.trim();
    if (trimmed) return trimmed;
    const timeLabel = formatMeetingStartTime(entry.startedAt, locale);
    if (entry.kind === "note") {
      return timeLabel !== null ? copy.untitledNoteAt(timeLabel) : copy.untitledNote;
    }
    return timeLabel !== null ? copy.untitledMeetingAt(timeLabel) : copy.untitledMeeting;
  };

  const confirmQuote = async (write: (quote: ComposerQuote) => void | Promise<void>) => {
    if (quoteBusy.current || !host || !excerpt || detailState.status !== "ready") return;
    const { meeting } = detailState;
    quoteBusy.current = true;
    const token = quoteGate.current.next();
    const viewToken = detailGate.current.next();
    setCheckingQuote(true);
    setQuoteError(null);

    const verifyAndWrite = async () => {
      const result = await Promise.resolve()
        .then(() => bridge.getMeeting({ id: meeting.id }))
        .catch(() => null);
      if (
        result?.ok === false &&
        result.code === "read_denied" &&
        detailGate.current.isCurrent(viewToken)
      ) {
        clearMeetingsForReadDenied();
        return;
      }
      if (!quoteGate.current.isCurrent(token)) return;
      if (!result?.ok) {
        setQuoteError(copy.errors[result?.code ?? "command_failed"]);
        return;
      }
      const fresh = result.meeting;
      if (
        fresh.id !== meeting.id ||
        fresh.instance !== meeting.instance ||
        fresh.startedAt !== meeting.startedAt ||
        fresh.kind !== "transcript"
      ) {
        closeQuote();
        setDetailState({
          status: "error",
          id: meeting.id,
          message: copy.quoteChanged,
          source: detailState.source,
        });
        return;
      }
      const line = transcriptParagraphs(fresh)[excerpt.paragraph - 1];
      const originalLine = transcriptParagraphs(meeting)[excerpt.paragraph - 1];
      if (
        !line ||
        line !== originalLine ||
        line.slice(excerpt.start, excerpt.start + excerpt.text.length) !== excerpt.text
      ) {
        closeQuote();
        setDetailState({ status: "ready", meeting: fresh, source: detailState.source });
        setChangedQuote(true);
        return;
      }
      const reference: MeetingQuoteSource = {
        host,
        meeting: fresh.id,
        paragraph: excerpt.paragraph,
        mark: paragraphMark(fresh, line),
      };
      if (!parseMeetingSourceToken(quoteSourceToken(reference))) {
        setQuoteError(copy.invalidMeetingLink);
        return;
      }
      await write({
        title: displayTitle(fresh).slice(0, QUOTE_TITLE_MAX_CHARS),
        text: excerpt.text,
        url: meetingQuotePath(reference),
        source: copy.meetingParagraph(excerpt.paragraph),
      });
      if (quoteGate.current.isCurrent(token)) closeQuote();
    };
    try {
      await verifyAndWrite();
    } catch {
      if (quoteGate.current.isCurrent(token)) setQuoteError(copy.quoteTargetFailed);
    }
    if (quoteGate.current.isCurrent(token)) {
      quoteBusy.current = false;
      setCheckingQuote(false);
    }
  };

  const readyMeeting = detailState.status === "ready" ? detailState.meeting : null;
  const beginQuote = (selected: TranscriptExcerpt) => {
    if (!readyMeeting) return;
    const line = transcriptParagraphs(readyMeeting)[selected.paragraph - 1];
    if (line?.slice(selected.start, selected.start + selected.text.length) !== selected.text)
      return;
    setChangedQuote(false);
    setExcerpt(selected);
  };

  return (
    <div className="space-y-4">
      <SettingsSection title={copy.recordingStatusTitle} hideTitle>
        <SettingsRow
          title={copy.statusTitle}
          description={copy.recordingControlNote}
          control={
            <div className="flex items-center gap-2">
              {recordingStatus.status === "ready" ? (
                <Badge variant={recordingStatus.active ? "default" : "secondary"}>
                  <MicIcon className="me-1 size-3" />
                  {recordingStatus.active ? copy.recordingActive : copy.recordingIdle}
                </Badge>
              ) : recordingStatus.status === "error" ? (
                <span className="text-xs text-destructive">{recordingStatus.message}</span>
              ) : (
                <span className="text-xs text-muted-foreground">
                  {recordingStatus.status === "loading"
                    ? copy.checkingStatus
                    : copy.recordingUnknown}
                </span>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={recordingStatus.status === "loading"}
                onClick={() => void refreshRecordingStatus()}
              >
                <RefreshCwIcon className="me-1.5 size-3.5" />
                {copy.refreshStatus}
              </Button>
            </div>
          }
        />
      </SettingsSection>

      <SettingsSection title={copy.tabMeetings} hideTitle>
        <div className="space-y-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              className="flex flex-wrap items-center gap-1.5"
              role="group"
              aria-label={copy.tabMeetings}
            >
              {(["all", "transcript", "note"] as const).map((kind) => (
                <Button
                  key={kind}
                  size="sm"
                  variant={filterKind === kind ? "default" : "outline"}
                  aria-pressed={filterKind === kind}
                  onClick={() => void loadMeetings({ kind, query: appliedQuery, nextOffset: 0 })}
                >
                  {kind === "all"
                    ? copy.filterAll
                    : kind === "transcript"
                      ? copy.filterTranscript
                      : copy.filterNote}
                </Button>
              ))}
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={listState.status === "loading"}
              onClick={() =>
                void loadMeetings({ kind: filterKind, query: appliedQuery, nextOffset: offset })
              }
            >
              <RefreshCwIcon className="me-1.5 size-3.5" />
              {listState.status === "idle" ? copy.loadMeetings : copy.reloadMeetings}
            </Button>
          </div>

          <form onSubmit={handleSearchSubmit} className="flex items-center gap-2">
            <Input
              value={queryDraft}
              onChange={(event) => setQueryDraft(event.target.value)}
              placeholder={copy.searchPlaceholder}
              aria-label={copy.searchPlaceholder}
              maxLength={200}
            />
            <Button
              size="sm"
              type="submit"
              variant="secondary"
              disabled={listState.status === "loading"}
            >
              <SearchIcon className="me-1.5 size-3.5" />
              {copy.searchButton}
            </Button>
          </form>

          <div className="grid gap-4 @3xl:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
            <div className="min-w-0 space-y-2">
              {listState.status === "idle" ? (
                <div className="rounded-md border border-dashed border-border p-6 text-center">
                  <p className="text-sm font-medium">{copy.emptyPromptTitle}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {copy.emptyPromptDescription}
                  </p>
                </div>
              ) : listState.status === "loading" ? (
                <p className="py-6 text-center text-sm text-muted-foreground" role="status">
                  {copy.loadingMeetings}
                </p>
              ) : listState.status === "read_denied" ? (
                <Alert role="alert">
                  <AlertTitle>{copy.readDeniedTitle}</AlertTitle>
                  <AlertDescription>
                    <p>{copy.readDeniedDescription}</p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          void loadMeetings({
                            kind: filterKind,
                            query: appliedQuery,
                            nextOffset: offset,
                          })
                        }
                      >
                        {copy.retry}
                      </Button>
                    </div>
                  </AlertDescription>
                </Alert>
              ) : listState.status === "error" ? (
                <Alert role="alert">
                  <AlertTitle>{copy.errors[listState.code]}</AlertTitle>
                  <AlertDescription>
                    <div>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          void loadMeetings({
                            kind: filterKind,
                            query: appliedQuery,
                            nextOffset: offset,
                          })
                        }
                      >
                        {copy.retry}
                      </Button>
                    </div>
                  </AlertDescription>
                </Alert>
              ) : listState.status === "empty" ? (
                <div className="rounded-md border border-dashed border-border p-6 text-center">
                  <p className="text-sm font-medium">{copy.emptyListTitle}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{copy.emptyListDescription}</p>
                </div>
              ) : (
                <>
                  <ul className="space-y-1" aria-label={copy.tabMeetings}>
                    {listState.items.map((item) => {
                      const active = selectedId === item.id;
                      return (
                        <li key={item.id}>
                          <button
                            type="button"
                            aria-pressed={active}
                            disabled={!isMeetingId(item.id)}
                            onClick={() => void selectMeeting(item.id)}
                            className={`w-full rounded-md border px-3 py-2 text-start transition-colors focus-visible:outline-2 focus-visible:outline-ring ${
                              active
                                ? "border-primary bg-accent text-accent-foreground"
                                : "border-border hover:bg-muted/60"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-sm font-medium">
                                {displayTitle(item)}
                              </span>
                              <Badge variant="outline" className="shrink-0">
                                {item.kind === "transcript" ? (
                                  <FileTextIcon className="me-1 size-3" />
                                ) : (
                                  <NotebookTextIcon className="me-1 size-3" />
                                )}
                                {item.kind === "transcript" ? copy.kindTranscript : copy.kindNote}
                              </Badge>
                            </div>
                            <p className="mt-1 text-xs text-muted-foreground">
                              {formatMeetingRange(item.startedAt, item.endedAt, locale)}
                            </p>
                            {item.excerpt ? (
                              <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                                {item.excerpt}
                              </p>
                            ) : null}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="flex items-center justify-between pt-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={offset === 0}
                      onClick={() =>
                        void loadMeetings({
                          kind: filterKind,
                          query: appliedQuery,
                          nextOffset: Math.max(0, offset - HAKEN_MEETING_PAGE_SIZE),
                        })
                      }
                    >
                      {copy.prevPage}
                    </Button>
                    <span className="text-xs text-muted-foreground">
                      {copy.pageLabel(pageNumber)}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!listState.hasMore}
                      onClick={() =>
                        void loadMeetings({
                          kind: filterKind,
                          query: appliedQuery,
                          nextOffset: offset + HAKEN_MEETING_PAGE_SIZE,
                        })
                      }
                    >
                      {copy.nextPage}
                    </Button>
                  </div>
                </>
              )}
            </div>

            <div className="min-w-0 rounded-md border border-border p-4">
              {detailState.status === "idle" ? (
                source && listState.status !== "read_denied" ? (
                  source.host === host ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void selectMeeting(source.meeting, source)}
                    >
                      {copy.openReferencedMeeting}
                    </Button>
                  ) : (
                    <p className="text-sm text-muted-foreground">{copy.otherMeetingHost}</p>
                  )
                ) : (
                  <p className="text-sm text-muted-foreground">{copy.selectMeetingHint}</p>
                )
              ) : detailState.status === "loading" ? (
                <p className="text-sm text-muted-foreground" role="status">
                  {copy.loadingDetail}
                </p>
              ) : detailState.status === "error" ? (
                <Alert role="alert">
                  <AlertTitle>{detailState.message}</AlertTitle>
                  <AlertDescription>
                    <div>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void selectMeeting(detailState.id, detailState.source)}
                      >
                        {copy.retry}
                      </Button>
                    </div>
                  </AlertDescription>
                </Alert>
              ) : (
                <article className="space-y-3">
                  <header className="space-y-1 border-b border-border pb-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3
                        ref={detailState.source ? undefined : focusMeetingTitle}
                        tabIndex={-1}
                        className="wrap-break-word text-base font-semibold"
                      >
                        {displayTitle(detailState.meeting)}
                      </h3>
                      <Badge variant="outline">
                        {detailState.meeting.kind === "transcript"
                          ? copy.kindTranscript
                          : copy.kindNote}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {formatMeetingRange(
                        detailState.meeting.startedAt,
                        detailState.meeting.endedAt,
                        locale,
                      )}
                    </p>
                  </header>
                  {changedQuote ? (
                    <p role="alert" className="text-sm text-destructive">
                      {copy.quoteChanged}
                    </p>
                  ) : null}
                  {detailState.source && meetingBodyText(detailState.meeting) === null ? (
                    <p role="status" className="text-sm text-muted-foreground">
                      {copy.meetingParagraphChanged}
                    </p>
                  ) : null}
                  {meetingBodyText(detailState.meeting) !== null ? (
                    detailState.meeting.kind === "transcript" ? (
                      <HakenTranscript
                        key={`${detailState.meeting.id}:${detailState.meeting.startedAt}`}
                        meeting={detailState.meeting}
                        copy={copy}
                        source={detailState.source}
                        onQuote={host ? beginQuote : null}
                      />
                    ) : (
                      <p className="whitespace-pre-wrap wrap-break-word text-sm leading-relaxed">
                        {detailState.meeting.body}
                      </p>
                    )
                  ) : null}
                  {detailState.meeting.noteSections.map((section) => (
                    <section key={section.kind} className="space-y-1.5">
                      <h4 className="text-xs font-medium text-muted-foreground">
                        {copy.noteHeadings[section.kind]}
                      </h4>
                      <ul className="space-y-2 text-sm">
                        {section.items.map((entry) => {
                          const timeLabel =
                            section.kind === "topics"
                              ? formatMeetingTimeRangeLabel(
                                  entry.timestampSeconds,
                                  entry.endSeconds,
                                )
                              : entry.timestampSeconds !== undefined
                                ? formatMeetingTimestamp(entry.timestampSeconds)
                                : null;
                          return (
                            <li
                              key={JSON.stringify([section.kind, entry])}
                              className="space-y-0.5 rounded-md border border-border/60 bg-muted/20 px-3 py-2"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                {entry.title ? (
                                  <span className="font-medium break-words">{entry.title}</span>
                                ) : null}
                                {entry.owner ? (
                                  <Badge variant="secondary">{entry.owner}</Badge>
                                ) : null}
                                {timeLabel ? (
                                  <span className="text-xs tabular-nums text-muted-foreground">
                                    {timeLabel}
                                  </span>
                                ) : null}
                              </div>
                              {entry.text ? (
                                <p className="whitespace-pre-wrap break-words leading-relaxed">
                                  {entry.text}
                                </p>
                              ) : null}
                              {entry.heard && entry.heard.length > 0 ? (
                                <p className="text-xs text-muted-foreground break-words">
                                  {copy.termHeardLabel(entry.heard.join(" / "))}
                                </p>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  ))}
                  {meetingBodyText(detailState.meeting) === null &&
                  detailState.meeting.noteSections.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      {detailState.meeting.hasUnparsedStructured ? copy.unparsedNote : copy.noBody}
                    </p>
                  ) : detailState.meeting.hasUnparsedStructured ? (
                    <Alert role="status">
                      <AlertDescription>{copy.partialUnparsedNote}</AlertDescription>
                    </Alert>
                  ) : null}
                </article>
              )}
            </div>
          </div>
        </div>
      </SettingsSection>
      {host && readyMeeting && excerpt ? (
        <MeetingQuoteDialog
          host={host}
          copy={copy}
          title={displayTitle(readyMeeting)}
          excerpt={excerpt.text}
          checking={checkingQuote}
          error={quoteError}
          onClose={closeQuote}
          onConfirm={(write) => void confirmQuote(write)}
        />
      ) : null}
    </div>
  );
}
