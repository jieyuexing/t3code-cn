import { describe, expect, it } from "vite-plus/test";

import { studyEnabledFor } from "./browserStudyStore.cn";

describe("studyEnabledFor", () => {
  const on = {
    enabled: true,
    blockedHosts: [] as ReadonlyArray<string>,
    hakenStatus: "ok" as const,
  };

  it("pops on ordinary web pages until the user or haken says no", () => {
    expect(studyEnabledFor(on, "https://x.com/someone/status/1")).toBe(true);
    expect(studyEnabledFor({ ...on, hakenStatus: null }, "https://x.com/")).toBe(true);
    expect(studyEnabledFor({ ...on, enabled: false }, "https://x.com/")).toBe(false);
    expect(studyEnabledFor({ ...on, hakenStatus: "haken_missing" }, "https://x.com/")).toBe(false);
    expect(studyEnabledFor({ ...on, hakenStatus: "haken_outdated" }, "https://x.com/")).toBe(false);
    expect(studyEnabledFor({ ...on, blockedHosts: ["x.com"] }, "https://x.com/home")).toBe(false);
    expect(studyEnabledFor({ ...on, blockedHosts: ["x.com"] }, "https://github.com/")).toBe(true);
    expect(studyEnabledFor(on, "about:blank")).toBe(false);
  });
});
