// 与服务端 browserBookmarksHttp.cn.ts 同一份 v1 文档；PUT 是整份替换，未知字段原样带回。
export interface BrowserBookmark {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly hosts: ReadonlyArray<string>;
  readonly profileId?: string;
  readonly pinToSidebar?: boolean;
}

export interface BrowserBookmarksDocument {
  readonly version: 1;
  readonly items: ReadonlyArray<BrowserBookmark>;
}

export const MAX_BOOKMARKS = 100;
const MAX_TITLE_CHARS = 60;

export const DEFAULT_BOOKMARKS: BrowserBookmarksDocument = {
  version: 1,
  items: [
    {
      id: "cn-x",
      title: "X",
      url: "https://x.com/home",
      hosts: ["x.com", "twitter.com"],
      pinToSidebar: true,
    },
  ],
};

function canonicalUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    parsed.hash = "";
    return parsed.href;
  } catch {
    return null;
  }
}

export function findBookmark(
  doc: BrowserBookmarksDocument,
  url: string,
): BrowserBookmark | undefined {
  const target = canonicalUrl(url);
  return target === null ? undefined : doc.items.find((item) => canonicalUrl(item.url) === target);
}

/** 已收藏就去掉，否则加在末尾；满 100 条或不是网页时返回 null。 */
export function toggleBookmark(
  doc: BrowserBookmarksDocument,
  page: { readonly url: string; readonly title: string },
  id: string,
): BrowserBookmarksDocument | null {
  const existing = findBookmark(doc, page.url);
  if (existing) return { version: 1, items: doc.items.filter((item) => item !== existing) };
  const url = canonicalUrl(page.url);
  if (url === null || doc.items.length >= MAX_BOOKMARKS) return null;
  const host = new URL(url).hostname.toLowerCase();
  const title = (page.title.trim() || host).slice(0, MAX_TITLE_CHARS);
  return { version: 1, items: [...doc.items, { id, title, url, hosts: [host] }] };
}

export function parseBookmarksResponse(
  raw: unknown,
): { readonly doc: BrowserBookmarksDocument; readonly degraded: boolean } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { version, items, degraded } = raw as Record<string, unknown>;
  if (version !== 1 || !Array.isArray(items)) return null;
  const valid = items.filter(
    (item): item is BrowserBookmark =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as BrowserBookmark).id === "string" &&
      typeof (item as BrowserBookmark).title === "string" &&
      typeof (item as BrowserBookmark).url === "string" &&
      Array.isArray((item as BrowserBookmark).hosts),
  );
  return { doc: { version: 1, items: valid }, degraded: degraded === true };
}
