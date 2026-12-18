// fork 自有译文放在 translations-cn/，translations/ 与上游 TAG 逐字一致；同键以上游为准。
// 与上游目录一样按需 require，只加载当前语言。
const CN_CATALOGS: Readonly<Record<string, () => unknown>> = {
  es: () => require("./translations-cn/es.json"),
  zh: () => require("./translations-cn/zh.json"),
  "pt-BR": () => require("./translations-cn/pt-BR.json"),
  fr: () => require("./translations-cn/fr.json"),
  de: () => require("./translations-cn/de.json"),
  ja: () => require("./translations-cn/ja.json"),
  ko: () => require("./translations-cn/ko.json"),
  pl: () => require("./translations-cn/pl.json"),
  ru: () => require("./translations-cn/ru.json"),
  sv: () => require("./translations-cn/sv.json"),
};

export function withCnTranslations(
  load: (locale: string) => Promise<unknown>,
): (locale: string) => Promise<unknown> {
  return async (locale) => ({
    ...asCatalog(CN_CATALOGS[locale]?.()),
    ...asCatalog(await load(locale)),
  });
}

const asCatalog = (value: unknown) => (typeof value === "object" && value !== null ? value : {});
