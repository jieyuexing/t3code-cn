import { carriesCompanyData, COMPANY_MARKER_TAG } from "@t3tools/contracts/threadTags";

export const COMPANY_TAG = "ETECH";
export const COMPANY_TAG_KEY = COMPANY_TAG.toLowerCase();
export const COMPANY_GROUPED_TAG = `cn:grouped:${COMPANY_TAG_KEY}`;

/**
 * 后台标记只增不减。写归组记录、旧公司标签或旧自动标记时在同一次更新里补上它，
 * 单独写标记失败或旧客户端漏发都不丢保护。
 */
export function applyThreadTagSet(
  current: ReadonlyArray<string>,
  tag: string,
  tagged: boolean,
): ReadonlyArray<string> {
  const key = tag.trim().toLowerCase();
  if (!tagged && key === COMPANY_MARKER_TAG) return current;
  const next = tagged
    ? current.includes(tag)
      ? current
      : [...current, tag]
    : current.filter((item) => item !== tag);
  const touchesCompanyTag =
    key !== COMPANY_MARKER_TAG &&
    (key === COMPANY_GROUPED_TAG || carriesCompanyData([tag])) &&
    (tagged || current.includes(tag));
  return touchesCompanyTag && !next.some((item) => item.trim().toLowerCase() === COMPANY_MARKER_TAG)
    ? [...next, COMPANY_MARKER_TAG]
    : next;
}
