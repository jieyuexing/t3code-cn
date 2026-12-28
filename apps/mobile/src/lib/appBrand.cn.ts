import Constants from "expo-constants";
import { Platform } from "react-native";

import { hasStoreListingFor, YUEZHAN_APP_NAME, YUEZHAN_BRAND } from "./brand.cn";

/** 只有自建安卓发行版为真；公开分发不能用上游名称和素材，其余构建照旧沿用。 */
export const isYuezhanBrand = Constants.expoConfig?.extra?.brand === YUEZHAN_BRAND;

export const hasStoreListing = hasStoreListingFor(Constants.expoConfig?.extra?.brand, Platform.OS);

export function appName(): string {
  return isYuezhanBrand ? YUEZHAN_APP_NAME : "T3 Code";
}

// oxlint-disable-next-line t3code/no-hookless-use-function -- 只返回固定字符串，没有可重建的值；保留名称免得改动十余个上游文件
export function useAppName(): string {
  return appName();
}

/** 小组件等窄处用的短名。 */
export function shortAppName(): string {
  return isYuezhanBrand ? YUEZHAN_APP_NAME : "T3";
}
