import { describe, expect, it } from "vite-plus/test";

import { autoTagRulesUrl, parseServerAutoTagTitleRulesPayload } from "./autoTagRulesClient.cn";

describe("autoTagRulesClient.cn", () => {
  it("builds URLs with or without wsTicket query", () => {
    expect(
      autoTagRulesUrl({
        httpBase: "http://127.0.0.1:3773/api/cn",
        query: {},
      }),
    ).toBe("http://127.0.0.1:3773/api/cn/auto-tag-rules");

    expect(
      autoTagRulesUrl({
        httpBase: "https://remote.example.com/api/cn",
        query: { wsTicket: "tkt-1" },
      }),
    ).toBe("https://remote.example.com/api/cn/auto-tag-rules?wsTicket=tkt-1");
  });

  it("parses valid version 1 title/project rule payloads and rejects invalid ones", () => {
    expect(
      parseServerAutoTagTitleRulesPayload({
        version: 1,
        rules: [
          {
            tag: "ETECH",
            titlePatterns: ["^\\d{4}_batch(?![A-Za-z0-9-])"],
            projectNamePatterns: ["^demo-work$"],
          },
        ],
      }),
    ).toEqual([
      {
        tag: "ETECH",
        titlePatterns: ["^\\d{4}_batch(?![A-Za-z0-9-])"],
        projectNamePatterns: ["^demo-work$"],
      },
    ]);

    expect(parseServerAutoTagTitleRulesPayload(null)).toBeNull();
    expect(parseServerAutoTagTitleRulesPayload({ version: 2, rules: [] })).toBeNull();
    expect(parseServerAutoTagTitleRulesPayload({ version: 1, rules: "bad" })).toBeNull();
  });
});
