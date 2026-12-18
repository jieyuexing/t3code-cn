import { loadOptionalChunk } from "../lib/chunkReloadGuard";
import { DEFAULT_LOCALE } from "./locales";

// fork 自有译文放在 translations-cn/，translations/ 与上游 TAG 逐字一致；同键以上游为准。
export function withCnTranslations(
  load: (locale: string) => Promise<unknown>,
): (locale: string) => Promise<unknown> {
  return async (locale) => {
    const [upstream, overlay] = await Promise.all([load(locale), loadOverlay(locale)]);
    return { ...asCatalog(overlay), ...asCatalog(upstream) };
  };
}

async function loadOverlay(locale: string): Promise<unknown> {
  if (locale === DEFAULT_LOCALE) return {};
  const module: { default: unknown } = await loadOptionalChunk(
    () => import(`./translations-cn/${locale}.json`),
  );
  return module.default;
}

const asCatalog = (value: unknown) => (typeof value === "object" && value !== null ? value : {});
