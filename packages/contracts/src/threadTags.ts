import { canonicalJsonDigest } from "./canonicalDigest.ts";
import type { ThreadId } from "./baseSchemas.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Tags match by exact spelling and case after trimming. */
export const ThreadTag = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.makeFilter((value) =>
    /[\p{Cc}]/u.test(value) ? "A thread tag must be a single line of text." : true,
  ),
);
export type ThreadTag = typeof ThreadTag.Type;

/** Tags read back from storage or a peer. Lenient so a later tag rule never fails a whole thread. */
export const StoredThreadTags = Schema.Array(Schema.String).pipe(
  Schema.catchDecoding(() => Effect.succeedSome([])),
);

export const RESEARCH_TAG_PREFIX = "cn:research:";
export const researchTagFor = (id: ThreadId) => `${RESEARCH_TAG_PREFIX}${canonicalJsonDigest(id)}`;

export const COMPANY_MARKER_TAG = "cn:company";
const COMPANY_TAGS = new Set([
  COMPANY_MARKER_TAG,
  "etech",
  "cn:auto:etech",
  "cn:auto-visible:etech",
]);
export const carriesCompanyData = (tags: readonly string[]) =>
  tags.some((tag) => COMPANY_TAGS.has(tag.trim().toLowerCase()));
