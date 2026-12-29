import type {
  DesktopHakenBridge,
  HakenMeetingDetail,
  HakenMeetingKind,
} from "@t3tools/contracts/hakenDesktop.cn";
import { useLocale } from "gt-react";
import { FileTextIcon, MicIcon, NotebookTextIcon, RefreshCwIcon, SearchIcon } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

import type { HakenDesktopCopy } from "./copy.cn";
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
  | { readonly status: "ready"; readonly meeting: HakenMeetingDetail }
  | { readonly status: "error"; readonly id: string; readonly message: string };

export function HakenMeetingsTab(props: {
  readonly bridge: DesktopHakenBridge;
  readonly copy: HakenDesktopCopy;
}) {
  const { bridge, copy } = props;
  const locale = useLocale();

  const [recordingStatus, setRecordingStatus] = useState<RecordingStatusState>({ status: "idle" });
  const [listState, setListState] = useState<MeetingListViewState>({ status: "idle" });
  const [filterKind, setFilterKind] = useState<"all" | HakenMeetingKind>("all");
  const [queryDraft, setQueryDraft] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailState, setDetailState] = useState<DetailViewState>({ status: "idle" });

  const statusGate = useRef(createRequestGate());
  const listGate = useRef(createRequestGate());
  const detailGate = useRef(createRequestGate());

  // Wipe all cached meeting summaries and bodies whenever the voice switch denies reads.
  const clearMeetingsForReadDenied = () => {
    listGate.current.invalidate();
    detailGate.current.invalidate();
    setSelectedId(null);
    setDetailState({ status: "idle" });
    setListState({ status: "read_denied" });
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

  const selectMeeting = async (id: string) => {
    const token = detailGate.current.next();
    setSelectedId(id);
    setDetailState({ status: "loading", id });
    const result = await bridge.getMeeting({ id }).catch(() => null);
    if (!detailGate.current.isCurrent(token)) return;
    if (result === null) {
      setDetailState({ status: "error", id, message: copy.errors.command_failed });
      return;
    }
    if (!result.ok) {
      if (result.code === "read_denied") {
        clearMeetingsForReadDenied();
        return;
      }
      setDetailState({ status: "error", id, message: copy.errors[result.code] });
      return;
    }
    setDetailState({ status: "ready", meeting: result.meeting });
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

  return (
    <div className="space-y-4">
      <SettingsSection title={copy.recordingStatusTitle}>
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

      <SettingsSection title={copy.tabMeetings}>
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

          {listState.status === "idle" ? (
            <div className="rounded-md border border-dashed border-border p-6 text-center">
              <p className="text-sm font-medium">{copy.emptyPromptTitle}</p>
              <p className="mt-1 text-xs text-muted-foreground">{copy.emptyPromptDescription}</p>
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
            <div className="grid gap-4 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
              <div className="space-y-2">
                <ul className="space-y-1" aria-label={copy.tabMeetings}>
                  {listState.items.map((item) => {
                    const active = selectedId === item.id;
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          aria-pressed={active}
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
              </div>

              <div className="min-w-0 rounded-md border border-border p-4">
                {detailState.status === "idle" ? (
                  <p className="text-sm text-muted-foreground">{copy.selectMeetingHint}</p>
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
                          onClick={() => void selectMeeting(detailState.id)}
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
                        <h3 className="text-base font-semibold">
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
                    {meetingBodyText(detailState.meeting) !== null ? (
                      <div className="max-h-[28rem] overflow-y-auto whitespace-pre-wrap break-words text-sm leading-relaxed">
                        {detailState.meeting.body}
                      </div>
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
                        {detailState.meeting.hasUnparsedStructured
                          ? copy.unparsedNote
                          : copy.noBody}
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
          )}
        </div>
      </SettingsSection>
    </div>
  );
}
