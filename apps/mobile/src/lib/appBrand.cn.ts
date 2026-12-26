import Constants from "expo-constants";
import { getLocale, useLocale } from "gt-react-native";
import { Platform } from "react-native";

import { hasStoreListingFor, YUEZHAN_BRAND, yuezhanNameFor } from "./brand.cn";

/** 自建安卓发行版用独立品牌「月栈」；其余构建沿用上游名称和素材。 */
export const isYuezhanBrand = Constants.expoConfig?.extra?.brand === YUEZHAN_BRAND;

export const hasStoreListing = hasStoreListingFor(Constants.expoConfig?.extra?.brand, Platform.OS);

function nameFor(locale: string): string {
  return isYuezhanBrand ? yuezhanNameFor(locale) : "T3 Code";
}

export function appName(): string {
  return nameFor(getLocale());
}

export function useAppName(): string {
  return nameFor(useLocale());
}

/** 小组件等窄处用的短名。 */
export function shortAppName(locale: string): string {
  return isYuezhanBrand ? nameFor(locale) : "T3";
}
