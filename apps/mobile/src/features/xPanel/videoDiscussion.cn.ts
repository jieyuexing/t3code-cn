import { msg, type Msg } from "gt-react-native";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import type { MessageResolver } from "../../i18n/messages";

const DISCUSSIONS_FILE = "video-discussions.json";
const STORAGE_VERSION = 1;
const MAX_DISCUSSIONS = 200;
const MAX_TITLE_CHARS = 120;
const MAX_DIRECTION_CHARS = 40;
const MAX_SUBTITLE_CUES = 12;
const MAX_SUBTITLE_CHARS = 1200;
const MAX_CUE_TEXT_CHARS = 240;
const MAX_KISS_LINES = 8;
const MAX_URL_CHARS = 2048;

export type VideoDiscussionDirection = "english" | "value" | "custom";
export type VideoSubtitleSource = "textTracks" | "kiss" | "none";
export type VideoPlatform = "youtube" | "x" | "web";

export interface VideoDirectionPreset {
  readonly id: VideoDiscussionDirection;
  readonly label: string | Msg;
  readonly prompt: string;
}

export const VIDEO_DIRECTION_PRESETS: ReadonlyArray<VideoDirectionPreset> = [
  {
    id: "english",
    label: msg("English practice"),
    prompt:
      "我是英语初学者，词汇量很小。请从引用里选一句短句，用中文讲一个常用词，给出美式音标、一个发音要点和一个简单例句。最后只问我一个小问题，等我回答。如果没有英文字幕，先请我补一句原文，别猜视频内容。",
  },
  {
    id: "value",
    label: msg("Analyze ideas"),
    prompt:
      "请围绕上面的视频引用做价值分析：提炼核心观点与隐含前提，区分事实/推论/情绪表达，指出值得采纳的洞察与需要警惕的偏差；如果当前没有字幕，请明确标注信息不足并告诉我需要补充哪些内容。",
  },
  {
    id: "custom",
    label: msg("Open discussion"),
    prompt:
      "请先简短确认上面的视频来源与当前进度，再围绕我填写的方向或后续问题陪我展开讨论；不要假设未提供的字幕内容。",
  },
];

// 旧记录的自填方向和默认方向共用一个字段。保存时沿用原值，显示时按方向选词条。
const STORED_DIRECTION_LABELS = {
  english: "英语学习",
  value: "价值分析",
  custom: "自由讨论",
} satisfies Record<VideoDiscussionDirection, string>;

function storedVideoDirectionLabel(
  direction: VideoDiscussionDirection,
  customDirection?: string,
): string {
  const custom = (customDirection ?? "").trim().slice(0, MAX_DIRECTION_CHARS);
  return (direction === "custom" && custom) || STORED_DIRECTION_LABELS[direction];
}

export function videoDirectionLabel(
  direction: VideoDiscussionDirection,
  resolve: MessageResolver,
  customDirection?: string,
): string {
  const custom = (customDirection ?? "").trim().slice(0, MAX_DIRECTION_CHARS);
  if (direction === "custom" && custom) return custom;
  const preset = VIDEO_DIRECTION_PRESETS.find((item) => item.id === direction);
  return resolve(preset?.label ?? msg("Open discussion"));
}

export function videoDiscussionDirectionLabel(
  record: VideoDiscussionRecord,
  resolve: MessageResolver,
): string {
  const custom =
    record.directionLabel === STORED_DIRECTION_LABELS.custom ? undefined : record.directionLabel;
  return videoDirectionLabel(record.direction, resolve, custom);
}

export function buildVideoDirectionPrompt(
  direction: VideoDiscussionDirection,
  customDirection?: string,
): string {
  const base =
    VIDEO_DIRECTION_PRESETS.find((item) => item.id === direction)?.prompt ??
    VIDEO_DIRECTION_PRESETS[2]!.prompt;
  if (direction !== "custom") return base;
  const custom = (customDirection ?? "").trim().slice(0, MAX_DIRECTION_CHARS);
  return custom ? `讨论方向：${custom}\n${base}` : base;
}

export interface VideoCue {
  readonly start: number;
  readonly text: string;
}

export interface VideoDomCandidate {
  readonly index: number;
  readonly count: number;
  readonly currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly visibleRatio: number;
  readonly visibleArea: number;
  readonly tweetUrl: string;
  readonly tweetHasTime: boolean;
  readonly isQuotedTweet: boolean;
  readonly title: string;
  readonly cues: ReadonlyArray<VideoCue>;
  readonly kissLines: ReadonlyArray<string>;
  readonly subtitleSource: VideoSubtitleSource;
}

export interface ResolvedVideoIdentity {
  readonly videoKey: string;
  readonly platform: VideoPlatform;
  readonly canonicalUrl: string;
  readonly videoIndex?: number;
  readonly videoCount?: number;
}

export interface ActiveVideoContext {
  readonly identity: ResolvedVideoIdentity;
  readonly title: string;
  readonly currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly subtitleSource: VideoSubtitleSource;
  readonly cues: ReadonlyArray<VideoCue>;
  readonly kissLines: ReadonlyArray<string>;
}

export type VideoContextResolution =
  | { readonly status: "ok"; readonly video: ActiveVideoContext }
  | { readonly status: "none"; readonly reason: string | Msg };

export interface VideoDiscussionRecord {
  readonly id: string;
  readonly videoKey: string;
  readonly videoUrl: string;
  readonly recoveryDraftKey?: string;
  readonly direction: VideoDiscussionDirection;
  readonly directionLabel: string;
  readonly timestampSec?: number;
  readonly draftKey?: string;
  readonly environmentId?: EnvironmentId;
  readonly threadId?: ThreadId;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface VideoDiscussionsStore {
  readonly version: 1;
  readonly items: ReadonlyArray<VideoDiscussionRecord>;
}

const EMPTY_STORE: VideoDiscussionsStore = { version: 1, items: [] };

const X_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
]);
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"]);
const X_PRIVATE_SEGMENTS = new Set([
  "messages",
  "notifications",
  "settings",
  "compose",
  "login",
  "logout",
  "account",
  "bookmarks",
  "lists",
  "verified-choose",
  "premium",
]);
const X_PRIVATE_I_PREFIXES = ["/i/chat", "/i/grok", "/i/flow", "/i/bookmarks", "/i/lists"];
const X_RESERVED_HANDLES = new Set([
  "i",
  "home",
  "explore",
  "search",
  "hashtag",
  "messages",
  "notifications",
  "settings",
  "compose",
  "login",
  "logout",
  "account",
  "bookmarks",
  "lists",
  "jobs",
  "tos",
  "privacy",
  "intent",
  "share",
  "premium",
  "communities",
  "verified",
  "download",
  "support",
  "about",
]);
const X_HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
const X_STATUS_ID_RE = /^\d{5,25}$/;
const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{6,20}$/;
const YOUTUBE_PRIVATE_PREFIXES = [
  "/account",
  "/feed/history",
  "/feed/library",
  "/feed/playlists",
  "/paid_memberships",
  "/studio",
];
function safeUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
  } catch {
    return null;
  }
}

export function isXHost(host: string): boolean {
  return X_HOSTS.has(host.toLowerCase());
}

export function isYouTubeHost(host: string): boolean {
  return YOUTUBE_HOSTS.has(host.toLowerCase());
}

/** 过滤私信、通知、设置、登录与非网页地址；这些页面不读取视频或字幕信息。 */
export function isAllowedVideoPageUrl(rawUrl: string): boolean {
  const url = safeUrl(rawUrl);
  if (url === null || url.username || url.password) return false;
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const lowerPath = path.toLowerCase();
  if (isXHost(url.hostname)) {
    const first = lowerPath.split("/")[1] ?? "";
    if (X_PRIVATE_SEGMENTS.has(first)) return false;
    if (
      X_PRIVATE_I_PREFIXES.some(
        (prefix) => lowerPath === prefix || lowerPath.startsWith(`${prefix}/`),
      )
    ) {
      return false;
    }
    return true;
  }
  if (url.hostname.toLowerCase() === "studio.youtube.com") return false;
  if (isYouTubeHost(url.hostname)) {
    return !YOUTUBE_PRIVATE_PREFIXES.some(
      (prefix) => lowerPath === prefix || lowerPath.startsWith(`${prefix}/`),
    );
  }
  return true;
}

export function parseXStatusUrl(rawUrl: string): {
  readonly statusId: string;
  readonly canonicalUrl: string;
  readonly urlVideoNumber?: number;
} | null {
  const url = safeUrl(rawUrl);
  if (url === null || !isXHost(url.hostname)) return null;
  const parts = url.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  let handle = "";
  let statusId = "";
  let rest: string[] = [];
  if (parts[0] === "i" && parts[1] === "web" && parts[2] === "status" && parts[3]) {
    statusId = parts[3];
    rest = parts.slice(4);
  } else if (parts[0] === "i" && parts[1] === "status" && parts[2]) {
    statusId = parts[2];
    rest = parts.slice(3);
  } else if (parts[0] && parts[1] === "status" && parts[2]) {
    if (!X_HANDLE_RE.test(parts[0]) || X_RESERVED_HANDLES.has(parts[0].toLowerCase())) return null;
    handle = parts[0];
    statusId = parts[2];
    rest = parts.slice(3);
  } else {
    return null;
  }
  if (!X_STATUS_ID_RE.test(statusId)) return null;
  const canonicalUrl = handle
    ? `https://x.com/${handle}/status/${statusId}`
    : `https://x.com/i/status/${statusId}`;
  const urlVideoNumber =
    rest[0] === "video" && rest[1] !== undefined && /^\d+$/.test(rest[1])
      ? Number.parseInt(rest[1], 10)
      : undefined;
  return {
    statusId,
    canonicalUrl,
    ...(urlVideoNumber !== undefined && urlVideoNumber >= 1 ? { urlVideoNumber } : {}),
  };
}

export function parseYouTubeVideoUrl(
  rawUrl: string,
): { readonly videoId: string; readonly canonicalUrl: string } | null {
  const url = safeUrl(rawUrl);
  if (url === null || !isYouTubeHost(url.hostname)) return null;
  if (!isAllowedVideoPageUrl(rawUrl)) return null;
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  let videoId = "";
  let isShort = false;
  if (host === "youtu.be") {
    videoId = parts[0] ?? "";
  } else if (parts[0] === "watch") {
    videoId = url.searchParams.get("v") ?? "";
  } else if (parts[0] === "shorts" && parts[1]) {
    videoId = parts[1];
    isShort = true;
  } else if ((parts[0] === "live" || parts[0] === "embed") && parts[1]) {
    videoId = parts[1];
  }
  if (!YOUTUBE_ID_RE.test(videoId)) return null;
  return {
    videoId,
    canonicalUrl: isShort
      ? `https://www.youtube.com/shorts/${videoId}`
      : `https://www.youtube.com/watch?v=${videoId}`,
  };
}

function cleanGenericVideoUrl(rawUrl: string): string | null {
  const url = safeUrl(rawUrl);
  if (url === null) return null;
  const entries = [...url.searchParams.entries()]
    .filter(([key]) => /^(?:v|id|video|video_id|vid|p|episode)$/i.test(key))
    .sort(([a], [b]) => a.localeCompare(b));
  url.search = "";
  for (const [key, value] of entries) url.searchParams.append(key, value);
  url.hash = "";
  return url.href.slice(0, MAX_URL_CHARS);
}

function validVideoSlot(
  index: number,
  count: number,
): { readonly index: number; readonly count: number } | null {
  if (!Number.isInteger(count) || count < 1) return null;
  if (count === 1) return index === 0 ? { index: 0, count: 1 } : null;
  if (!Number.isInteger(index) || index < 0 || index >= count) return null;
  return { index, count };
}

function withVideoIndexKey(
  baseKey: string,
  slot: { readonly index: number; readonly count: number },
): string {
  return slot.index > 0 ? `${baseKey}:v${slot.index}` : baseKey;
}

/**
 * 根据真实页面地址与 DOM 视频候选计算稳定的视频身份。
 * 任何不可靠定位（私信/设置页、X 列表页缺 currentTweet/time、多视频序号越界）一律返回 null，避免串视频。
 */
export function resolveVideoIdentity(
  pageUrl: string,
  candidate: Pick<
    VideoDomCandidate,
    "index" | "count" | "tweetUrl" | "tweetHasTime" | "isQuotedTweet"
  >,
): ResolvedVideoIdentity | null {
  if (!isAllowedVideoPageUrl(pageUrl)) return null;
  const parsedPage = safeUrl(pageUrl);
  if (parsedPage === null) return null;

  if (isYouTubeHost(parsedPage.hostname)) {
    const yt = parseYouTubeVideoUrl(pageUrl);
    if (yt === null) return null;
    // YouTube 播放页常挂隐藏预览 <video>，主视频由 URL 的 videoId 唯一确定；
    // 真正多个可见视频已在 selectActiveVideoContext 作为歧义拦截。
    return {
      videoKey: `yt:${yt.videoId}`,
      platform: "youtube",
      canonicalUrl: yt.canonicalUrl,
    };
  }

  if (isXHost(parsedPage.hostname)) {
    const viewer = /^\/i\/immersive_timeline\/?$|\/status\/\d+\/mediaViewer\/?$/i.test(
      parsedPage.pathname,
    );
    const currentTweet = viewer ? parsedPage.searchParams.get("currentTweet") : null;
    if (currentTweet !== null && !X_STATUS_ID_RE.test(currentTweet)) return null;
    const user = parsedPage.searchParams.get("currentTweetUser") ?? "";
    const pageStatus = currentTweet
      ? parseXStatusUrl(
          `https://x.com/${X_HANDLE_RE.test(user) ? user : "i"}/status/${currentTweet}`,
        )
      : parseXStatusUrl(pageUrl);
    const domStatus = candidate.tweetUrl ? parseXStatusUrl(candidate.tweetUrl) : null;
    const slot = validVideoSlot(candidate.index, candidate.count);
    if (slot === null) return null;

    if (pageStatus !== null) {
      if (domStatus !== null && domStatus.statusId !== pageStatus.statusId) {
        if (viewer) return null;
        // 引用帖里的视频只有在具备可靠 <time> 帖子链接时才独立绑定，否则宁可不关联。
        if (!candidate.tweetHasTime) return null;
        return {
          videoKey: withVideoIndexKey(`x:${domStatus.statusId}`, slot),
          platform: "x",
          canonicalUrl: domStatus.canonicalUrl,
          ...(slot.count > 1 ? { videoIndex: slot.index, videoCount: slot.count } : {}),
        };
      }
      if (candidate.isQuotedTweet && domStatus === null) return null;
      const number = pageStatus.urlVideoNumber;
      if (number && number > 1 && slot.count === 1) {
        return {
          videoKey: `x:${pageStatus.statusId}:v${number - 1}`,
          platform: "x",
          canonicalUrl: `${pageStatus.canonicalUrl}/video/${number}`,
        };
      }
      return {
        videoKey: withVideoIndexKey(`x:${pageStatus.statusId}`, slot),
        platform: "x",
        canonicalUrl: pageStatus.canonicalUrl,
        ...(slot.count > 1 ? { videoIndex: slot.index, videoCount: slot.count } : {}),
      };
    }

    // 非详情页（主页/搜索/个人页）：必须有可靠 currentTweet（合法 status 链接 + <time>）。
    if (domStatus === null || !candidate.tweetHasTime) return null;
    return {
      videoKey: withVideoIndexKey(`x:${domStatus.statusId}`, slot),
      platform: "x",
      canonicalUrl: domStatus.canonicalUrl,
      ...(slot.count > 1 ? { videoIndex: slot.index, videoCount: slot.count } : {}),
    };
  }

  const slot = validVideoSlot(candidate.index, candidate.count);
  const cleanUrl = cleanGenericVideoUrl(pageUrl);
  if (cleanUrl === null || slot === null) return null;
  // 根路径没有明确资源标识时容易不同视频共用同一键，宁可不绑定。
  if (parsedPage.pathname === "/" && !cleanUrl.includes("?")) return null;
  return {
    videoKey: withVideoIndexKey(`url:${cleanUrl}`, slot),
    platform: "web",
    canonicalUrl: cleanUrl,
    ...(slot.count > 1 ? { videoIndex: slot.index, videoCount: slot.count } : {}),
  };
}

export function formatTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "00:00";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function videoUrlWithTimestamp(canonicalUrl: string, currentTime: number): string {
  const url = safeUrl(canonicalUrl);
  if (url === null) return canonicalUrl;
  const sec = Number.isFinite(currentTime) && currentTime >= 1 ? Math.floor(currentTime) : 0;
  if (sec > 0 && isYouTubeHost(url.hostname)) {
    url.searchParams.set("t", String(sec));
    return url.href;
  }
  return canonicalUrl;
}

function sanitizeCues(raw: unknown, currentTime: number): VideoCue[] {
  if (!Array.isArray(raw)) return [];
  const cutoff = Number.isFinite(currentTime) ? currentTime : Number.POSITIVE_INFINITY;
  const out: VideoCue[] = [];
  let lastText = "";
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const entry = item as Record<string, unknown>;
    const start =
      typeof entry.start === "number" && Number.isFinite(entry.start) ? entry.start : -1;
    const text =
      typeof entry.text === "string"
        ? entry.text.replace(/\s+/g, " ").trim().slice(0, MAX_CUE_TEXT_CHARS)
        : "";
    if (!text || start < 0 || start > cutoff || text === lastText) continue;
    lastText = text;
    out.push({ start, text });
  }
  const sliced: VideoCue[] = [];
  let chars = 0;
  for (let i = out.length - 1; i >= 0 && sliced.length < MAX_SUBTITLE_CUES; i -= 1) {
    const cue = out[i]!;
    const added = cue.text.length + 10;
    if (sliced.length > 0 && chars + added > MAX_SUBTITLE_CHARS) break;
    sliced.unshift(cue);
    chars += added;
  }
  return sliced;
}

function sanitizeKissLines(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  let chars = 0;
  let last = "";
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const line = item.replace(/\s+/g, " ").trim().slice(0, MAX_CUE_TEXT_CHARS);
    if (!line || line === last) continue;
    if (
      out.length >= MAX_KISS_LINES ||
      (out.length > 0 && chars + line.length > MAX_SUBTITLE_CHARS)
    ) {
      break;
    }
    last = line;
    out.push(line);
    chars += line.length;
  }
  return out;
}

function parseCandidate(raw: unknown): VideoDomCandidate | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  const num = (key: string, fallback = 0) =>
    typeof value[key] === "number" && Number.isFinite(value[key])
      ? (value[key] as number)
      : fallback;
  const str = (key: string) => (typeof value[key] === "string" ? (value[key] as string) : "");
  const currentTime = Math.max(0, num("currentTime"));
  const duration = Math.max(0, num("duration"));
  const cues = sanitizeCues(value.cues, currentTime);
  const kissLines = cues.length > 0 ? [] : sanitizeKissLines(value.kissLines);
  const subtitleSource: VideoSubtitleSource =
    cues.length > 0 ? "textTracks" : kissLines.length > 0 ? "kiss" : "none";
  return {
    index: num("index", -1),
    count: num("count", 0),
    currentTime,
    duration,
    paused: value.paused !== false,
    ended: value.ended === true,
    visibleRatio: Math.max(0, Math.min(1, num("visibleRatio"))),
    visibleArea: Math.max(0, num("visibleArea")),
    tweetUrl: str("tweetUrl"),
    tweetHasTime: value.tweetHasTime === true,
    isQuotedTweet: value.isQuotedTweet === true,
    title: str("title").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARS),
    cues,
    kissLines,
    subtitleSource,
  };
}

/** 从可见视频候选中选出唯一正在观看的视频；若两个候选势均力敌且无明显主导，宁可返回不可靠。 */
export function selectActiveVideoContext(
  pageUrl: string,
  pageTitle: string,
  rawCandidates: unknown,
): VideoContextResolution {
  if (!isAllowedVideoPageUrl(pageUrl)) {
    return {
      status: "none",
      reason: msg("Video information isn’t read on private or restricted pages."),
    };
  }
  const parsedPage = safeUrl(pageUrl);
  if (parsedPage === null)
    return { status: "none", reason: msg("This page doesn’t have a recognizable web video.") };
  if (!Array.isArray(rawCandidates) || rawCandidates.length === 0) {
    return { status: "none", reason: msg("No visible video detected.") };
  }
  const visible = rawCandidates
    .map(parseCandidate)
    .filter(
      (item): item is VideoDomCandidate =>
        item !== null && item.visibleRatio > 0 && item.visibleArea >= 120 * 80,
    );
  if (visible.length === 0) {
    return { status: "none", reason: msg("No visible video detected.") };
  }

  const playing = visible.filter((item) => !item.paused && !item.ended);
  const pool = playing.length > 0 ? playing : visible;
  const sorted = [...pool].sort((a, b) => b.visibleArea - a.visibleArea);
  const best = sorted[0]!;
  const second = sorted[1];
  if (second !== undefined && best.visibleArea > 0) {
    const ratio = second.visibleArea / best.visibleArea;
    if (playing.length >= 2 || ratio >= 0.85) {
      return {
        status: "none",
        reason: msg("Several videos are visible. Couldn’t identify which one is playing."),
      };
    }
  }

  const identity = resolveVideoIdentity(pageUrl, best);
  if (identity === null) {
    return {
      status: "none",
      reason: isXHost(parsedPage.hostname)
        ? msg("Couldn’t identify the current post or video. Open the post and try again.")
        : msg("Couldn’t identify the video URL. Only a page quote is available."),
    };
  }

  return {
    status: "ok",
    video: {
      identity,
      title: best.title || pageTitle.trim().slice(0, MAX_TITLE_CHARS) || identity.canonicalUrl,
      currentTime: best.currentTime,
      duration: best.duration,
      paused: best.paused,
      subtitleSource: best.subtitleSource,
      cues: best.cues,
      kissLines: best.kissLines,
    },
  };
}

export function formatVideoQuotePayload(video: ActiveVideoContext): {
  readonly title: string;
  readonly url: string;
  readonly rangeLabel: string;
  readonly text: string;
} {
  const sourceUrl = videoUrlWithTimestamp(video.identity.canonicalUrl, video.currentTime);
  const hasProgress = video.currentTime > 0 || video.duration > 0;
  const progress =
    video.duration > 0
      ? `${formatTimestamp(video.currentTime)} / ${formatTimestamp(video.duration)}`
      : formatTimestamp(video.currentTime);
  const subtitleLabel =
    video.subtitleSource === "textTracks"
      ? "已加载字幕"
      : video.subtitleSource === "kiss"
        ? "KISS 双语字幕"
        : "仅视频链接（未读取到字幕）";
  const indexLabel =
    video.identity.videoCount &&
    video.identity.videoCount > 1 &&
    video.identity.videoIndex !== undefined
      ? ` · 第 ${video.identity.videoIndex + 1}/${video.identity.videoCount} 个视频`
      : "";
  const rangeLabel = hasProgress
    ? `视频进度 ${progress}${indexLabel} · ${subtitleLabel}`
    : `视频${indexLabel} · ${subtitleLabel}`;

  const lines = [`源链接：${sourceUrl}`];
  if (hasProgress) lines.push(`当前进度：${progress}`);
  if (indexLabel)
    lines.push(`视频序号：${(video.identity.videoIndex ?? 0) + 1}/${video.identity.videoCount}`);
  if (video.subtitleSource === "textTracks" && video.cues.length > 0) {
    lines.push("字幕片段（截至当前进度）：");
    for (const cue of video.cues) {
      lines.push(`[${formatTimestamp(cue.start)}] ${cue.text}`);
    }
  } else if (video.subtitleSource === "kiss" && video.kissLines.length > 0) {
    lines.push("KISS 字幕片段：");
    for (const line of video.kissLines) lines.push(line);
  } else {
    lines.push("未读取到已加载字幕，当前仅附视频链接与进度。");
  }
  return {
    title: video.title,
    url: sourceUrl,
    rangeLabel,
    text: lines.join("\n"),
  };
}

/** 只在用户打开 AI 面板时主动调用；只读内存里的 video.textTracks 与页面已有 KISS 节点，不下载、不发网。 */
export function videoContextRequestScript(requestId: string): string {
  return `(function(){
var post=function(m){m.__t3cn=1;m.type="video-context";m.requestId=${JSON.stringify(requestId)};window.ReactNativeWebView.postMessage(JSON.stringify(m));};
try{
var videos=Array.prototype.slice.call(document.querySelectorAll("video"));
var out=[];
var visibleRect=function(el){
var r=el.getBoundingClientRect();
var vw=window.innerWidth||0,vh=window.innerHeight||0;
var left=Math.max(0,r.left),top=Math.max(0,r.top),right=Math.min(vw,r.right),bottom=Math.min(vh,r.bottom);
var w=Math.max(0,right-left),h=Math.max(0,bottom-top);
var total=Math.max(1,r.width*r.height);
return {w:r.width,h:r.height,area:w*h,ratio:Math.min(1,(w*h)/total)};
};
var readTweet=function(v){
var host=location.hostname.toLowerCase();
if(!/(^|\\.)(x|twitter)\\.com$/.test(host))return {url:"",hasTime:false,quoted:false,container:null,index:0,count:1,title:""};
var article=v.closest("article");
if(!article)return {url:"",hasTime:false,quoted:false,container:null,index:0,count:1,title:""};

var owner=function(node){
var q=node.closest('[data-testid="quoteTweet"],[role="link"][tabindex="0"]');
return q&&article.contains(q)&&q!==article&&(q.matches('[data-testid="quoteTweet"]')||q.querySelector('a[href*="/status/"]'))?q:article;
};
var box=owner(v),isQuoted=box!==article;
var own=Array.prototype.filter.call(box.querySelectorAll("video"),function(n){return owner(n)===box;});
var count=own.length,index=own.indexOf(v);
var links=box.querySelectorAll('a[href*="/status/"]');
var tweetUrl="",hasTime=false;
for(var i=0;i<links.length;i++){
var a=links[i];
if(!isQuoted){var qb=a.closest('[data-testid="quoteTweet"],[role="link"][tabindex="0"]');if(qb&&article.contains(qb)&&qb!==article)continue;}
if(a.querySelector("time")){tweetUrl=a.href||"";hasTime=true;break;}
}
var txtEl=box.querySelector('[data-testid="tweetText"]');
var title=txtEl?(txtEl.innerText||"").trim().slice(0,120):"";
return {url:tweetUrl,hasTime:hasTime,quoted:isQuoted,container:box,index:index,count:count,title:title};
};
var readCues=function(v,now){
var tracks=v.textTracks;if(!tracks||!tracks.length)return [];
var ranked=[];
for(var i=0;i<tracks.length;i++){
var t=tracks[i];
if(t.kind&&t.kind!=="subtitles"&&t.kind!=="captions")continue;
if(!t.cues||!t.cues.length)continue;
var lang=String(t.language||"").toLowerCase();
var score=(t.mode==="showing"?100:t.mode==="hidden"?50:10)+(lang.indexOf("en")===0?5:0);
ranked.push({score:score,cues:t.cues});
}
if(!ranked.length)return [];
ranked.sort(function(a,b){return b.score-a.score;});
var raw=ranked[0].cues,cues=[],last="";
for(var j=0;j<raw.length;j++){
var c=raw[j];
if(typeof c.startTime!=="number"||c.startTime>now)continue;
var text=String(c.text||"").replace(/<[^>]+>/g," ").replace(/\\s+/g," ").trim();
if(!text||text===last)continue;
last=text;cues.push({start:c.startTime,text:text.slice(0,240)});
}
return cues.slice(-24);
};
var readKiss=function(container,singleOnPage){
var root=container||((singleOnPage&&videos.length===1)?document:null);
if(!root||!root.querySelectorAll||root.querySelectorAll("video").length!==1)return [];
var nodes=root.querySelectorAll(".kiss-video-bilingual-en");
var lines=[],last="";
for(var i=0;i<nodes.length&&lines.length<12;i++){
if(!visibleRect(nodes[i]).area)continue;
var t=String(nodes[i].innerText||"").replace(/\\s+/g," ").trim();
if(!t||t===last)continue;
last=t;lines.push(t.slice(0,240));
}
return lines;
};
var isX=/(^|\\.)(x|twitter)\\.com$/i.test(location.hostname);
var yt=/(^|\\.)youtube\\.com$/i.test(location.hostname)?document.querySelector(".html5-video-player"):null;
if(yt&&(yt.classList.contains("ad-showing")||yt.classList.contains("ad-interrupting"))){post({candidates:[]});return;}
var main=yt&&yt.querySelector("video.html5-main-video");
var visibleVideos=[];
for(var vi=0;vi<videos.length&&vi<20;vi++){
var v=videos[vi];
if(main&&main!==v)continue;
var st=window.getComputedStyle(v);
if(st.display==="none"||st.visibility==="hidden"||parseFloat(st.opacity||"1")<=0.05)continue;
var vr=visibleRect(v);
if(vr.w<120||vr.h<80||vr.area<120*80)continue;
visibleVideos.push({v:v,vr:vr});
}
for(var pi=0;pi<visibleVideos.length;pi++){
var item=visibleVideos[pi],v=item.v,vr=item.vr;
var now=typeof v.currentTime==="number"&&isFinite(v.currentTime)?Math.max(0,v.currentTime):0;
var dur=typeof v.duration==="number"&&isFinite(v.duration)&&v.duration>0?v.duration:0;
var tw=readTweet(v);
if(isX&&!tw.container&&visibleVideos.length!==1)continue;
var cues=readCues(v,now);
var kiss=cues.length>0?[]:readKiss(tw.container,visibleVideos.length===1);
var title=tw.title||(v.getAttribute&&v.getAttribute("aria-label"))||document.title||"";
out.push({
index:tw.container?tw.index:isX?0:videos.indexOf(v),
count:tw.container?tw.count:isX?1:videos.length,
currentTime:now,
duration:dur,
paused:!!v.paused,
ended:!!v.ended,
visibleRatio:vr.ratio,
visibleArea:vr.area,
tweetUrl:tw.url,
tweetHasTime:tw.hasTime,
isQuotedTweet:tw.quoted,
title:String(title).trim().slice(0,120),
cues:cues,
kissLines:kiss,
subtitleSource:cues.length>0?"textTracks":kiss.length>0?"kiss":"none"
});
}
post({title:document.title||"",candidates:out});
}catch(e){post({title:document.title||"",candidates:[]});}
})();true;`;
}

const VALID_DIRECTIONS = new Set<VideoDiscussionDirection>(["english", "value", "custom"]);

function parseRecord(raw: unknown): VideoDiscussionRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const v = raw as Record<string, unknown>;
  const str = (key: string) => (typeof v[key] === "string" ? (v[key] as string).trim() : "");
  const id = str("id");
  const videoKey = str("videoKey");
  const videoUrl = str("videoUrl");
  const direction = str("direction") as VideoDiscussionDirection;
  const createdAt = str("createdAt");
  const updatedAt = str("updatedAt");
  if (!id || !videoKey || !safeUrl(videoUrl) || !isAllowedVideoPageUrl(videoUrl)) return null;
  if (!VALID_DIRECTIONS.has(direction) || !createdAt || !updatedAt) return null;
  const draftKey = str("draftKey");
  const envRaw = str("environmentId");
  const threadRaw = str("threadId");
  const hasThread = envRaw.length > 0 && threadRaw.length > 0;
  if (!draftKey && !hasThread) return null;
  const timestampSec =
    typeof v.timestampSec === "number" && Number.isFinite(v.timestampSec) && v.timestampSec >= 0
      ? Math.floor(v.timestampSec)
      : undefined;
  return {
    id,
    videoKey,
    videoUrl: videoUrl.slice(0, MAX_URL_CHARS),
    ...(str("recoveryDraftKey") ? { recoveryDraftKey: str("recoveryDraftKey") } : {}),
    direction,
    directionLabel: storedVideoDirectionLabel(direction, str("directionLabel")),
    ...(timestampSec !== undefined ? { timestampSec } : {}),
    ...(draftKey ? { draftKey } : {}),
    ...(hasThread
      ? { environmentId: EnvironmentId.make(envRaw), threadId: ThreadId.make(threadRaw) }
      : {}),
    createdAt,
    updatedAt,
  };
}

export function parseVideoDiscussionsStore(raw: unknown): VideoDiscussionsStore {
  if (typeof raw !== "object" || raw === null) return EMPTY_STORE;
  const value = raw as Record<string, unknown>;
  if (value.version !== STORAGE_VERSION || !Array.isArray(value.items)) return EMPTY_STORE;
  const seen = new Set<string>();
  const items: VideoDiscussionRecord[] = [];
  for (const rawItem of value.items) {
    const parsed = parseRecord(rawItem);
    if (parsed === null || seen.has(parsed.id)) continue;
    seen.add(parsed.id);
    items.push(parsed);
    if (items.length >= MAX_DISCUSSIONS) break;
  }
  return { version: 1, items };
}

export function upsertVideoDiscussion(
  store: VideoDiscussionsStore,
  record: VideoDiscussionRecord,
): VideoDiscussionsStore {
  const rest = store.items.filter((item) => item.id !== record.id);
  const items = [record, ...rest]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_DISCUSSIONS);
  return { version: 1, items };
}

export function promoteDraftInStore(
  store: VideoDiscussionsStore,
  draftKey: string,
  thread: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly recoveryDraftKey?: string;
  },
  nowIso = new Date().toISOString(),
): { readonly store: VideoDiscussionsStore; readonly changed: boolean } {
  let changed = false;
  const items = store.items.map((item) => {
    if (item.draftKey !== draftKey && item.recoveryDraftKey !== draftKey) return item;
    changed = true;
    const { draftKey: _drop, recoveryDraftKey: _old, ...rest } = item;
    return {
      ...rest,
      ...thread,
      updatedAt: nowIso,
    };
  });
  return changed ? { store: { version: 1, items }, changed: true } : { store, changed: false };
}

export function listDiscussionsForVideo(
  store: VideoDiscussionsStore,
  videoKey: string,
): ReadonlyArray<VideoDiscussionRecord> {
  if (!videoKey) return [];
  return store.items
    .filter((item) => item.videoKey === videoKey)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function removeDiscussionFromStore(
  store: VideoDiscussionsStore,
  id: string,
): VideoDiscussionsStore {
  const items = store.items.filter((item) => item.id !== id);
  return items.length === store.items.length ? store : { version: 1, items };
}

export interface ResolvedVideoDiscussionItem {
  readonly record: VideoDiscussionRecord;
  readonly kind: "draft" | "thread";
  readonly title: string;
  readonly subtitle: string;
  readonly offlineThread: boolean;
}

/**
 * 将本地持久化的陪读记录与实时草稿/会话对齐：
 * - 已删/空的草稿不展示，避免点开空壳
 * - 已归档或已确认从已加载环境中删除的会话不展示
 * - 离线未加载环境的会话保留入口并标明状态，绝不误绑到同名/其他会话
 */
export function resolveVideoDiscussionItems(
  input: {
    readonly store: VideoDiscussionsStore;
    readonly videoKey: string;
    readonly queuedCreations?: ReadonlySet<string>;
    readonly drafts: Readonly<
      Record<
        string,
        {
          readonly text: string;
          readonly context?: { readonly records: ReadonlyArray<unknown> } | null | undefined;
        }
      >
    >;
    readonly threads: ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly id: ThreadId;
      readonly title: string;
      readonly archivedAt: string | null;
    }>;
  },
  resolve: MessageResolver,
): ReadonlyArray<ResolvedVideoDiscussionItem> {
  const records = listDiscussionsForVideo(input.store, input.videoKey);
  if (records.length === 0) return [];
  const loadedEnvs = new Set(input.threads.map((t) => t.environmentId));
  const byKey = new Map(input.threads.map((t) => [`${t.environmentId}:${t.id}`, t] as const));
  const out: ResolvedVideoDiscussionItem[] = [];
  for (const record of records) {
    const direction = videoDiscussionDirectionLabel(record, resolve);
    const timeLabel =
      record.timestampSec !== undefined && record.timestampSec > 0
        ? ` · ${formatTimestamp(record.timestampSec)}`
        : "";
    if (record.environmentId !== undefined && record.threadId !== undefined) {
      const live = byKey.get(`${record.environmentId}:${record.threadId}`);
      if (live !== undefined) {
        if (live.archivedAt !== null) continue;
        out.push({
          record,
          kind: "thread",
          title: live.title || `${direction}${timeLabel}`,
          subtitle: resolve(msg`Thread · ${{ direction }}${{ time: timeLabel }}`),
          offlineThread: false,
        });
      } else if (record.recoveryDraftKey && input.drafts[record.recoveryDraftKey]?.text.trim()) {
        const { environmentId: _env, threadId: _thread, ...rest } = record;
        out.push({
          record: { ...rest, draftKey: record.recoveryDraftKey },
          kind: "draft",
          title: `${direction}${timeLabel}`,
          subtitle: resolve(msg("Send failed · Restored to draft")),
          offlineThread: false,
        });
      } else if (input.queuedCreations?.has(`${record.environmentId}:${record.threadId}`)) {
        out.push({
          record,
          kind: "thread",
          title: `${direction}${timeLabel}`,
          subtitle: resolve(msg("Waiting for thread creation")),
          offlineThread: false,
        });
      } else if (!loadedEnvs.has(record.environmentId)) {
        out.push({
          record,
          kind: "thread",
          title: `${direction}${timeLabel}`,
          subtitle: resolve(msg`Thread (computer disconnected) · ${{ direction }}`),
          offlineThread: true,
        });
      }
      continue;
    }
    if (!record.draftKey) continue;
    const draft = input.drafts[record.draftKey];
    if (draft === undefined) continue;
    const hasContent = draft.text.trim().length > 0 || (draft.context?.records?.length ?? 0) > 0;
    if (!hasContent) continue;
    out.push({
      record,
      kind: "draft",
      title: `${direction}${timeLabel}`,
      subtitle: resolve(msg("Draft · Tap to continue editing")),
      offlineThread: false,
    });
  }
  return out;
}

export interface VideoDiscussionStorageAdapter {
  readonly readJson: (name: string) => unknown;
  readonly writeJson: (name: string, value: unknown) => Promise<void>;
}

const EMPTY_STORAGE_ADAPTER: VideoDiscussionStorageAdapter = {
  readJson: () => null,
  writeJson: () => Promise.resolve(),
};

let storageAdapter: VideoDiscussionStorageAdapter = EMPTY_STORAGE_ADAPTER;
let cachedStore: VideoDiscussionsStore | null = null;

export function configureVideoDiscussionStorage(
  adapter: VideoDiscussionStorageAdapter | null,
): void {
  storageAdapter = adapter ?? EMPTY_STORAGE_ADAPTER;
  cachedStore = null;
}

export function loadVideoDiscussions(): VideoDiscussionsStore {
  if (cachedStore !== null) return cachedStore;
  cachedStore = parseVideoDiscussionsStore(storageAdapter.readJson(DISCUSSIONS_FILE));
  return cachedStore;
}

function saveVideoDiscussions(store: VideoDiscussionsStore): void {
  cachedStore = store;
  void storageAdapter.writeJson(DISCUSSIONS_FILE, store);
}

export function resetVideoDiscussionsCacheForTest(): void {
  cachedStore = null;
}

export function recordVideoDiscussionDraft(input: {
  readonly id: string;
  readonly video: ActiveVideoContext;
  readonly direction: VideoDiscussionDirection;
  readonly customDirection?: string;
  readonly draftKey: string;
  readonly nowIso?: string;
}): VideoDiscussionRecord {
  const now = input.nowIso ?? new Date().toISOString();
  const record: VideoDiscussionRecord = {
    id: input.id,
    videoKey: input.video.identity.videoKey,
    videoUrl: input.video.identity.canonicalUrl,
    direction: input.direction,
    directionLabel: storedVideoDirectionLabel(input.direction, input.customDirection),
    timestampSec: Math.floor(Math.max(0, input.video.currentTime)),
    draftKey: input.draftKey,
    createdAt: now,
    updatedAt: now,
  };
  saveVideoDiscussions(upsertVideoDiscussion(loadVideoDiscussions(), record));
  return record;
}

/** 移动端的草稿发送转为真实线程后调用：把对应视频陪读绑定从 draftKey 迁到 environmentId + threadId。 */
export function promoteVideoDiscussionDraft(
  draftKey: string,
  thread: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly recoveryDraftKey?: string;
  },
): boolean {
  const result = promoteDraftInStore(loadVideoDiscussions(), draftKey, thread);
  if (result.changed) saveVideoDiscussions(result.store);
  return result.changed;
}

export function touchVideoDiscussion(id: string, timestampSec?: number): void {
  const store = loadVideoDiscussions();
  const target = store.items.find((item) => item.id === id);
  if (target === undefined) return;
  saveVideoDiscussions(
    upsertVideoDiscussion(store, {
      ...target,
      ...(timestampSec !== undefined
        ? { timestampSec: Math.floor(Math.max(0, timestampSec)) }
        : {}),
      updatedAt: new Date().toISOString(),
    }),
  );
}

export function removeVideoDiscussion(id: string): void {
  const store = loadVideoDiscussions();
  const next = removeDiscussionFromStore(store, id);
  if (next !== store) saveVideoDiscussions(next);
}
