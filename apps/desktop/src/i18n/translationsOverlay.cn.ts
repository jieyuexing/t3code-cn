// fork 自有译文按需加载，同键以上游为准。
const CN_CATALOGS: Readonly<Record<string, () => Promise<{ readonly default: unknown }>>> = {
  de: () => import("./translations-cn/de.json", { with: { type: "json" } }),
  es: () => import("./translations-cn/es.json", { with: { type: "json" } }),
  fr: () => import("./translations-cn/fr.json", { with: { type: "json" } }),
  ja: () => import("./translations-cn/ja.json", { with: { type: "json" } }),
  ko: () => import("./translations-cn/ko.json", { with: { type: "json" } }),
  pl: () => import("./translations-cn/pl.json", { with: { type: "json" } }),
  "pt-BR": () => import("./translations-cn/pt-BR.json", { with: { type: "json" } }),
  ru: () => import("./translations-cn/ru.json", { with: { type: "json" } }),
  sv: () => import("./translations-cn/sv.json", { with: { type: "json" } }),
  zh: () => import("./translations-cn/zh.json", { with: { type: "json" } }),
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
