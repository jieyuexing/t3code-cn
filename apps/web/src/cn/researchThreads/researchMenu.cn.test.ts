import { researchTagFor } from "@t3tools/client-runtime/state/research-threads";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { makeThreadFixture } from "~/test-fixtures";
import type { Thread } from "~/types";

import { RESEARCH_COPY } from "./copy.cn";
import { researchMenuItems } from "./researchMenu.cn";

it("does not hint at hidden threads", () => {
  const main = makeThreadFixture({ id: ThreadId.make("main") });
  const linked = makeThreadFixture({ id: ThreadId.make("child") });
  const child = { ...linked, source: { ...linked.source, tags: [researchTagFor(main.id)] } };
  const ids = (of: Thread, visible: readonly Thread[]) =>
    researchMenuItems(of, [main, child], visible, RESEARCH_COPY.en)[0]!.children!.map(
      ({ id }) => id,
    );
  expect(ids(main, [main, child])).toContain("research:summary");
  expect(ids(main, [main])).not.toContain("research:summary");
  expect(ids(child, [main, child])).toContain("research:open-main");
  expect(ids(child, [child])).toEqual(["research:attach", "research:unlink"]);
  // 直接打开的隐藏会话不能再当主会话，只能解除关联。
  expect(ids(child, [main])).toEqual(["research:unlink"]);
  expect(researchMenuItems(main, [main, child], [child], RESEARCH_COPY.en)).toEqual([]);
});
