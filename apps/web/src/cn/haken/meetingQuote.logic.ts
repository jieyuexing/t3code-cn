import {
  HAKEN_MEETING_ID_MAX_CHARS,
  HAKEN_MEETING_ID_PATTERN,
  type HakenMeetingDetail,
} from "@t3tools/contracts/hakenDesktop.cn";
import * as Hash from "effect/Hash";

const MEETING_QUOTE_MAX_CHARS = 2_000;
const MEETING_SOURCE_PATH = "/meetings";
const HOST_ID_PATTERN = /^[a-zA-Z0-9._:-]{1,256}$/u;

export interface TranscriptExcerpt {
  readonly paragraph: number;
  readonly start: number;
  readonly text: string;
}

export interface MeetingQuoteSource {
  readonly host: string;
  readonly meeting: string;
  readonly paragraph: number;
  readonly mark: string;
}

export function isMeetingId(value: string): boolean {
  return value.length <= HAKEN_MEETING_ID_MAX_CHARS && HAKEN_MEETING_ID_PATTERN.test(value);
}

export function transcriptParagraphs(meeting: HakenMeetingDetail): ReadonlyArray<string> {
  return meeting.kind === "transcript"
    ? (meeting.body ?? "")
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter(Boolean)
    : [];
}

export function transcriptExcerpt(
  paragraphs: ReadonlyArray<string>,
  paragraph: number,
  start: number,
  end: number,
): TranscriptExcerpt | null {
  const line = paragraphs[paragraph - 1];
  if (!line || start < 0 || end > line.length || start >= end) return null;
  const selected = line.slice(start, end);
  const text = selected.trim();
  if (
    !text ||
    text.length > MEETING_QUOTE_MAX_CHARS ||
    (paragraphs.length === 1 && text === line)
  ) {
    return null;
  }
  return { paragraph, start: start + selected.length - selected.trimStart().length, text };
}

// This fingerprint is for detecting a transcript revision, never for authorizing a read.
export function paragraphMark(meeting: HakenMeetingDetail, paragraph: string): string {
  return (Hash.string(JSON.stringify([meeting.instance, meeting.startedAt, paragraph])) >>> 0)
    .toString(16)
    .padStart(8, "0");
}

export function quoteSourceToken(source: MeetingQuoteSource): string {
  return `v1:${JSON.stringify([source.host, source.meeting, source.paragraph, source.mark])}`;
}

export function parseMeetingSourceToken(value: unknown): MeetingQuoteSource | null {
  if (typeof value !== "string" || value.length > 600 || !value.startsWith("v1:")) return null;
  try {
    const fields: unknown = JSON.parse(value.slice(3));
    if (!Array.isArray(fields) || fields.length !== 4) return null;
    const [host, meeting, paragraph, mark] = fields;
    if (
      typeof host !== "string" ||
      !HOST_ID_PATTERN.test(host) ||
      typeof meeting !== "string" ||
      !isMeetingId(meeting) ||
      typeof paragraph !== "number" ||
      !Number.isSafeInteger(paragraph) ||
      paragraph < 1 ||
      typeof mark !== "string" ||
      !/^[a-f0-9]{8}$/u.test(mark)
    ) {
      return null;
    }
    const source: MeetingQuoteSource = { host, meeting, paragraph, mark };
    return quoteSourceToken(source) === value ? source : null;
  } catch {
    return null;
  }
}

export function meetingQuotePath(source: MeetingQuoteSource): string {
  return `${MEETING_SOURCE_PATH}?${new URLSearchParams({ ref: quoteSourceToken(source) })}`;
}

export function parseMeetingQuotePath(value: string): MeetingQuoteSource | null {
  if (value.length > 2_048 || !value.startsWith(`${MEETING_SOURCE_PATH}?`)) return null;
  const params = new URLSearchParams(value.slice(MEETING_SOURCE_PATH.length + 1));
  const source = parseMeetingSourceToken(params.get("ref"));
  return source && meetingQuotePath(source) === value ? source : null;
}
