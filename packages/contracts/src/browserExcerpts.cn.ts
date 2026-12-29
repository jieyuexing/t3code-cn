import * as Schema from "effect/Schema";

export const BROWSER_EXCERPT_MAX_TEXT = 8_000;
export const BROWSER_EXCERPT_MAX_URL = 4_096;
export const BROWSER_EXCERPT_MAX_TITLE = 1_024;

const url = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(BROWSER_EXCERPT_MAX_URL));
const text = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(BROWSER_EXCERPT_MAX_TEXT),
);
const privacy = Schema.Literals(["local_only", "private"]);

export const BrowserExcerptGuestSchema = Schema.Struct({
  guestId: Schema.Int.check(Schema.isGreaterThan(0)),
  pageUrl: url,
});
export type BrowserExcerptGuest = typeof BrowserExcerptGuestSchema.Type;

const token = Schema.String.check(Schema.isPattern(/^[0-9a-f-]{36}$/u));
export const BrowserExcerptCancelInputSchema = Schema.Struct({ token });
export const BrowserExcerptSaveInputSchema = Schema.Struct({
  ...BrowserExcerptGuestSchema.fields,
  token,
  privacy,
});
export type BrowserExcerptSaveInput = typeof BrowserExcerptSaveInputSchema.Type;

const failure = Schema.Struct({
  ok: Schema.Literal(false),
  code: Schema.Literals([
    "unsupported_platform",
    "unavailable_page",
    "page_changed",
    "selection_changed",
    "selection_expired",
    "invalid_range",
    "excerpt_changed",
    "blocked_site",
    "incognito",
    "no_selection",
    "protected_selection",
    "too_large",
    "missing",
    "outdated",
    "migration_required",
    "read_denied",
    "rejected",
    "timeout",
    "output_limit",
    "bad_output",
    "failed",
  ]),
});
export type BrowserExcerptErrorCode = typeof failure.Type.code;

const title = Schema.String.check(Schema.isMaxLength(BROWSER_EXCERPT_MAX_TITLE));
export const BrowserExcerptPrepareResultSchema = Schema.Union([
  failure,
  Schema.Struct({ ok: Schema.Literal(true), token, title, url, text }),
]);
export type BrowserExcerptPrepareResult = typeof BrowserExcerptPrepareResultSchema.Type;

export const BrowserExcerptTimestampSchema = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/u),
);
export const BrowserExcerptRangeSchema = Schema.Struct({
  from: BrowserExcerptTimestampSchema,
  to: BrowserExcerptTimestampSchema,
});
export type BrowserExcerptRange = typeof BrowserExcerptRangeSchema.Type;

export const BrowserExcerptSaveResultSchema = Schema.Union([
  failure,
  Schema.Struct({
    ok: Schema.Literal(true),
    status: Schema.Literals(["saved", "unchanged"]),
    privacy,
  }),
]);
export type BrowserExcerptSaveResult = typeof BrowserExcerptSaveResultSchema.Type;

const excerpt = Schema.Struct({
  key: Schema.String,
  title,
  url,
  savedAt: BrowserExcerptTimestampSchema,
  text: Schema.NullOr(text),
});
export type BrowserExcerpt = typeof excerpt.Type;

export const BrowserExcerptListResultSchema = Schema.Union([
  failure,
  Schema.Struct({ ok: Schema.Literal(true), excerpts: Schema.Array(excerpt) }),
]);
export type BrowserExcerptListResult = typeof BrowserExcerptListResultSchema.Type;

export const BrowserExcerptReadInputSchema = Schema.Struct({
  key: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
  savedAt: BrowserExcerptTimestampSchema,
});
export type BrowserExcerptReadInput = typeof BrowserExcerptReadInputSchema.Type;
export const BrowserExcerptReadResultSchema = Schema.Union([
  failure,
  Schema.Struct({ ok: Schema.Literal(true), excerpt: Schema.Struct({ ...excerpt.fields, text }) }),
]);
export type BrowserExcerptReadResult = typeof BrowserExcerptReadResultSchema.Type;

export interface DesktopBrowserExcerptsBridge {
  prepare(input: BrowserExcerptGuest): Promise<BrowserExcerptPrepareResult>;
  cancel(input: typeof BrowserExcerptCancelInputSchema.Type): Promise<void>;
  save(input: BrowserExcerptSaveInput): Promise<BrowserExcerptSaveResult>;
  list(range?: BrowserExcerptRange): Promise<BrowserExcerptListResult>;
  readForQuote(input: BrowserExcerptReadInput): Promise<BrowserExcerptReadResult>;
}
