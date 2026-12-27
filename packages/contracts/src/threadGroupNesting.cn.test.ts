import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { sameThreadGroup, ThreadGroup } from "./orchestrationV2.ts";

const decode = Schema.decodeUnknownSync(ThreadGroup);
const entry = (id: string) => ({ id, name: id });

describe("nested thread groups", () => {
  it("keeps groups written before nesting as they were", () => {
    expect(decode(entry("a"))).toEqual(entry("a"));
  });

  it("refuses a group inside itself and more than five levels", () => {
    expect(() => decode({ ...entry("a"), parents: [entry("a")] })).toThrow();
    expect(() => decode({ ...entry("a"), parents: [entry("b"), entry("b")] })).toThrow();
    expect(() =>
      decode({ ...entry("a"), parents: ["b", "c", "d", "e", "f"].map(entry) }),
    ).toThrow();
    expect(
      decode({ ...entry("a"), parents: ["b", "c", "d", "e"].map(entry) }).parents,
    ).toHaveLength(4);
  });

  it("compares the parents, treating none and empty alike", () => {
    expect(sameThreadGroup(entry("a"), { ...entry("a"), parents: [] })).toBe(true);
    expect(sameThreadGroup(entry("a"), { ...entry("a"), parents: [entry("b")] })).toBe(false);
  });
});
