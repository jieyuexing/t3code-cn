// fork：语音助手 S1「朗读回复」的纯逻辑，见 fork-notes/voice-assistant.md。
// 把流式回复切成能读的句子，并记住每条回复读到哪里。

const FULL_WIDTH_STOPS = "。！？；";
const ASCII_STOPS = ".!?;";
const TRAILING_STOPS = /[。！？；!?.;”’」』）)*_~]/;
const FENCE_LINE = /^\s{0,3}(?:```|~~~)/;
// A partial last line that may still turn into a fence opener, so it waits for more text.
const MAYBE_FENCE = /^\s{0,3}[`~]{0,2}$/;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;
// Android's TextToSpeech rejects inputs over getMaxSpeechInputLength() (4000).
const MAX_UTTERANCE = 3000;

export interface SpeechSegment {
  readonly start: number;
  readonly end: number;
}

/**
 * Sentence ranges of a reply outside fenced code blocks. While the reply streams (`final` false)
 * only sentences that already ended are returned; an ASCII stop counts once whitespace follows it,
 * so `?` and `.` inside URLs and file names do not split.
 */
export function speechSegments(text: string, final: boolean): ReadonlyArray<SpeechSegment> {
  const segments: SpeechSegment[] = [];
  let inFence = false;
  let lineStart = 0;
  while (lineStart < text.length) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? text.length : newline;
    const complete = newline !== -1 || final;
    const line = text.slice(lineStart, lineEnd);
    if (FENCE_LINE.test(line) || inFence) {
      if (!complete) break;
      if (FENCE_LINE.test(line)) inFence = !inFence;
      lineStart = lineEnd + 1;
      continue;
    }
    if (!complete && MAYBE_FENCE.test(line)) break;
    let start = lineStart;
    for (let index = lineStart; index < lineEnd; index += 1) {
      const end = sentenceEnd(text, index, lineEnd, final);
      if (end === null) continue;
      segments.push({ start, end });
      start = end;
      index = end - 1;
    }
    if (!complete) break;
    if (start < lineEnd) segments.push({ start, end: lineEnd });
    lineStart = lineEnd + 1;
  }
  return segments;
}

function sentenceEnd(text: string, index: number, lineEnd: number, final: boolean): number | null {
  const char = text.charAt(index);
  if (!FULL_WIDTH_STOPS.includes(char)) {
    if (!ASCII_STOPS.includes(char)) return null;
    const next = text.charAt(index + 1);
    if (next === "" ? !final : !/\s/.test(next)) return null;
  }
  let end = index + 1;
  while (end < lineEnd && TRAILING_STOPS.test(text.charAt(end))) end += 1;
  return end;
}

/** What a sentence sounds like: Markdown marks, URLs, images and HTML tags dropped; "" when nothing is left to say. */
export function speakableText(raw: string): string {
  if (TABLE_RULE.test(raw)) return "";
  const text = raw
    .replace(/!\[[^\]]*\]\([^)]*\)?/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)?/g, "$1")
    .replace(/\]\([^)]*\)?/g, "")
    .replace(/<(?:https?:|mailto:)[^>]*>/g, "")
    .replace(/(?:https?:\/\/|www\.)[^\s)）\]>]*/g, "")
    .replace(/<\/?[a-zA-Z][^>]*>/g, "")
    .replace(/^\s{0,3}(?:>\s?)+/, "")
    .replace(/^\s{0,3}#{1,6}\s+/, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
    .replace(/[*`~[\]]+/g, "")
    .replace(/(^|[^\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, "$1")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return /[\p{L}\p{N}]/u.test(text) ? text : "";
}

function utterances(raw: string): ReadonlyArray<string> {
  const text = speakableText(raw);
  const chunks: string[] = [];
  for (let start = 0; start < text.length; start += MAX_UTTERANCE) {
    chunks.push(text.slice(start, start + MAX_UTTERANCE));
  }
  return chunks;
}

/** One row of the thread in on-screen order; `reply` is set for the thread's own assistant replies. */
export interface ThreadRow {
  readonly id: string;
  readonly reply: { readonly text: string; readonly streaming: boolean } | null;
}

interface ReplyTrack {
  /** Offset in the reply's text up to which it was read or skipped. */
  readonly consumed: number;
  readonly done: boolean;
  /** Stopped by the user: the rest of this reply stays silent. */
  readonly muted: boolean;
}

export interface ReplyReader {
  /** Ids of every row seen so far; null until the thread first shows rows. */
  readonly known: ReadonlySet<string> | null;
  readonly tracks: ReadonlyMap<string, ReplyTrack>;
}

export const NEW_REPLY_READER: ReplyReader = { known: null, tracks: new Map() };

const FRESH_TRACK: ReplyTrack = { consumed: 0, done: false, muted: false };

/**
 * Reads what is new. The first call with rows only marks the start; a reply streaming then goes on
 * from its unfinished sentence. A row is new only after every row seen before, since positions are
 * list indexes that shift when history loads above. Of replies arriving complete together, only
 * the newest is read.
 */
export function advanceReplyReader(
  reader: ReplyReader,
  rows: ReadonlyArray<ThreadRow>,
): { readonly reader: ReplyReader; readonly sentences: ReadonlyArray<string> } {
  const known = new Set(reader.known);
  for (const row of rows) known.add(row.id);
  if (reader.known === null) {
    if (rows.length === 0) return { reader, sentences: [] };
    const tracks = new Map<string, ReplyTrack>();
    for (const row of rows) {
      if (row.reply === null || !row.reply.streaming) continue;
      tracks.set(row.id, {
        ...FRESH_TRACK,
        consumed: speechSegments(row.reply.text, false).at(-1)?.end ?? 0,
      });
    }
    return { reader: { known, tracks }, sentences: [] };
  }

  const seenBefore = reader.known;
  const lastSeen = rows.findLastIndex((row) => seenBefore.has(row.id));
  const newestArrivedComplete = rows.findLast(
    (row) => row.reply !== null && !row.reply.streaming && !reader.tracks.has(row.id),
  )?.id;
  const tracks = new Map(reader.tracks);
  const sentences: string[] = [];
  rows.forEach((row, index) => {
    const reply = row.reply;
    if (reply === null) return;
    let track = tracks.get(row.id);
    if (track === undefined) {
      if (index <= lastSeen) return;
      if (!reply.streaming && row.id !== newestArrivedComplete) {
        tracks.set(row.id, { consumed: reply.text.length, done: true, muted: false });
        return;
      }
      track = FRESH_TRACK;
    }
    if (track.done) return;
    if (track.muted) {
      tracks.set(row.id, { ...track, consumed: reply.text.length, done: !reply.streaming });
      return;
    }
    // A reply rewritten shorter is never read again from its start.
    const consumed = Math.min(track.consumed, reply.text.length);
    let next = consumed;
    for (const segment of speechSegments(reply.text, !reply.streaming)) {
      if (segment.start < consumed) continue;
      sentences.push(...utterances(reply.text.slice(segment.start, segment.end)));
      next = segment.end;
    }
    tracks.set(row.id, { consumed: next, done: !reply.streaming, muted: false });
  });
  return { reader: { known, tracks }, sentences };
}

/** After "stop": replies in progress stay silent until they end; the next reply reads again. */
export function muteReplyReader(reader: ReplyReader): ReplyReader {
  const tracks = new Map<string, ReplyTrack>();
  for (const [id, track] of reader.tracks) {
    tracks.set(id, track.done ? track : { ...track, muted: true });
  }
  return { known: reader.known, tracks };
}
