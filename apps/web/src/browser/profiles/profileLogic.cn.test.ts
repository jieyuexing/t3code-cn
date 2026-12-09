import { describe, expect, it } from "vite-plus/test";

import {
  accountBaseName,
  isCookieExempt,
  nextAccountName,
  withCookieExemption,
  withProfilePrivacy,
} from "./profileLogic.cn";

describe("profileLogic.cn", () => {
  it("names a new account after the site, counting the default one as account 1", () => {
    expect(nextAccountName("X", ["Default", "Incognito"])).toBe("X 账号 2");
    expect(nextAccountName("X", ["X 账号 2"])).toBe("X 账号 3");
    expect(accountBaseName("https://www.github.com/a", null)).toBe("github.com");
    expect(accountBaseName("https://x.com/home", "X")).toBe("X");
  });

  it("starts from each profile's default level and can clear a timezone", () => {
    const strict = withProfilePrivacy({}, "incognito", { timezone: "Asia/Tokyo" });
    expect(strict).toEqual({ incognito: { level: "strict", timezone: "Asia/Tokyo" } });
    expect(withProfilePrivacy(strict, "incognito", { timezone: undefined })).toEqual({
      incognito: { level: "strict" },
    });
    expect(withProfilePrivacy({}, "profile-a", { level: "strict" })).toEqual({
      "profile-a": { level: "strict" },
    });
  });

  it("toggles a third-party cookie exemption per page host", () => {
    const exempt = withCookieExemption({}, "profile-a", "news.example.com", true);
    expect(isCookieExempt(exempt["profile-a"]!, "news.example.com")).toBe(true);
    const twice = withCookieExemption(exempt, "profile-a", "news.example.com", true);
    expect(twice["profile-a"]?.cookieExemptSites).toEqual(["news.example.com"]);
    const cleared = withCookieExemption(twice, "profile-a", "news.example.com", false);
    expect(isCookieExempt(cleared["profile-a"]!, "news.example.com")).toBe(false);
  });
});
