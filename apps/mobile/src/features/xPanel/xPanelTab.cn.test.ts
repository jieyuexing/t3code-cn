import { getMessages } from "gt-react-native";
import { expect, it } from "vite-plus/test";

import de from "../../i18n/translations/de.json";
import zh from "../../i18n/translations/zh.json";
import { NAVIGATION_TAB_LABELS } from "../layout/workspace/navigation-tab-order";

// 单测里的 gt-react-native 只渲染英文，其他语言按标签的键查词库。
it("底部浏览器标签跟随界面语言", async () => {
  const m = await getMessages();
  expect(m(NAVIGATION_TAB_LABELS.x)).toBe("Browser");
  const { $_hash: key } = NAVIGATION_TAB_LABELS.x as unknown as { $_hash: keyof typeof zh };
  expect(zh[key]).toBe("浏览器");
  expect(de[key]).toBe("Browser");
});
