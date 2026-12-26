export const COMPANY_TAG = "ETECH";
export const COMPANY_TAG_KEY = COMPANY_TAG.toLowerCase();
export const COMPANY_MARKER_TAG = "cn:company";

/** 增删可见的公司标签时在同一次更新里补后台标记，客户端漏发标记也不丢保护。 */
export function applyThreadTagSet(
  current: ReadonlyArray<string>,
  tag: string,
  tagged: boolean,
): ReadonlyArray<string> {
  const next = tagged
    ? current.includes(tag)
      ? current
      : [...current, tag]
    : current.filter((item) => item !== tag);
  const touchesCompanyTag =
    tag.trim().toLowerCase() === COMPANY_TAG_KEY && (tagged || current.includes(tag));
  return touchesCompanyTag && !next.some((item) => item.trim().toLowerCase() === COMPANY_MARKER_TAG)
    ? [...next, COMPANY_MARKER_TAG]
    : next;
}
