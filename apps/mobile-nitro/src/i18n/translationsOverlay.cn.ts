// apps/mobile 的 fork 自有译文（translations-cn/），translations/ 与上游 TAG 逐字一致；同键以上游为准。
const CN_CATALOGS: Readonly<Record<string, () => Promise<{ readonly default: unknown }>>> = {
  es: () => import("../../../mobile/src/i18n/translations-cn/es.json", { with: { type: "json" } }),
  zh: () => import("../../../mobile/src/i18n/translations-cn/zh.json", { with: { type: "json" } }),
  "pt-BR": () =>
    import("../../../mobile/src/i18n/translations-cn/pt-BR.json", { with: { type: "json" } }),
  fr: () => import("../../../mobile/src/i18n/translations-cn/fr.json", { with: { type: "json" } }),
  de: () => import("../../../mobile/src/i18n/translations-cn/de.json", { with: { type: "json" } }),
  ja: () => import("../../../mobile/src/i18n/translations-cn/ja.json", { with: { type: "json" } }),
  ko: () => import("../../../mobile/src/i18n/translations-cn/ko.json", { with: { type: "json" } }),
  pl: () => import("../../../mobile/src/i18n/translations-cn/pl.json", { with: { type: "json" } }),
  ru: () => import("../../../mobile/src/i18n/translations-cn/ru.json", { with: { type: "json" } }),
  sv: () => import("../../../mobile/src/i18n/translations-cn/sv.json", { with: { type: "json" } }),
};

export function withCnTranslations(
  load: (locale: string) => Promise<unknown>,
): (locale: string) => Promise<unknown> {
  return async (locale) => {
    const [upstream, overlay] = await Promise.all([load(locale), CN_CATALOGS[locale]?.()]);
    return { ...asCatalog(overlay?.default), ...asCatalog(upstream) };
  };
}

const asCatalog = (value: unknown) => (typeof value === "object" && value !== null ? value : {});
