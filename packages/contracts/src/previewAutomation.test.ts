import { describe, expect, it } from "@effect/vitest";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import {
  PreviewAutomationActInputs,
  PreviewAutomationEvaluateInput,
  PreviewAutomationOpenInput,
} from "./previewAutomation.ts";

describe("PreviewAutomationEvaluateInput", () => {
  const decode = Schema.decodeUnknownExit(PreviewAutomationEvaluateInput);

  it("trims edge whitespace from the expression", () => {
    expect(decode({ expression: "1+1 " })).toEqual(Exit.succeed({ expression: "1+1" }));
    expect(decode({ expression: "\n1+1\n" })).toEqual(Exit.succeed({ expression: "1+1" }));
  });

  it("rejects a blank expression", () => {
    expect(Exit.isFailure(decode({ expression: " \n " }))).toBe(true);
  });
});

describe("PreviewAutomationOpenInput", () => {
  const decode = Schema.decodeExit(PreviewAutomationOpenInput);
  const accepts = (input: typeof PreviewAutomationOpenInput.Encoded) =>
    Exit.isSuccess(decode(input));

  it("rejects an open flag that contradicts display", () => {
    expect(accepts({ display: "foreground", open: false })).toBe(false);
    expect(accepts({ display: "background", show: true })).toBe(false);
    expect(accepts({ display: "background", open: false })).toBe(true);
    expect(accepts({ mode: "headless", display: "foreground" })).toBe(true);
  });
});

describe("coordinateSpace", () => {
  const decode = Schema.decodeExit(PreviewAutomationActInputs.click);

  it("goes with coordinates only", () => {
    expect(Exit.isSuccess(decode({ x: 1, y: 2, coordinateSpace: "screenshot" }))).toBe(true);
    expect(Exit.isSuccess(decode({ locator: "#a", coordinateSpace: "screenshot" }))).toBe(false);
  });
});
