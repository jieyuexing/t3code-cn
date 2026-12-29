import type {
  HakenDesktopErrorCode,
  HakenMeetingDetail,
  HakenMeetingKind,
  HakenMeetingListResult,
  HakenSettingsPane,
  HakenToolPage,
} from "@t3tools/contracts/hakenDesktop.cn";
import { isElectron } from "~/env";
import { isMacPlatform } from "~/lib/utils";

export const HAKEN_MEETING_PAGE_SIZE = 20;

export const NATIVE_SETTINGS_PANES: ReadonlyArray<HakenSettingsPane> = [
  "microphone",
  "transcriptions",
  "storage",
  "general",
];

export const NATIVE_TOOL_PAGES: ReadonlyArray<HakenToolPage> = [
  "selection-translation",
  "typed-lookup",
  "input-translation",
  "copy-translation",
  "web-translation",
  "vocabulary",
  "glossary",
  "launcher",
];

export function isHakenDesktopSupported(input?: {
  readonly electron?: boolean;
  readonly platform?: string;
  readonly hasBridge?: boolean;
}): boolean {
  const electron = input?.electron ?? isElectron;
  const platform = input?.platform ?? (typeof navigator === "undefined" ? "" : navigator.platform);
  const hasBridge =
    input?.hasBridge ??
    (typeof window !== "undefined" && window.desktopBridge?.haken !== undefined);
  return electron && isMacPlatform(platform) && hasBridge;
}

/** Monotonic token gate so stale async responses never overwrite newer selections or inputs. */
export function createRequestGate() {
  let latest = 0;
  return {
    next(): number {
      latest += 1;
      return latest;
    },
    isCurrent(token: number): boolean {
      return token === latest;
    },
    invalidate(): void {
      latest += 1;
    },
  };
}

export type MeetingListViewState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "read_denied" }
  | { readonly status: "error"; readonly code: HakenDesktopErrorCode }
  | { readonly status: "empty" }
  | {
      readonly status: "ready";
      readonly items: ReadonlyArray<Extract<HakenMeetingListResult, { ok: true }>["items"][number]>;
      readonly hasMore: boolean;
    };

export function meetingListStateFromResult(result: HakenMeetingListResult): MeetingListViewState {
  if (!result.ok) {
    if (result.code === "read_denied") return { status: "read_denied" };
    return { status: "error", code: result.code };
  }
  if (result.items.length === 0) return { status: "empty" };
  return { status: "ready", items: result.items, hasMore: result.hasMore };
}

export function formatMeetingRange(startedAt: string, endedAt: string, locale: string): string {
  const start = new Date(startedAt);
  const end = new Date(endedAt);
  if (Number.isNaN(start.getTime())) return startedAt;
  const dateFmt = new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  if (Number.isNaN(end.getTime())) return dateFmt.format(start);
  const sameDay =
    start.getFullYear() === end.getFullYear() &&
    start.getMonth() === end.getMonth() &&
    start.getDate() === end.getDate();
  if (sameDay) {
    const timeFmt = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
    return `${dateFmt.format(start)} – ${timeFmt.format(end)}`;
  }
  return `${dateFmt.format(start)} – ${dateFmt.format(end)}`;
}

export function formatMeetingStartTime(startedAt: string, locale: string): string | null {
  const start = new Date(startedAt);
  if (Number.isNaN(start.getTime())) return null;
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(start);
}

export function formatMeetingTimestamp(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds < 0 || seconds >= Number.MAX_SAFE_INTEGER / 2) {
    return null;
  }
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(secs)}` : `${pad(minutes)}:${pad(secs)}`;
}

export function formatMeetingTimeRangeLabel(start?: number, end?: number): string | null {
  const startLabel = start === undefined ? null : formatMeetingTimestamp(start);
  if (startLabel === null) return null;
  if (end !== undefined && end > (start ?? 0)) {
    const endLabel = formatMeetingTimestamp(end);
    if (endLabel !== null) return `${startLabel} – ${endLabel}`;
  }
  return startLabel;
}

export function meetingBodyText(meeting: HakenMeetingDetail): string | null {
  const trimmed = meeting.body?.trim();
  if (trimmed && trimmed.length > 0) return trimmed;
  return null;
}

export function meetingKindParam(filter: "all" | HakenMeetingKind): HakenMeetingKind | undefined {
  return filter === "all" ? undefined : filter;
}
