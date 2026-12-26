import { describe, expect, it, vi } from "vite-plus/test";

import { ownerPresets as publicPresets } from "../../lib/ownerPresets.public.cn";
import { createDubBridge, isDubScript, isDubPage, type HubCall } from "./dubBridge.cn";
import { createDubSpeech, type SpeechEngine } from "./dubSpeech.cn";

const PAGE = "https://x.com/someone/status/1234567890";

function setup() {
  const spoken: Array<Parameters<SpeechEngine["speak"]>> = [];
  const stops: Array<true> = [];
  const hubCalls: Array<{ path: string; body: unknown; timeoutMs: number }> = [];
  const hubReplies: Array<Awaited<ReturnType<HubCall>>> = [];
  let hubHangs = false;
  const engine: SpeechEngine = {
    speak: (...args) => void spoken.push(args),
    stop: () => void stops.push(true),
  };
  const hub: HubCall = async (_environment, path, init) => {
    hubCalls.push({ path, body: init.body, timeoutMs: init.timeoutMs });
    if (hubHangs) {
      return new Promise((resolve) => {
        init.signal.addEventListener("abort", () => resolve(null), { once: true });
      });
    }
    return hubReplies.shift() ?? null;
  };
  const bridge = createDubBridge({ hub, speech: createDubSpeech(engine) });
  bridge.setScopeVisible("tab:1", true);
  bridge.setScopeVisible("tab:2", true);
  let seq = 0;
  const call = (
    path: string,
    body: unknown,
    overrides: {
      scriptId?: string;
      pageUrl?: string;
      scope?: string;
      requestId?: string;
      timeoutMs?: number;
    } = {},
  ) =>
    bridge.handle({
      environmentId: null,
      scope: overrides.scope ?? "tab:1",
      requestId: overrides.requestId ?? `r${(seq += 1)}`,
      ...(overrides.timeoutMs === undefined ? {} : { timeoutMs: overrides.timeoutMs }),
      scriptId: "scriptId" in overrides ? overrides.scriptId : "kiss-translator-haken",
      pageUrl: overrides.pageUrl ?? PAGE,
      path,
      data: JSON.stringify(body),
    });
  return {
    bridge,
    call,
    spoken,
    stops,
    hubCalls,
    hubReplies,
    hangHub: () => void (hubHangs = true),
  };
}

describe("配音脚本判断", () => {
  it("自用版和公开版各只认一个精确名称", () => {
    const ids = [
      "kiss-translator-haken",
      "kiss-translator",
      "kiss-translator-other",
      "kiss-translatorx",
    ];
    expect(ids.filter(isDubScript)).toEqual(["kiss-translator-haken"]);
    expect(ids.filter((id) => publicPresets.dubScriptPattern.test(id))).toEqual([
      "kiss-translator",
    ]);
  });
});

describe("配音页面判断", () => {
  it("只认 X 公开视频所在页", () => {
    for (const url of [
      "https://x.com/home",
      "https://x.com/",
      "https://twitter.com/someone",
      "https://x.com/someone/status/123",
      "https://mobile.twitter.com/someone/status/123/video/1",
      "https://x.com/i/status/123",
      "https://x.com/search?q=cat",
      "https://x.com/hashtag/cat",
      "https://x.com/i/immersive_timeline",
      "https://x.com/explore/tabs/for-you",
      "https://x.com/explore/tabs/trending",
      "https://x.com/someone/with_replies",
      "https://x.com/someone/highlights",
      "https://x.com/someone/media",
      "https://mobile.x.com/someone/status/123",
      "https://mobile.x.com/home",
      "https://x.com/demo/status/123456789/mediaViewer?currentTweet=987654321&currentTweetUser=demo",
      "https://x.com/demo/status/123456789/mediaViewer",
      "https://x.com/i/status/123/mediaViewer?currentTweet=9",
      "https://x.com/i/web/status/123/mediaViewer",
    ]) {
      expect(isDubPage(url), url).toBe(true);
    }
    for (const url of [
      "https://x.com/messages",
      "https://x.com/messages/123-456",
      "https://x.com/i/chat/123",
      "https://x.com/settings/account",
      "https://x.com/notifications",
      "https://x.com/compose/post",
      "https://x.com/i/flow/login",
      "https://x.com/someone/lists",
      "https://x.com/someone/status/abc",
      "https://x.com/search-advanced",
      "https://x.com/search/advanced",
      "https://x.com/explore/settings",
      "https://x.com/someone/likes",
      "https://x.com/someone/status/123/analytics",
      "https://x.com/someone/status/123/retweets",
      "https://x.com/i/immersive_timeline/abc",
      "https://x.com/i/bookmarks",
      "https://m.x.com/home",
      "https://x.com/demo/mediaViewer?currentTweet=9&currentTweetUser=demo",
      "https://x.com/messages/mediaViewer?currentTweet=9",
      "https://x.com/i/chat/1/mediaViewer",
      "https://x.com/demo/status/abc/mediaViewer",
      "https://x.com/demo/status/123/mediaViewer/extra",
      "https://x.com/demo/status/123/video/1/mediaViewer",
      "https://x.com/demo/status/123/analytics/mediaViewer",
      "https://x.com/settings?currentTweet=9&currentTweetUser=demo",
      "https://x.com.evil.example/demo/status/123/mediaViewer?currentTweet=9",
      "https://evil.example/demo/status/123/mediaViewer",
      "http://x.com/home",
      "https://evil.example/home",
      "https://x.com.evil.example/home",
      "not a url",
    ]) {
      expect(isDubPage(url), url).toBe(false);
    }
  });
});

describe("/v1/dub", () => {
  it("转发到电脑并把结果整理成 {audio}", async () => {
    const { call, hubCalls, hubReplies } = setup();
    hubReplies.push({
      status: 200,
      text: JSON.stringify({ schema_version: 1, status: "ok", audio: "UklGRg==" }),
    });
    const reply = await call("/v1/dub", { text: "你好", voice: "冰糖", extra: "dropped" });
    expect(reply).toEqual({ status: 200, body: { audio: "UklGRg==" } });
    expect(hubCalls).toEqual([
      {
        path: "/browser/dub",
        body: { text: "你好", voice: "冰糖", timeout_ms: 30_000 },
        timeoutMs: 35_000,
      },
    ]);
  });

  it("设计音色可传；电脑非 2xx、连不上、返回乱码都回非 2xx 供 KISS 回落", async () => {
    const { call, hubReplies } = setup();
    hubReplies.push({
      status: 503,
      text: JSON.stringify({ status: "error", code: "dub_not_configured", message: "x" }),
    });
    expect(await call("/v1/dub", { text: "你好", voice: { design: "温柔女声" } })).toEqual({
      status: 503,
      body: { status: "error", error_code: "dub_not_configured" },
    });
    hubReplies.push(null);
    expect((await call("/v1/dub", { text: "你好", voice: "冰糖" })).status).toBe(503);
    hubReplies.push({ status: 200, text: "not json" });
    expect((await call("/v1/dub", { text: "你好", voice: "冰糖" })).status).toBe(502);
  });

  it("参数不合规一律 400 且不碰电脑", async () => {
    const { call, hubCalls } = setup();
    for (const body of [
      { text: "", voice: "冰糖" },
      { text: "a".repeat(801), voice: "冰糖" },
      { text: "你好" },
      { text: "你好", voice: { design: "" } },
      { text: "你好", voice: { design: "x".repeat(201) } },
      { text: "你好", voice: 3 },
    ]) {
      expect((await call("/v1/dub", body)).status).toBe(400);
    }
    expect(hubCalls).toHaveLength(0);
  });
});

describe("配音的放行条件", () => {
  it("非 KISS 脚本、非 X 页、私信页、未知路径都 403，不碰电脑也不开口", async () => {
    const { call, hubCalls, spoken } = setup();
    const body = { text: "你好", voice: "冰糖" };
    expect((await call("/v1/dub", body, { scriptId: "other" })).status).toBe(403);
    expect((await call("/v1/dub", body, { scriptId: undefined })).status).toBe(403);
    expect((await call("/v1/dub", body, { pageUrl: "https://example.com/" })).status).toBe(403);
    expect((await call("/v1/dub", body, { pageUrl: "https://x.com/messages" })).status).toBe(403);
    expect(
      (
        await call(
          "/v1/dub/speak",
          { id: "a", text: "你好", rate: 1 },
          { pageUrl: "https://x.com/i/chat/1" },
        )
      ).status,
    ).toBe(403);
    expect((await call("/v1/dub/other", body)).status).toBe(403);
    expect(hubCalls).toHaveLength(0);
    expect(spoken).toHaveLength(0);
  });
});

describe("/v1/dub/speak 与 /v1/dub/stop", () => {
  it("播完才回 200，用 zh-CN 与请求的语速", async () => {
    const { call, spoken } = setup();
    let settled = false;
    const pending = call("/v1/dub/speak", { id: "a", text: "你好", rate: 1.25 }).then((reply) => {
      settled = true;
      return reply;
    });
    await Promise.resolve();
    expect(spoken[0]?.[0]).toBe("你好");
    expect(spoken[0]?.[1]).toMatchObject({ rate: 1.25, language: "zh-CN" });
    expect(settled).toBe(false);
    spoken[0]?.[1].onDone();
    expect(await pending).toEqual({ status: 200, body: { status: "ok" } });
  });

  it("stop 只停对应 id：停别的 id 不影响正在读的", async () => {
    const { call, stops } = setup();
    const first = call("/v1/dub/speak", { id: "a", text: "一", rate: 1 });
    const second = call("/v1/dub/speak", { id: "b", text: "二", rate: 1 });
    await Promise.resolve();
    expect((await call("/v1/dub/stop", { id: "zzz" })).status).toBe(200);
    expect(stops).toHaveLength(0);
    expect((await call("/v1/dub/stop", { id: "b" })).status).toBe(200);
    expect((await second).status).toBe(409);
    expect(stops).toHaveLength(0);
    expect((await call("/v1/dub/stop", { id: "a" })).status).toBe(200);
    expect(stops).toHaveLength(1);
    expect((await first).status).toBe(409);
  });

  it("别的 WebView 同 id 的朗读不受 stop 与清理影响", async () => {
    const { call, bridge, stops } = setup();
    const mine = call("/v1/dub/speak", { id: "a", text: "一", rate: 1 }, { scope: "tab:1" });
    await Promise.resolve();
    await call("/v1/dub/stop", { id: "a" }, { scope: "tab:2" });
    bridge.cancelScope("tab:2");
    expect(stops).toHaveLength(0);
    bridge.cancelScope("tab:1");
    expect((await mine).status).toBe(409);
    expect(stops).toHaveLength(1);
  });

  it("参数不合规回 400，不开口", async () => {
    const { call, spoken } = setup();
    for (const body of [
      { text: "你好", rate: 1 },
      { id: "bad id!", text: "你好", rate: 1 },
      { id: "a", text: "", rate: 1 },
      { id: "a", text: "你好", rate: 0.1 },
      { id: "a", text: "你好", rate: 3 },
      { id: "a", text: "你好", rate: "1" },
      { id: "a", text: "a".repeat(801), rate: 1 },
    ]) {
      expect((await call("/v1/dub/speak", body)).status).toBe(400);
    }
    expect((await call("/v1/dub/stop", {})).status).toBe(400);
    expect(spoken).toHaveLength(0);
  });
});

describe("取消、可见性与 timeout", () => {
  it("GM abort 取消在途 /v1/dub：不再等电脑，回 409 dub_cancelled", async () => {
    const { call, bridge, hangHub } = setup();
    hangHub();
    const pending = call("/v1/dub", { text: "你好", voice: "冰糖" }, { requestId: "x:1" });
    await Promise.resolve();
    bridge.abort("tab:2", "x:1");
    bridge.abort("tab:1", "other");
    bridge.abort("tab:1", "x:1");
    expect(await pending).toEqual({
      status: 409,
      body: { status: "error", error_code: "dub_cancelled" },
    });
  });

  it("GM abort 取消在途 /speak：停掉朗读", async () => {
    const { call, bridge, stops } = setup();
    const pending = call("/v1/dub/speak", { id: "a", text: "你好", rate: 1 }, { requestId: "x:2" });
    await Promise.resolve();
    bridge.abort("tab:1", "x:2");
    expect((await pending).status).toBe(409);
    expect(stops).toHaveLength(1);
  });

  it("cancelScope 取消该 scope 的合成与朗读，别的 scope 不受影响", async () => {
    const { call, bridge, hangHub, spoken } = setup();
    hangHub();
    const mine = call("/v1/dub", { text: "你好", voice: "冰糖" }, { scope: "tab:1" });
    const other = call("/v1/dub", { text: "你好", voice: "冰糖" }, { scope: "tab:2" });
    const speaking = call("/v1/dub/speak", { id: "a", text: "你好", rate: 1 }, { scope: "tab:1" });
    await Promise.resolve();
    bridge.cancelScope("tab:1");
    expect((await mine).body).toMatchObject({ error_code: "dub_cancelled" });
    expect((await speaking).status).toBe(409);
    expect(spoken).toHaveLength(1);
    bridge.cancelScope("tab:2");
    expect((await other).status).toBe(409);
  });

  it("不可见的 WebView 不合成也不开口，stop 仍然放行；转为不可见立即取消在途", async () => {
    const { call, bridge, hubCalls, spoken, hangHub } = setup();
    bridge.setScopeVisible("tab:3", false);
    expect(
      (await call("/v1/dub", { text: "你好", voice: "冰糖" }, { scope: "tab:3" })).body,
    ).toEqual({ status: "error", error_code: "dub_hidden" });
    expect(
      (await call("/v1/dub/speak", { id: "a", text: "你好", rate: 1 }, { scope: "tab:3" })).status,
    ).toBe(409);
    expect((await call("/v1/dub/stop", { id: "a" }, { scope: "tab:3" })).status).toBe(200);
    expect(hubCalls).toHaveLength(0);
    expect(spoken).toHaveLength(0);

    hangHub();
    const pending = call("/v1/dub", { text: "你好", voice: "冰糖" });
    await Promise.resolve();
    bridge.setScopeVisible("tab:1", false);
    expect((await pending).body).toMatchObject({ error_code: "dub_cancelled" });
    expect((await call("/v1/dub", { text: "你好", voice: "冰糖" })).body).toEqual({
      status: "error",
      error_code: "dub_hidden",
    });
  });

  it("GM timeout 夹紧到 1~30 秒并同时传给电脑与手机请求", async () => {
    const { call, hubCalls, hubReplies } = setup();
    for (const [timeoutMs, expected] of [
      [5_000, 5_000],
      [1, 1_000],
      [600_000, 30_000],
      [0, 30_000],
    ] as const) {
      hubReplies.push(null);
      await call("/v1/dub", { text: "你好", voice: "冰糖" }, { timeoutMs });
      expect(hubCalls.at(-1)).toMatchObject({
        body: { timeout_ms: expected },
        timeoutMs: expected + 5_000,
      });
    }
  });

  it("GM timeout 同样限制朗读等待时长", async () => {
    const { call, stops } = setup();
    const timers = vi.useFakeTimers();
    try {
      const pending = call(
        "/v1/dub/speak",
        { id: "a", text: "你好", rate: 1 },
        { timeoutMs: 2_000 },
      );
      await vi.advanceTimersByTimeAsync(2_000);
      expect((await pending).status).toBe(504);
      expect(stops).toHaveLength(1);
    } finally {
      timers.useRealTimers();
    }
  });
});

describe("mediaViewer 放行到 /v1/dub 与 /v1/dub/speak", () => {
  const viewer =
    "https://x.com/demo/status/123456789/mediaViewer?currentTweet=987654321&currentTweetUser=demo";

  it("帖子 mediaViewer 页两个接口都放行", async () => {
    const { call, hubReplies, spoken } = setup();
    hubReplies.push({ status: 200, text: JSON.stringify({ audio: "UklGRg==" }) });
    expect(
      (await call("/v1/dub", { text: "你好", voice: "冰糖" }, { pageUrl: viewer })).status,
    ).toBe(200);
    const pending = call("/v1/dub/speak", { id: "m", text: "你好", rate: 1 }, { pageUrl: viewer });
    await Promise.resolve();
    expect(spoken).toHaveLength(1);
    spoken[0]?.[1].onDone();
    expect(await pending).toEqual({ status: 200, body: { status: "ok" } });
  });

  it("只带 currentTweet 查询参数不能放开其他页面，非 KISS 脚本仍 403", async () => {
    const { call, hubCalls, spoken } = setup();
    const body = { text: "你好", voice: "冰糖" };
    const query = "?currentTweet=987654321&currentTweetUser=demo";
    for (const pageUrl of [
      `https://x.com/messages${query}`,
      `https://x.com/messages/status/1/mediaViewer${query}`,
      `https://x.com/settings${query}`,
      `https://x.com.evil.example/demo/status/1/mediaViewer${query}`,
      `https://x.com/demo/status/1/mediaViewer/extra${query}`,
    ]) {
      expect((await call("/v1/dub", body, { pageUrl })).status, pageUrl).toBe(403);
      const speech = await call("/v1/dub/speak", { id: "m", text: "你好", rate: 1 }, { pageUrl });
      expect(speech.status, pageUrl).toBe(403);
    }
    expect((await call("/v1/dub", body, { pageUrl: viewer, scriptId: "other" })).status).toBe(403);
    expect(hubCalls).toHaveLength(0);
    expect(spoken).toHaveLength(0);
  });
});
