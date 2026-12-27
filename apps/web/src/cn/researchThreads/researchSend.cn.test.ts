import { researchTagFor } from "@t3tools/client-runtime/state/research-threads";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import { expect, it } from "vite-plus/test";

import { makeThreadFixture } from "~/test-fixtures";

import { refOf, type Thread } from "./researchFlow.cn";
import { researchSendMode } from "./researchSend.cn";

function plan(id: string, mainId?: string): Thread {
  const made = makeThreadFixture({ id: ThreadId.make(id), interactionMode: "plan" });
  const tags = mainId ? [researchTagFor(ThreadId.make(mainId))] : [];
  return { ...made, source: { ...made.source, tags } };
}

it("keeps plan mode for research and the summaries sent from it, and nothing else", () => {
  const main = plan("main");
  const child = plan("child", "main");
  const loose = plan("loose");
  const toggle = { showInteractionModeToggle: true };
  const mode = (thread: Thread, about: readonly Thread[] = [], provider = toggle) =>
    researchSendMode({
      thread,
      threads: [main, child, loose],
      references: about.map((each) => threadContextRecord(refOf(each), each.title)),
      provider,
    });

  expect(mode(child)).toBe("plan");
  expect(mode(main, [child])).toBe("plan");
  expect(mode(main, [loose, child])).toBe("plan");

  expect(mode(main)).toBe("default");
  expect(mode(main, [loose])).toBe("default");
  expect(mode(loose, [child])).toBe("default");
  const elsewhere = { ...child, environmentId: EnvironmentId.make("other-machine") };
  expect(mode(main, [elsewhere])).toBe("default");
  expect(mode({ ...child, interactionMode: "default" })).toBe("default");
  expect(mode(child, [], { showInteractionModeToggle: false })).toBe("default");
});
