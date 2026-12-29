import { assert, describe, it } from "vite-plus/test";

import {
  createRequestGate,
  formatMeetingStartTime,
  formatMeetingTimeRangeLabel,
  formatMeetingTimestamp,
  isHakenDesktopSupported,
  meetingBodyText,
  meetingKindParam,
  meetingListStateFromResult,
  NATIVE_SETTINGS_PANES,
  NATIVE_TOOL_PAGES,
} from "./hakenDesktop.logic";

describe("isHakenDesktopSupported", () => {
  it("enables the surface only on macOS Electron with the typed bridge", () => {
    assert.isTrue(
      isHakenDesktopSupported({ electron: true, platform: "MacIntel", hasBridge: true }),
    );
    assert.isFalse(
      isHakenDesktopSupported({ electron: false, platform: "MacIntel", hasBridge: true }),
    );
    assert.isFalse(isHakenDesktopSupported({ electron: true, platform: "Win32", hasBridge: true }));
    assert.isFalse(
      isHakenDesktopSupported({ electron: true, platform: "Linux x86_64", hasBridge: true }),
    );
    assert.isFalse(
      isHakenDesktopSupported({ electron: true, platform: "MacIntel", hasBridge: false }),
    );
  });
});

describe("createRequestGate", () => {
  it("drops stale meeting and translation responses after input or selection changes", () => {
    const gate = createRequestGate();
    const first = gate.next();
    const second = gate.next();
    assert.isFalse(gate.isCurrent(first));
    assert.isTrue(gate.isCurrent(second));
    gate.invalidate();
    assert.isFalse(gate.isCurrent(second));
  });
});

describe("meetingListStateFromResult", () => {
  it("distinguishes read_denied from empty list", () => {
    assert.deepEqual(
      meetingListStateFromResult({ ok: false, code: "read_denied", message: "voice off" }),
      { status: "read_denied" },
    );
    assert.deepEqual(
      meetingListStateFromResult({ ok: true, items: [], limit: 20, offset: 0, hasMore: false }),
      { status: "empty" },
    );
    assert.deepEqual(
      meetingListStateFromResult({ ok: false, code: "haken_missing", message: "missing" }),
      { status: "error", code: "haken_missing" },
    );
  });

  it("maps filter and body helpers safely", () => {
    assert.equal(meetingKindParam("all"), undefined);
    assert.equal(meetingKindParam("transcript"), "transcript");
    assert.equal(meetingKindParam("note"), "note");
    assert.equal(
      meetingBodyText({
        id: "m-1",
        kind: "transcript",
        instance: "app",
        title: "Sync",
        startedAt: "2026-12-28T00:00:00Z",
        endedAt: "2026-12-28T00:30:00Z",
        link: null,
        body: "   ",
        noteSections: [],
        hasUnparsedStructured: false,
      }),
      null,
    );
  });
});

describe("native catalogs", () => {
  it("exposes exact settings panes and tool pages without diagnostics or clipboard alias", () => {
    assert.deepEqual(NATIVE_SETTINGS_PANES, ["microphone", "transcriptions", "storage", "general"]);
    assert.isFalse((NATIVE_TOOL_PAGES as ReadonlyArray<string>).includes("clipboard"));
    assert.isFalse((NATIVE_TOOL_PAGES as ReadonlyArray<string>).includes("diagnostics"));
  });
});

describe("meeting timestamp formatting", () => {
  it("formats valid seconds and start-time fallbacks cleanly", () => {
    assert.equal(formatMeetingTimestamp(0), "00:00");
    assert.equal(formatMeetingTimestamp(65), "01:05");
    assert.equal(formatMeetingTimestamp(3661), "01:01:01");
    assert.equal(formatMeetingTimestamp(-1), null);
    assert.equal(formatMeetingTimestamp(Number.NaN), null);
    assert.equal(formatMeetingTimeRangeLabel(65, 185), "01:05 – 03:05");
    assert.equal(formatMeetingTimeRangeLabel(65, 65), "01:05");
    assert.equal(formatMeetingStartTime("invalid", "zh"), null);
    assert.isString(formatMeetingStartTime("2026-12-28T02:00:00Z", "zh"));
  });
});
