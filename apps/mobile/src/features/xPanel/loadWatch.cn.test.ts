import { describe, expect, it } from "vite-plus/test";

import {
  crashLooping,
  describeLoad,
  newLoadTrace,
  recordTermination,
  redactedAddress,
  stallAfterReveal,
  startNavigation,
} from "./loadWatch.cn";

describe("首帧遮罩看门", () => {
  it("诊断里的网页地址只留协议和域名，其他地址只留协议", () => {
    expect(redactedAddress("twitter://timeline/home?token=secret")).toBe("twitter:");
    expect(redactedAddress("tel://13800000000")).toBe("tel:");
    expect(redactedAddress("custom://someone@example/secret")).toBe("custom:");
    expect(redactedAddress("https://user:pass@m.x.com/a?auth=secret#frag")).toBe("https://m.x.com");
    expect(redactedAddress("intent:#Intent;S.token=secret;end")).toBe("intent:");
    expect(redactedAddress("secret not a url")).toBe("无法解析的地址");
  });

  it("一分钟内第三次终止才算反复退出", () => {
    let times = recordTermination([], 0);
    times = recordTermination(times, 30_000);
    expect(crashLooping(times)).toBe(false);
    expect(crashLooping(recordTermination(times, 59_000))).toBe(true);
    expect(crashLooping(recordTermination(times, 61_000))).toBe(false);
  });

  it("失败提示只在正打开的页面画出来后收掉", () => {
    const opening = "https://x.com/b";
    expect(stallAfterReveal("failed", opening, opening)).toBe(null);
    // 打开 b 失败时停在 a，a 迟到的首帧不能收掉提示。
    expect(stallAfterReveal("failed", "https://x.com/a", opening)).toBe("failed");
    expect(stallAfterReveal("failed", null, opening)).toBe("failed");
    expect(stallAfterReveal("slow", null, opening)).toBe(null);
  });

  it("画出过页面后再打开算新页，之前的重定向接着累计", () => {
    const first = startNavigation(newLoadTrace(1_000), "https://x.com/a", 2_000);
    const redirected = startNavigation({ ...first, progress: 0.5 }, "https://x.com/b", 9_000);
    expect(redirected).toMatchObject({ since: 1_000, progress: 0.5, opening: "https://x.com/b" });

    const next = startNavigation({ ...redirected, shown: true }, "https://x.com/c", 60_000);
    expect(next).toMatchObject({ since: 60_000, progress: 0, shown: false });
  });

  it("只差 # 片段不算重新加载，同一地址刷新仍重新计时", () => {
    const shown = {
      ...startNavigation(newLoadTrace(1_000), "https://x.com/a", 2_000),
      progress: 1,
      shown: true,
      lastEvent: "painted",
    };
    const anchored = startNavigation(shown, "https://x.com/a#top", 9_000);
    expect(anchored).toEqual({ ...shown, opening: "https://x.com/a#top" });
    expect(startNavigation(anchored, "https://x.com/a", 9_500)).toEqual(shown);

    const reloaded = startNavigation(anchored, "https://x.com/a#top", 60_000);
    expect(reloaded).toMatchObject({ since: 60_000, progress: 0, shown: false });
  });

  it("诊断写清等了多久、走到哪一步", () => {
    const trace = {
      ...newLoadTrace(1_000),
      progress: 0.1,
      lastEvent: "loadStart",
      blocked: "twitter://timeline",
    };
    expect(describeLoad(trace, 13_500, false)).toBe(
      "手机版 · 已等 12 秒 · 进度 10% · 最后事件 loadStart · 进程终止 0 次 · 拦截 twitter://timeline",
    );
  });
});
