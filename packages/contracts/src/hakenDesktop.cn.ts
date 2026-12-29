import * as Schema from "effect/Schema";

export const HAKEN_SETTINGS_PANES = ["general", "microphone", "transcriptions", "storage"] as const;
export const HakenSettingsPaneSchema = Schema.Literals(HAKEN_SETTINGS_PANES);
export type HakenSettingsPane = typeof HakenSettingsPaneSchema.Type;

export const HAKEN_TOOL_PAGES = [
  "selection-translation",
  "typed-lookup",
  "input-translation",
  "copy-translation",
  "web-translation",
  "vocabulary",
  "glossary",
  "launcher",
] as const;
export const HakenToolPageSchema = Schema.Literals(HAKEN_TOOL_PAGES);
export type HakenToolPage = typeof HakenToolPageSchema.Type;

export const HakenNativeLinkTargetSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("settings"),
    pane: HakenSettingsPaneSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("tool"),
    page: HakenToolPageSchema,
  }),
]);
export type HakenNativeLinkTarget = typeof HakenNativeLinkTargetSchema.Type;

export const HakenMeetingKindSchema = Schema.Literals(["transcript", "note"]);
export type HakenMeetingKind = typeof HakenMeetingKindSchema.Type;

export const HAKEN_MEETING_DEFAULT_LIMIT = 20;
export const HAKEN_MEETING_MAX_LIMIT = 100;
export const HAKEN_MEETING_MAX_OFFSET = 1_000_000;
export const HAKEN_MEETING_MAX_QUERY_CHARS = 200;
export const HAKEN_MEETING_ID_MAX_CHARS = 256;
// Leading alphanumeric prevents clap from treating an evidence ID as an option flag.
export const HAKEN_MEETING_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/%-]*$/;

export const HAKEN_TRANSLATE_MAX_LOOKUP_CHARS = 4000;
export const HAKEN_TRANSLATE_MAX_COMPOSE_CHARS = 2000;
export const HAKEN_TRANSLATE_MAX_CONTEXT_CHARS = 4000;

export const HakenMeetingListInputSchema = Schema.Struct({
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: HAKEN_MEETING_MAX_LIMIT })),
  ),
  offset: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: HAKEN_MEETING_MAX_OFFSET })),
  ),
  kind: Schema.optionalKey(HakenMeetingKindSchema),
  query: Schema.optionalKey(
    Schema.String.check(
      Schema.isMaxLength(HAKEN_MEETING_MAX_QUERY_CHARS),
      Schema.isPattern(/^[^\p{Cc}]*$/u),
    ),
  ),
});
export type HakenMeetingListInput = typeof HakenMeetingListInputSchema.Type;

export const HakenMeetingGetInputSchema = Schema.Struct({
  id: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(HAKEN_MEETING_ID_MAX_CHARS),
    Schema.isPattern(HAKEN_MEETING_ID_PATTERN),
  ),
});
export type HakenMeetingGetInput = typeof HakenMeetingGetInputSchema.Type;

export const HakenDesktopErrorCodeSchema = Schema.Literals([
  "unsupported_platform",
  "read_denied",
  "store_migration_required",
  "haken_missing",
  "haken_outdated",
  "haken_timeout",
  "haken_bad_output",
  "not_found",
  "invalid_input",
  "command_failed",
]);
export type HakenDesktopErrorCode = typeof HakenDesktopErrorCodeSchema.Type;

export const HakenMeetingSummarySchema = Schema.Struct({
  id: Schema.String,
  kind: HakenMeetingKindSchema,
  instance: Schema.String,
  title: Schema.NullOr(Schema.String),
  startedAt: Schema.String,
  endedAt: Schema.String,
  link: Schema.NullOr(Schema.String),
  excerpt: Schema.NullOr(Schema.String),
});
export type HakenMeetingSummary = typeof HakenMeetingSummarySchema.Type;

export const HakenMeetingNoteSectionKindSchema = Schema.Literals([
  "topics",
  "decisions",
  "action_items",
  "open_questions",
  "key_statements",
  "terms",
]);
export type HakenMeetingNoteSectionKind = typeof HakenMeetingNoteSectionKindSchema.Type;

export const HakenMeetingNoteItemSchema = Schema.Struct({
  title: Schema.optionalKey(Schema.String),
  text: Schema.String,
  owner: Schema.optionalKey(Schema.String),
  heard: Schema.optionalKey(Schema.Array(Schema.String)),
  timestampSeconds: Schema.optionalKey(Schema.Number),
  endSeconds: Schema.optionalKey(Schema.Number),
});
export type HakenMeetingNoteItem = typeof HakenMeetingNoteItemSchema.Type;

export const HakenMeetingNoteSectionSchema = Schema.Struct({
  kind: HakenMeetingNoteSectionKindSchema,
  items: Schema.Array(HakenMeetingNoteItemSchema),
});
export type HakenMeetingNoteSection = typeof HakenMeetingNoteSectionSchema.Type;

export const HakenMeetingDetailSchema = Schema.Struct({
  id: Schema.String,
  kind: HakenMeetingKindSchema,
  instance: Schema.String,
  title: Schema.NullOr(Schema.String),
  startedAt: Schema.String,
  endedAt: Schema.String,
  link: Schema.NullOr(Schema.String),
  body: Schema.NullOr(Schema.String),
  noteSections: Schema.Array(HakenMeetingNoteSectionSchema),
  hasUnparsedStructured: Schema.Boolean,
});
export type HakenMeetingDetail = typeof HakenMeetingDetailSchema.Type;

export const HakenMeetingListResultSchema = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    items: Schema.Array(HakenMeetingSummarySchema),
    limit: Schema.Int,
    offset: Schema.Int,
    hasMore: Schema.Boolean,
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    code: HakenDesktopErrorCodeSchema,
    message: Schema.String,
  }),
]);
export type HakenMeetingListResult = typeof HakenMeetingListResultSchema.Type;

export const HakenMeetingDetailResultSchema = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    meeting: HakenMeetingDetailSchema,
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    code: HakenDesktopErrorCodeSchema,
    message: Schema.String,
  }),
]);
export type HakenMeetingDetailResult = typeof HakenMeetingDetailResultSchema.Type;

export const HakenMeetingStatusResultSchema = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    active: Schema.Boolean,
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    code: HakenDesktopErrorCodeSchema,
    message: Schema.String,
  }),
]);
export type HakenMeetingStatusResult = typeof HakenMeetingStatusResultSchema.Type;

export const HakenTranslateDirectionSchema = Schema.Literals(["zh_to_en", "en_to_zh"]);
export type HakenTranslateDirection = typeof HakenTranslateDirectionSchema.Type;

export const HakenTranslateInputSchema = Schema.Struct({
  direction: HakenTranslateDirectionSchema,
  text: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(HAKEN_TRANSLATE_MAX_LOOKUP_CHARS),
  ),
  context: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(HAKEN_TRANSLATE_MAX_CONTEXT_CHARS)),
  ),
});
export type HakenTranslateInput = typeof HakenTranslateInputSchema.Type;

export const HakenComposeToneSchema = Schema.Literals(["casual", "neutral", "formal", "concise"]);
export type HakenComposeTone = typeof HakenComposeToneSchema.Type;

export const HakenComposeOptionSchema = Schema.Struct({
  tone: HakenComposeToneSchema,
  text: Schema.String,
  noteZh: Schema.String,
});
export type HakenComposeOption = typeof HakenComposeOptionSchema.Type;

export const HakenComposeExpressionSchema = Schema.Struct({
  en: Schema.String,
  zh: Schema.String,
});
export type HakenComposeExpression = typeof HakenComposeExpressionSchema.Type;

export const HakenLookupPhoneticSchema = Schema.Struct({
  accent: Schema.String,
  ipa: Schema.String,
  composed: Schema.Boolean,
});
export type HakenLookupPhonetic = typeof HakenLookupPhoneticSchema.Type;

export const HakenLookupSenseSchema = Schema.Struct({
  pos: Schema.String,
  glossZh: Schema.NullOr(Schema.String),
  glossEn: Schema.NullOr(Schema.String),
});
export type HakenLookupSense = typeof HakenLookupSenseSchema.Type;

export const HakenTranslateErrorCodeSchema = Schema.Literals([
  "translation_busy",
  "unsupported_platform",
  "invalid_input",
  "store_migration_required",
  "haken_missing",
  "haken_outdated",
  "haken_timeout",
  "haken_bad_output",
  "lookup_denied",
  "study_no_result",
  "study_unavailable",
  "study_invalid_input",
  "compose_task_off",
  "compose_denied",
  "compose_quota",
  "compose_timeout",
  "compose_failed",
  "command_failed",
]);
export type HakenTranslateErrorCode = typeof HakenTranslateErrorCodeSchema.Type;

export const HakenTranslatePayloadSchema = Schema.Union([
  Schema.Struct({
    direction: Schema.Literal("zh_to_en"),
    options: Schema.Array(HakenComposeOptionSchema),
    expressions: Schema.Array(HakenComposeExpressionSchema),
    provider: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    direction: Schema.Literal("en_to_zh"),
    kind: Schema.String,
    text: Schema.String,
    translation: Schema.NullOr(Schema.String),
    translationProvider: Schema.NullOr(Schema.String),
    headword: Schema.NullOr(Schema.String),
    dictionaryExcerpt: Schema.NullOr(Schema.String),
    phonetics: Schema.Array(HakenLookupPhoneticSchema),
    senses: Schema.Array(HakenLookupSenseSchema),
    unavailableCodes: Schema.Array(Schema.String),
  }),
]);
export type HakenTranslatePayload = typeof HakenTranslatePayloadSchema.Type;

export const HakenTranslateResultSchema = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    result: HakenTranslatePayloadSchema,
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    code: HakenTranslateErrorCodeSchema,
    message: Schema.String,
  }),
]);
export type HakenTranslateResult = typeof HakenTranslateResultSchema.Type;

export const HakenOpenNativeErrorCodeSchema = Schema.Literals([
  "unsupported_platform",
  "invalid_input",
  "open_failed",
]);
export type HakenOpenNativeErrorCode = typeof HakenOpenNativeErrorCodeSchema.Type;

export const HakenOpenNativeResultSchema = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    url: Schema.String,
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    code: HakenOpenNativeErrorCodeSchema,
    message: Schema.String,
  }),
]);
export type HakenOpenNativeResult = typeof HakenOpenNativeResultSchema.Type;

export interface DesktopHakenBridge {
  listMeetings: (input?: HakenMeetingListInput) => Promise<HakenMeetingListResult>;
  getMeeting: (input: HakenMeetingGetInput) => Promise<HakenMeetingDetailResult>;
  getMeetingStatus: () => Promise<HakenMeetingStatusResult>;
  translate: (input: HakenTranslateInput) => Promise<HakenTranslateResult>;
  openNative: (target: HakenNativeLinkTarget) => Promise<HakenOpenNativeResult>;
}
