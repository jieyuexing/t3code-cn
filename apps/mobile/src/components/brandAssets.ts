import Constants from "expo-constants";

import { isYuezhanBrand } from "../lib/appBrand.cn";

const appVariant = Constants.expoConfig?.extra?.appVariant;

export const T3_CODE_BRAND_MARK_SOURCE = isYuezhanBrand
  ? require("../../assets/brand-yuezhan/app-mark.png")
  : appVariant === "development"
    ? require("../../../../assets/dev/blueprint-web-apple-touch-180.png")
    : appVariant === "preview"
      ? require("../../../../assets/nightly/nightly-web-apple-touch-180.png")
      : require("../../../../assets/prod/t3-black-web-apple-touch-180.png");
