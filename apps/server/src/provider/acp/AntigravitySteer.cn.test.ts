import { assert, describe, it } from "@effect/vitest";

import { wrapAntigravitySteerText } from "./AntigravitySteer.cn.ts";

describe("wrapAntigravitySteerText", () => {
  it("wraps ordinary steer text and preserves original content and attachment lines", () => {
    const original = "Stop editing foo.ts and check bar.ts instead\n\n[Attached file: /tmp/a.png]";
    const wrapped = wrapAntigravitySteerText(original);
    assert.isTrue(wrapped.startsWith("<user_steer>\n"));
    assert.isTrue(wrapped.endsWith("\n</user_steer>"));
    assert.include(wrapped, original);
  });

  it("leaves empty, whitespace-only, and native slash commands untouched", () => {
    assert.equal(wrapAntigravitySteerText(""), "");
    assert.equal(wrapAntigravitySteerText("   \n\t "), "   \n\t ");
    assert.equal(wrapAntigravitySteerText("/compact"), "/compact");
    assert.equal(wrapAntigravitySteerText("  /help arg"), "  /help arg");
  });
});
