import { describe, expect, it } from "vite-plus/test";

import {
  crashLooping,
  describeLoad,
  newLoadTrace,
  recordTermination,
  redactedAddress,
} from "./loadWatch.cn";

describe("首帧遮罩看门", () => {
  it("诊断里的地址只留协议和域名", () => {
    expect(redactedAddress("twitter://timeline/home?token=secret")).toBe("twitter://timeline");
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
