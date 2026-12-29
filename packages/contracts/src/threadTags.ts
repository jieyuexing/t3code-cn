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

const AUTO_TAG_PREFIXES = ["cn:auto:", "cn:auto-visible:"];
const OWN_RECORD_PREFIXES = ["cn:untag:", "cn:grouped:"];

/** 分叉和子会话不带走旧自动分类、撤标与归组记录；旧公司信号归一成后台标记。 */
export const inheritedThreadTags = (tags: readonly string[]) => {
  const keys = tags.map((tag) => tag.trim().toLowerCase());
  const autoValues = new Set(
    keys.flatMap((key) =>
      AUTO_TAG_PREFIXES.filter((prefix) => key.startsWith(prefix)).map((prefix) =>
        key.slice(prefix.length),
      ),
    ),
  );
  const kept = tags.filter((_, index) => {
    const key = keys[index]!;
    return !(
      autoValues.has(key) ||
      COMPANY_TAGS.has(key) ||
      [...AUTO_TAG_PREFIXES, ...OWN_RECORD_PREFIXES].some((prefix) => key.startsWith(prefix))
    );
  });
  return carriesCompanyData(tags) ? [...kept, COMPANY_MARKER_TAG] : kept;
};
