import { expect, it } from "vite-plus/test";

import { withCnTranslations } from "./translationsOverlay.cn.ts";

it("loads the desktop fork catalog and gives a matching upstream key precedence", async () => {
  const forkKey = "9798bca4670f1e2c";
  const loadWithOverlay = withCnTranslations(async () => ({}));
  expect(await loadWithOverlay("zh")).toHaveProperty(forkKey, "加入生词本");
  const loadWithCollision = withCnTranslations(async () => ({ [forkKey]: "上游译文" }));
  expect(await loadWithCollision("zh")).toHaveProperty(forkKey, "上游译文");
});
