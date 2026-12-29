import type {
  HakenComposeTone,
  HakenDesktopErrorCode,
  HakenMeetingNoteSectionKind,
  HakenOpenNativeErrorCode,
  HakenSettingsPane,
  HakenToolPage,
  HakenTranslateErrorCode,
} from "@t3tools/contracts/hakenDesktop.cn";
import { useGT } from "gt-react";

export type HakenDesktopCopy = ReturnType<typeof useHakenDesktopCopy>;

export function useHakenDesktopCopy() {
  const gt = useGT();
  const translateBusyNote = gt`Previous translation is still running; wait for it to finish before submitting again.`;
  return {
    pageTitle: gt`Meetings & Translation`,
    unsupportedTitle: gt`Available only in the macOS desktop app`,
    unsupportedDescription: gt`Web, mobile, and non-macOS clients do not read local haken meetings or launch native tools.`,

    tabMeetings: gt({ context: "haken settings tab" })`Meetings`,
    tabTranslation: gt({ context: "haken settings tab" })`Translation`,
    tabNative: gt({ context: "haken settings tab" })`Native`,

    recordingStatusTitle: gt`Meeting capture`,
    recordingIdle: gt({ context: "meeting recording state" })`Not recording`,
    recordingActive: gt({ context: "meeting recording state" })`Recording`,
    recordingUnknown: gt({ context: "meeting recording state" })`Not checked`,
    refreshStatus: gt`Refresh status`,
    checkingStatus: gt`Checking…`,
    recordingControlNote: gt`Start, stop, audio sources, and live captions stay in the macOS menu bar tray.`,

    loadMeetings: gt`Load meetings`,
    reloadMeetings: gt`Refresh list`,
    loadingMeetings: gt`Loading meetings…`,
    filterAll: gt({ context: "meeting filter" })`All`,
    filterTranscript: gt({ context: "meeting filter" })`Transcripts`,
    filterNote: gt({ context: "meeting filter" })`Notes`,
    searchPlaceholder: gt`Search title or content`,
    searchButton: gt`Search`,
    emptyPromptTitle: gt`Meetings not loaded yet`,
    emptyPromptDescription: gt`Choose Load meetings to read the meeting history on this Mac.`,
    emptyListTitle: gt`No matching meetings`,
    emptyListDescription: gt`Try another filter or search query.`,
    readDeniedTitle: gt`Meeting access is off`,
    readDeniedDescription: gt`Previous results were cleared. Check global and voice access in Haken before retrying.`,
    statusTitle: gt`Recording status`,
    copyFailed: gt`Could not copy. Select the translation and copy it manually.`,
    untitledMeeting: gt`Untitled meeting`,
    untitledMeetingAt: (time: string) => gt`Untitled meeting · ${{ time }}`,
    untitledNote: gt`Meeting note`,
    untitledNoteAt: (time: string) => gt`Meeting note · ${{ time }}`,
    kindTranscript: gt({ context: "meeting entry kind" })`Transcript`,
    kindNote: gt({ context: "meeting entry kind" })`Note`,
    prevPage: gt`Previous`,
    nextPage: gt`Next`,
    pageLabel: (page: number) => gt`Page ${{ page }}`,
    selectMeetingHint: gt`Select a meeting to read its content.`,
    loadingDetail: gt`Loading meeting…`,
    retry: gt`Retry`,
    noBody: gt`No readable content for this entry.`,
    unparsedNote: gt`This note could not be parsed into readable sections.`,
    partialUnparsedNote: gt`Some fields in this note could not be parsed and are not shown.`,
    termHeardLabel: (terms: string) => gt`Heard as: ${{ terms }}`,
    noteHeadings: {
      topics: gt({ context: "meeting note section" })`Topics`,
      decisions: gt({ context: "meeting note section" })`Decisions`,
      action_items: gt({ context: "meeting note section" })`Action items`,
      open_questions: gt({ context: "meeting note section" })`Open questions`,
      key_statements: gt({ context: "meeting note section" })`Key statements`,
      terms: gt({ context: "meeting note section" })`Terms`,
    } satisfies Readonly<Record<HakenMeetingNoteSectionKind, string>>,

    directionLabel: gt`Translation direction`,
    directionZhToEn: gt`Chinese → English`,
    directionEnToZh: gt`English → Chinese`,
    translateInputLabel: gt`Text to translate`,
    translateZhPlaceholder: gt`Enter Chinese text to translate into natural English…`,
    translateEnPlaceholder: gt`Enter an English word, phrase, or sentence…`,
    translateContextLabel: gt`Replying to or quoting (optional)`,
    translateContextPlaceholder: gt`Paste the original post for topic and references (output stays casual, not formal email)…`,
    translateSubmit: gt`Translate`,
    translating: gt`Translating…`,
    translateBusyNote,
    translateEmpty: gt`Enter text to translate first.`,
    translateTooLong: (max: number) => gt`Keep input within ${{ max }} characters.`,
    copy: gt({ context: "verb, copy text" })`Copy`,
    copied: gt({ context: "copy confirmation" })`Copied`,
    expressionsHeading: gt`Useful expressions`,
    phoneticsHeading: gt`Phonetics`,
    sensesHeading: gt`Definitions`,
    dictionaryExcerptHeading: gt`Dictionary excerpt`,
    machineTranslationMissing: gt`No machine translation returned; showing dictionary entries.`,
    browserStudyLinkLabel: gt`Browser lookup & userscript settings`,
    openBrowserSettings: gt`Open Browser settings`,

    tones: {
      casual: gt({ context: "translation tone" })`Casual`,
      neutral: gt({ context: "translation tone" })`Neutral`,
      formal: gt({ context: "translation tone" })`Formal`,
      concise: gt({ context: "translation tone" })`Concise`,
    } satisfies Readonly<Record<HakenComposeTone, string>>,

    nativeSettingsSectionTitle: gt`Capture & permissions`,
    nativeToolsSectionTitle: gt`Desktop tools`,
    openNative: gt({ context: "verb, open native page" })`Open`,
    nativeArrivalNote: gt`These tools open on your Mac. If the requested page does not appear, use T3 in the menu bar.`,
    trayFallbackHint: gt`Open the page from T3 in the Mac menu bar instead.`,

    settingsPanes: {
      microphone: {
        title: gt`Microphone & recording`,
        description: gt`Permissions, detection, and capture options.`,
      },
      transcriptions: {
        title: gt`Transcriptions`,
        description: gt`Local speech recognition and language settings.`,
      },
      storage: {
        title: gt`Storage`,
        description: gt`Meeting archives and local data usage.`,
      },
      general: {
        title: gt`General`,
        description: gt`Login item, language, and base behavior.`,
      },
    } satisfies Readonly<
      Record<HakenSettingsPane, { readonly title: string; readonly description: string }>
    >,
    toolPages: {
      "selection-translation": {
        title: gt`Selection translation`,
        description: gt`⌥D lookup and translation panel.`,
      },
      "typed-lookup": {
        title: gt`Typed lookup`,
        description: gt`⌥A manual lookup window.`,
      },
      "input-translation": {
        title: gt`Input box translation`,
        description: gt`⌥I inline input translation.`,
      },
      "copy-translation": {
        title: gt`Copy to translate`,
        description: gt`Double-press ⌘C to translate.`,
      },
      "web-translation": {
        title: gt`Web page translation`,
        description: gt`Browser bilingual translation settings.`,
      },
      vocabulary: {
        title: gt`Vocabulary book`,
        description: gt`Browse saved words.`,
      },
      glossary: {
        title: gt`Glossary`,
        description: gt`Manage custom terminology.`,
      },
      launcher: {
        title: gt`Launcher & clipboard`,
        description: gt`App launcher and clipboard history.`,
      },
    } satisfies Readonly<
      Record<HakenToolPage, { readonly title: string; readonly description: string }>
    >,
    errors: {
      unsupported_platform: gt`Available only in the macOS desktop app.`,
      read_denied: gt`haken voice switch is off (exit 9).`,
      store_migration_required: gt`haken data store requires migration before reading. Upgrade or migrate haken first.`,
      haken_missing: gt`haken CLI was not found on this Mac.`,
      haken_outdated: gt`Local haken version is too old; update it and retry.`,
      haken_timeout: gt`Timed out waiting for haken.`,
      haken_bad_output: gt`haken returned an unrecognized response.`,
      not_found: gt`Meeting was not found.`,
      invalid_input: gt`Invalid request parameters.`,
      command_failed: gt`Failed to read from haken.`,
    } satisfies Readonly<Record<HakenDesktopErrorCode, string>>,
    translateErrors: {
      translation_busy: translateBusyNote,
      unsupported_platform: gt`Available only in the macOS desktop app.`,
      invalid_input: gt`Invalid translation input.`,
      store_migration_required: gt`haken data store requires migration before reading. Upgrade or migrate haken first.`,
      haken_missing: gt`haken CLI was not found on this Mac.`,
      haken_outdated: gt`Local haken version is too old; update it and retry.`,
      haken_timeout: gt`Translation timed out.`,
      haken_bad_output: gt`haken returned an invalid translation result.`,
      lookup_denied: gt`haken lookup switch is off.`,
      study_no_result: gt`No translation or dictionary entry was found.`,
      study_unavailable: gt`Translation is currently unavailable in haken.`,
      study_invalid_input: gt`Translation input was rejected by haken.`,
      compose_task_off: gt`No model is configured for English composition in haken.`,
      compose_denied: gt`haken denied this composition request under privacy switches.`,
      compose_quota: gt`haken composition quota has been reached.`,
      compose_timeout: gt`English composition timed out.`,
      compose_failed: gt`Could not produce a usable English translation.`,
      command_failed: gt`Failed to run haken translation.`,
    } satisfies Readonly<Record<HakenTranslateErrorCode, string>>,
    openErrors: {
      unsupported_platform: gt`Opening native pages requires macOS desktop.`,
      invalid_input: gt`This link is not allowed.`,
      open_failed: gt`Could not open the native haken page.`,
    } satisfies Readonly<Record<HakenOpenNativeErrorCode, string>>,
  };
}
