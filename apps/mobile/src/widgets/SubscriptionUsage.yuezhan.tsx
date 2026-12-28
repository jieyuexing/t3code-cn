import { createWidget } from "expo-widgets";

import { YUEZHAN_APP_NAME } from "../lib/brand.cn";
import { SubscriptionUsage } from "./SubscriptionUsage.android";
import type { SubscriptionUsageText } from "./subscriptionUsageSnapshot";

/**
 * Yuezhan 版内置进 APK 的小组件布局：应用首次发布前显示的兜底文案不带上游名称，
 * 发布后由应用按界面语言生成的文案替换。只由构建期的 widget layout registry 打包，应用不引用。
 */
export default createWidget("SubscriptionUsage", SubscriptionUsage, {
  checkedAt: 0,
  // Android 小组件只读取这几项。
  text: {
    refresh: `Open ${YUEZHAN_APP_NAME} to refresh`,
    left: "left",
    asOf: "As of {time}",
    tapToConnect: `Tap to connect in ${YUEZHAN_APP_NAME}`,
    moreInApp: {
      "1": `1 more in ${YUEZHAN_APP_NAME}`,
      "2": `2 more in ${YUEZHAN_APP_NAME}`,
    },
  } as Partial<SubscriptionUsageText> as SubscriptionUsageText,
  providers: ["Codex", "Claude"].map((name) => ({
    name,
    // oxlint-disable-next-line t3code/no-untranslated-copy -- 应用首次运行前的内置兜底，没有翻译环境
    detail: `Open ${YUEZHAN_APP_NAME} to connect`,
    windows: [],
    expiresAt: 0,
    totalWindows: 0,
  })),
});
