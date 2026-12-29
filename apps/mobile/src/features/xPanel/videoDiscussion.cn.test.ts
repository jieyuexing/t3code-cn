import { mSource } from "gt-react-native";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { parsePageMessage } from "./pageScripts.cn";

const memoryStorage = new Map<string, unknown>();

import {
  buildVideoDirectionPrompt,
  formatTimestamp,
  formatVideoQuotePayload,
  isAllowedVideoPageUrl,
  listDiscussionsForVideo,
  loadVideoDiscussions,
  parseVideoDiscussionsStore,
  parseXStatusUrl,
  parseYouTubeVideoUrl,
  promoteDraftInStore,
  promoteVideoDiscussionDraft,
  recordVideoDiscussionDraft,
  removeDiscussionFromStore,
  videoDirectionLabel,
  resolveVideoDiscussionItems,
  resolveVideoIdentity,
  selectActiveVideoContext,
  configureVideoDiscussionStorage,
  upsertVideoDiscussion,
  videoContextRequestScript,
  videoUrlWithTimestamp,
  type VideoDiscussionRecord,
} from "./videoDiscussion.cn";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const thread1 = ThreadId.make("thread-1");
const thread2 = ThreadId.make("thread-2");

const baseCandidate = {
  index: 0,
  count: 1,
  currentTime: 95,
  duration: 300,
  paused: false,
  ended: false,
  visibleRatio: 0.9,
  visibleArea: 400 * 240,
  tweetUrl: "",
  tweetHasTime: false,
  isQuotedTweet: false,
  title: "Demo Talk",
  cues: [
    { start: 80, text: "That's a fair point." },
    { start: 94, text: "Let's dig into it." },
    { start: 120, text: "FUTURE SPOILER SHOULD BE DROPPED" },
  ],
  kissLines: ["Fallback KISS line"],
  subtitleSource: "textTracks" as const,
};

beforeEach(() => {
  memoryStorage.clear();
  configureVideoDiscussionStorage({
    readJson: (name) => memoryStorage.get(name) ?? null,
    writeJson: (name, value) => {
      memoryStorage.set(name, JSON.parse(JSON.stringify(value)));
      return Promise.resolve();
    },
  });
});

afterAll(() => {
  configureVideoDiscussionStorage(null);
});

describe("URL 过滤与视频身份解析", () => {
  it("过滤 X 私信/通知/设置/登录与非网页协议", () => {
    const blocked = [
      "https://x.com/messages",
      "https://x.com/messages/12345-67890",
      "https://x.com/i/chat/abc",
      "https://x.com/i/grok",
      "https://x.com/notifications",
      "https://x.com/settings/account",
      "https://x.com/compose/post",
      "https://x.com/login",
      "https://x.com/bookmarks",
      "https://x.com/lists",
      "https://www.youtube.com/account",
      "https://www.youtube.com/feed/history",
      "https://studio.youtube.com/video/123/edit",
      "about:blank",
      "javascript:alert(1)",
      "twitter://status?id=123456789",
      "data:text/html,<video></video>",
    ];
    for (const url of blocked) {
      expect(isAllowedVideoPageUrl(url), url).toBe(false);
    }
    expect(isAllowedVideoPageUrl("https://x.com/alice/status/1234567890")).toBe(true);
    expect(isAllowedVideoPageUrl("https://x.com/home")).toBe(true);
    expect(isAllowedVideoPageUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(true);
  });

  it("YouTube 不同形式网址归一化到同一 videoKey，不同视频严格隔离", () => {
    const a1 = parseYouTubeVideoUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s");
    const a2 = parseYouTubeVideoUrl("https://youtu.be/dQw4w9WgXcQ?si=abc");
    const a3 = parseYouTubeVideoUrl("https://m.youtube.com/watch?v=dQw4w9WgXcQ&feature=share");
    const a4 = parseYouTubeVideoUrl("https://www.youtube.com/shorts/dQw4w9WgXcQ");
    const b = parseYouTubeVideoUrl("https://www.youtube.com/watch?v=otherVideo1");
    expect(a1?.videoId).toBe("dQw4w9WgXcQ");
    expect(a2?.videoId).toBe("dQw4w9WgXcQ");
    expect(a3?.videoId).toBe("dQw4w9WgXcQ");
    expect(a4?.videoId).toBe("dQw4w9WgXcQ");
    expect(b?.videoId).toBe("otherVideo1");
    expect(parseYouTubeVideoUrl("https://www.youtube.com/watch?v=bad!")).toBeNull();
    expect(parseYouTubeVideoUrl("https://evil.example/watch?v=dQw4w9WgXcQ")).toBeNull();

    // 即使 DOM 有隐藏预览 video 导致 count=2，YouTube 主视频仍稳定绑定到 yt:<id>。
    expect(
      resolveVideoIdentity("https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=99", {
        index: 1,
        count: 2,
        tweetUrl: "",
        tweetHasTime: false,
        isQuotedTweet: false,
      })?.videoKey,
    ).toBe("yt:dQw4w9WgXcQ");
  });

  it("X 帖子解析拒绝伪造域名、保留字 handle 与非数字 statusId", () => {
    expect(parseXStatusUrl("https://x.com/alice/status/1234567890/video/2")).toEqual({
      statusId: "1234567890",
      canonicalUrl: "https://x.com/alice/status/1234567890",
      urlVideoNumber: 2,
    });
    expect(parseXStatusUrl("https://x.com/i/web/status/1234567890")?.canonicalUrl).toBe(
      "https://x.com/i/status/1234567890",
    );
    expect(parseXStatusUrl("https://evil.example/alice/status/1234567890")).toBeNull();
    expect(parseXStatusUrl("https://x.com/messages/status/1234567890")).toBeNull();
    expect(parseXStatusUrl("https://x.com/alice/status/not-a-number")).toBeNull();
    expect(parseXStatusUrl("https://x.com/alice/status/12")).toBeNull();
  });

  it("沉浸视频切换后以 currentTweet 为准，拒绝无效身份和错配的帖子", () => {
    const query = "?currentTweet=987654321&currentTweetUser=theo";
    for (const url of [
      "https://x.com/i/immersive_timeline",
      "https://x.com/demo/status/12345678/mediaViewer",
    ]) {
      const active = resolveVideoIdentity(url + query, baseCandidate);
      expect(active?.videoKey).toBe("x:987654321");
      expect(active?.canonicalUrl).toBe("https://x.com/theo/status/987654321");
      expect(resolveVideoIdentity(url + "?currentTweet=broken", baseCandidate)).toBeNull();
      expect(
        resolveVideoIdentity(url + query, {
          ...baseCandidate,
          tweetUrl: "https://x.com/demo/status/12345678",
          tweetHasTime: true,
        }),
      ).toBeNull();
    }
    expect(
      resolveVideoIdentity("https://x.com/a/status/12345678/video/2", baseCandidate)?.videoKey,
    ).toBe("x:12345678:v1");
  });

  it("面板只收有效的请求号和有限的候选，网页参数不写入引用", () => {
    const parse = (requestId: string, candidates: unknown) =>
      parsePageMessage(JSON.stringify({ __t3cn: 1, type: "video-context", requestId, candidates }));
    expect(parse("", [])).toBeNull();
    expect(
      parse(
        "abc",
        Array.from({ length: 21 }, () => ({})),
      ),
    ).toBeNull();
    expect(parse("abc", [baseCandidate])?.type).toBe("video-context");
    expect(
      resolveVideoIdentity("https://example.com/watch?id=1&token=test", baseCandidate)
        ?.canonicalUrl,
    ).toBe("https://example.com/watch?id=1");
    expect(buildVideoDirectionPrompt("english")).toContain("音标");
  });

  it("X 列表页无可靠 currentTweet/<time> 或多视频序号越界时宁可不关联", () => {
    // 列表页无 tweetUrl -> 拒绝
    expect(
      resolveVideoIdentity("https://x.com/home", {
        index: 0,
        count: 1,
        tweetUrl: "",
        tweetHasTime: false,
        isQuotedTweet: false,
      }),
    ).toBeNull();
    // 列表页有 tweetUrl 但缺少 <time> -> 拒绝
    expect(
      resolveVideoIdentity("https://x.com/home", {
        index: 0,
        count: 1,
        tweetUrl: "https://x.com/alice/status/1234567890",
        tweetHasTime: false,
        isQuotedTweet: false,
      }),
    ).toBeNull();
    // 列表页有可靠 <time> -> 正常绑定
    expect(
      resolveVideoIdentity("https://x.com/home", {
        index: 0,
        count: 1,
        tweetUrl: "https://x.com/alice/status/1234567890",
        tweetHasTime: true,
        isQuotedTweet: false,
      })?.videoKey,
    ).toBe("x:1234567890");
    // 同贴多视频序号区分且越界拒绝
    expect(
      resolveVideoIdentity("https://x.com/alice/status/1234567890", {
        index: 0,
        count: 2,
        tweetUrl: "https://x.com/alice/status/1234567890",
        tweetHasTime: true,
        isQuotedTweet: false,
      })?.videoKey,
    ).toBe("x:1234567890");
    expect(
      resolveVideoIdentity("https://x.com/alice/status/1234567890", {
        index: 1,
        count: 2,
        tweetUrl: "https://x.com/alice/status/1234567890",
        tweetHasTime: true,
        isQuotedTweet: false,
      })?.videoKey,
    ).toBe("x:1234567890:v1");
    expect(
      resolveVideoIdentity("https://x.com/alice/status/1234567890", {
        index: 2,
        count: 2,
        tweetUrl: "https://x.com/alice/status/1234567890",
        tweetHasTime: true,
        isQuotedTweet: false,
      }),
    ).toBeNull();
    expect(
      resolveVideoIdentity("https://x.com/alice/status/1234567890", {
        index: -1,
        count: 2,
        tweetUrl: "https://x.com/alice/status/1234567890",
        tweetHasTime: true,
        isQuotedTweet: false,
      }),
    ).toBeNull();
    // 详情页里引用帖缺少可靠 statusId -> 不误绑到主帖
    expect(
      resolveVideoIdentity("https://x.com/alice/status/1234567890", {
        index: 0,
        count: 1,
        tweetUrl: "",
        tweetHasTime: false,
        isQuotedTweet: true,
      }),
    ).toBeNull();
    // 详情页里引用帖有不同 statusId 但无 <time> -> 不误绑
    expect(
      resolveVideoIdentity("https://x.com/alice/status/1234567890", {
        index: 0,
        count: 1,
        tweetUrl: "https://x.com/bob/status/9999999999",
        tweetHasTime: false,
        isQuotedTweet: true,
      }),
    ).toBeNull();
    // 普通网页根路径无标识 -> 不绑定
    expect(
      resolveVideoIdentity("https://example.com/", {
        index: 0,
        count: 1,
        tweetUrl: "",
        tweetHasTime: false,
        isQuotedTweet: false,
      }),
    ).toBeNull();
  });
});

describe("活动视频挑选与字幕截断", () => {
  it("只保留截至当前进度的字幕，剔除未来字幕与重复行，优先 textTracks", () => {
    const res = selectActiveVideoContext(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "Fallback Title",
      [
        {
          ...baseCandidate,
          cues: [
            { start: 80, text: "That's a fair point." },
            { start: 81, text: "That's a fair point." },
            { start: 94, text: "Let's dig into it." },
            { start: 95.1, text: "FUTURE SPOILER" },
          ],
        },
      ],
    );
    expect(res.status).toBe("ok");
    if (res.status !== "ok") return;
    expect(res.video.subtitleSource).toBe("textTracks");
    expect(res.video.cues.map((c) => c.text)).toEqual([
      "That's a fair point.",
      "Let's dig into it.",
    ]);
    const payload = formatVideoQuotePayload(res.video);
    expect(payload.url).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=95");
    expect(payload.rangeLabel).toContain("01:35 / 05:00");
    expect(payload.rangeLabel).toContain("已加载字幕");
    expect(payload.text).toContain("[01:20] That's a fair point.");
    expect(payload.text).not.toContain("FUTURE SPOILER");
  });

  it("无 textTracks 时回退 KISS 双语字幕，两者都无时提示仅视频链接", () => {
    const kiss = selectActiveVideoContext("https://x.com/alice/status/1234567890", "X", [
      { ...baseCandidate, cues: [], kissLines: ["Line one.", "Line one.", "Line two."] },
    ]);
    expect(kiss.status).toBe("ok");
    if (kiss.status === "ok") {
      expect(kiss.video.subtitleSource).toBe("kiss");
      expect(kiss.video.kissLines).toEqual(["Line one.", "Line two."]);
      expect(formatVideoQuotePayload(kiss.video).rangeLabel).toContain("KISS 双语字幕");
    }

    const none = selectActiveVideoContext("https://x.com/alice/status/1234567890", "X", [
      { ...baseCandidate, cues: [], kissLines: [] },
    ]);
    expect(none.status).toBe("ok");
    if (none.status === "ok") {
      expect(none.video.subtitleSource).toBe("none");
      const payload = formatVideoQuotePayload(none.video);
      expect(payload.rangeLabel).toContain("仅视频链接");
      expect(payload.text).toContain("未读取到已加载字幕");
    }
  });

  it("多个可见视频势均力敌或同时播放时判定为不可靠", () => {
    const twoPaused = selectActiveVideoContext("https://x.com/home", "Home", [
      {
        ...baseCandidate,
        paused: true,
        visibleArea: 400 * 300,
        tweetUrl: "https://x.com/a/status/1111111111",
        tweetHasTime: true,
      },
      {
        ...baseCandidate,
        paused: true,
        visibleArea: 380 * 300,
        tweetUrl: "https://x.com/b/status/2222222222",
        tweetHasTime: true,
      },
    ]);
    expect(twoPaused.status).toBe("none");

    const twoPlaying = selectActiveVideoContext("https://x.com/home", "Home", [
      {
        ...baseCandidate,
        paused: false,
        visibleArea: 500 * 300,
        tweetUrl: "https://x.com/a/status/1111111111",
        tweetHasTime: true,
      },
      {
        ...baseCandidate,
        paused: false,
        visibleArea: 200 * 150,
        tweetUrl: "https://x.com/b/status/2222222222",
        tweetHasTime: true,
      },
    ]);
    expect(twoPlaying.status).toBe("none");
  });

  it("忽略小尺寸装饰视频，私信页面直接拒绝读取", () => {
    expect(selectActiveVideoContext("https://x.com/messages/1", "DM", [baseCandidate]).status).toBe(
      "none",
    );
    expect(
      selectActiveVideoContext("https://x.com/alice/status/1234567890", "X", [
        { ...baseCandidate, visibleArea: 50 * 50 },
      ]).status,
    ).toBe("none");
  });

  it("注入脚本可解析且不包含网络下载调用或原始字幕落盘", () => {
    const script = videoContextRequestScript('req-"quote"');
    expect(() => new Function(script)).not.toThrow();
    expect(script).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|\.mode\s*=(?!=)/);
    expect(script).toContain(".kiss-video-bilingual-en");
    expect(script).toContain("textTracks");
  });
});

describe("陪读记录持久化、多会话、跨视频隔离与坏样本防护", () => {
  it("同视频支持多方向与多会话，跨视频不串，草稿转线程幂等且不误转", () => {
    const videoA = selectActiveVideoContext(
      "https://www.youtube.com/watch?v=videoAAAAAA",
      "Video A",
      [baseCandidate],
    );
    const videoB = selectActiveVideoContext(
      "https://www.youtube.com/watch?v=videoBBBBBB",
      "Video B",
      [{ ...baseCandidate, title: "Video B" }],
    );
    if (videoA.status !== "ok" || videoB.status !== "ok") throw new Error("expected ok");

    const d1 = recordVideoDiscussionDraft({
      id: "rec-1",
      video: videoA.video,
      direction: "english",
      draftKey: "draft-1",
      nowIso: "2026-01-01T01:00:00.000Z",
    });
    recordVideoDiscussionDraft({
      id: "rec-2",
      video: videoA.video,
      direction: "english",
      draftKey: "draft-2",
      nowIso: "2026-01-01T01:01:00.000Z",
    });
    recordVideoDiscussionDraft({
      id: "rec-3",
      video: videoA.video,
      direction: "custom",
      customDirection: "拆解架构",
      draftKey: "draft-3",
      nowIso: "2026-01-01T01:02:00.000Z",
    });
    recordVideoDiscussionDraft({
      id: "rec-b",
      video: videoB.video,
      direction: "value",
      draftKey: "draft-b",
      nowIso: "2026-01-01T01:03:00.000Z",
    });

    // 确认落盘数据不包含原始字幕内容
    const savedRaw = JSON.stringify(memoryStorage.get("video-discussions.json"));
    expect(savedRaw).not.toContain("That's a fair point.");
    expect(savedRaw).not.toContain("Let's dig into it.");

    // 跨视频隔离
    const store = loadVideoDiscussions();
    expect(listDiscussionsForVideo(store, videoA.video.identity.videoKey).map((r) => r.id)).toEqual(
      ["rec-3", "rec-2", "rec-1"],
    );
    expect(listDiscussionsForVideo(store, videoB.video.identity.videoKey).map((r) => r.id)).toEqual(
      ["rec-b"],
    );

    const queued = promoteDraftInStore(loadVideoDiscussions(), "draft-1", {
      environmentId: envA,
      threadId: thread1,
      recoveryDraftKey: "recovered",
    }).store;
    const snapshot = {
      store: queued,
      videoKey: videoA.video.identity.videoKey,
      threads: [{ environmentId: envA, id: thread2, title: "同环境", archivedAt: null }],
    };
    expect(
      resolveVideoDiscussionItems(
        {
          ...snapshot,
          drafts: {},
          queuedCreations: new Set([`${envA}:${thread1}`]),
        },
        mSource,
      )[0]?.subtitle,
    ).toContain("Waiting for thread creation");
    const retry = resolveVideoDiscussionItems(
      {
        ...snapshot,
        drafts: { recovered: { text: "retry" } },
      },
      mSource,
    )[0]?.record;
    expect(retry?.draftKey).toBe("recovered");
    expect(retry?.threadId).toBeUndefined();
    expect(
      promoteDraftInStore(queued, "recovered", {
        environmentId: envA,
        threadId: thread2,
      }).store.items.find((r) => r.id === d1.id)?.threadId,
    ).toBe(thread2);
    // 草稿转线程只影响匹配的 draftKey，重复调用幂等
    expect(promoteVideoDiscussionDraft("draft-1", { environmentId: envA, threadId: thread1 })).toBe(
      true,
    );
    expect(promoteVideoDiscussionDraft("draft-1", { environmentId: envA, threadId: thread2 })).toBe(
      false,
    );
    expect(
      promoteVideoDiscussionDraft("unknown-draft", { environmentId: envA, threadId: thread2 }),
    ).toBe(false);

    const after = loadVideoDiscussions();
    const promoted = after.items.find((item) => item.id === d1.id)!;
    expect(promoted.draftKey).toBeUndefined();
    expect(promoted.environmentId).toBe(envA);
    expect(promoted.threadId).toBe(thread1);
    expect(after.items.find((item) => item.id === "rec-2")?.draftKey).toBe("draft-2");
    expect(after.items.find((item) => item.id === "rec-b")?.draftKey).toBe("draft-b");

    // 对齐实时草稿/会话：空草稿、已归档或已加载环境中不存在的会话被过滤，离线环境保留
    const resolved = resolveVideoDiscussionItems(
      {
        store: after,
        videoKey: videoA.video.identity.videoKey,
        drafts: {
          "draft-2": { text: "还在写", context: { records: [] } },
          "draft-3": { text: "   ", context: { records: [] } },
        },
        threads: [{ environmentId: envA, id: thread1, title: "英语陪读主线", archivedAt: null }],
      },
      mSource,
    );
    expect(resolved.map((item) => [item.record.id, item.kind, item.title])).toEqual([
      ["rec-1", "thread", "英语陪读主线"],
      ["rec-2", "draft", "English practice · 01:35"],
    ]);

    const offlineResolved = resolveVideoDiscussionItems(
      {
        store: after,
        videoKey: videoA.video.identity.videoKey,
        drafts: {},
        threads: [{ environmentId: envB, id: thread2, title: "别的环境", archivedAt: null }],
      },
      mSource,
    );
    expect(offlineResolved).toHaveLength(1);
    expect(offlineResolved[0]?.offlineThread).toBe(true);
  });

  it("坏存储样本丢弃无效记录不崩溃", () => {
    expect(parseVideoDiscussionsStore("junk")).toEqual({ version: 1, items: [] });
    expect(parseVideoDiscussionsStore({ version: 2, items: [] })).toEqual({
      version: 1,
      items: [],
    });
    const cleaned = parseVideoDiscussionsStore({
      version: 1,
      items: [
        null,
        { id: "missing-url", videoKey: "yt:1", direction: "english" },
        {
          id: "dm",
          videoKey: "x:123456",
          videoUrl: "https://x.com/messages/123",
          direction: "english",
          draftKey: "d1",
          createdAt: "2026-12-22T00:00:00.000Z",
          updatedAt: "2026-12-22T00:00:00.000Z",
        },
        {
          id: "bad-dir",
          videoKey: "yt:abc123",
          videoUrl: "https://www.youtube.com/watch?v=abc123",
          direction: "hack",
          draftKey: "d1",
          createdAt: "2026-12-22T00:00:00.000Z",
          updatedAt: "2026-12-22T00:00:00.000Z",
        },
        {
          id: "orphan",
          videoKey: "yt:abc123",
          videoUrl: "https://www.youtube.com/watch?v=abc123",
          direction: "value",
          createdAt: "2026-12-22T00:00:00.000Z",
          updatedAt: "2026-12-22T00:00:00.000Z",
        },
        {
          id: "ok-1",
          videoKey: "yt:abc123",
          videoUrl: "https://www.youtube.com/watch?v=abc123",
          videoTitle: "Good",
          direction: "value",
          draftKey: "d-ok",
          createdAt: "2026-12-22T00:00:00.000Z",
          updatedAt: "2026-12-22T00:00:00.000Z",
        },
        {
          id: "ok-1",
          videoKey: "yt:dup",
          videoUrl: "https://www.youtube.com/watch?v=dup123",
          direction: "english",
          draftKey: "d-dup",
          createdAt: "2026-12-22T00:00:00.000Z",
          updatedAt: "2026-12-22T00:00:00.000Z",
        },
      ],
    });
    expect(cleaned.items.map((item) => item.id)).toEqual(["ok-1"]);

    const base: VideoDiscussionRecord = cleaned.items[0]!;
    expect(
      removeDiscussionFromStore(upsertVideoDiscussion({ version: 1, items: [] }, base), "ok-1")
        .items,
    ).toEqual([]);
    expect(
      promoteDraftInStore(cleaned, "no-such-draft", { environmentId: envA, threadId: thread1 })
        .changed,
    ).toBe(false);
  });

  it("方向标签、提示词与时间戳格式化边界安全", () => {
    expect(formatTimestamp(-5)).toBe("00:00");
    expect(formatTimestamp(Number.NaN)).toBe("00:00");
    expect(formatTimestamp(3661)).toBe("1:01:01");
    expect(videoUrlWithTimestamp("https://x.com/alice/status/1234567890", 60)).toBe(
      "https://x.com/alice/status/1234567890",
    );
    expect(videoDirectionLabel("english", mSource)).toBe("English practice");
    expect(videoDirectionLabel("custom", mSource, "   ")).toBe("Open discussion");
    expect(videoDirectionLabel("custom", mSource, "  拆解叙事  ")).toBe("拆解叙事");
    expect(buildVideoDirectionPrompt("custom", "拆解叙事")).toContain("讨论方向：拆解叙事");
  });
});
