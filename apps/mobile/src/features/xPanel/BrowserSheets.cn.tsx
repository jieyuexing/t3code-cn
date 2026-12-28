/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { useAtomValue } from "@effect/atom-react";
import { researchCopy } from "@t3tools/client-runtime/mobile-research/copy";
import { canHostResearch, keyOf } from "@t3tools/client-runtime/mobile-research/threads";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useLocale } from "gt-react-native";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Sheet } from "../../components/ui/Sheet";
import { cn } from "../../lib/cn";
import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import { steadyNavigationThreadShellsAtom } from "../../state/threads";
import { threadOutboxManager } from "../../state/thread-outbox";
import { composerDraftsAtom } from "../../state/use-composer-drafts";
import { researchRolesAtom } from "../research/mobileResearch.cn";
import type { BrowserBookmarksDocument } from "./browserBookmarks.cn";
import { BROWSER_AI_PRESETS, type BrowserAiPreset } from "./browserQuote.cn";
import type { BrowserTabsState } from "./browserTabs.cn";
import { MAX_BROWSER_TABS } from "./browserTabs.cn";
import type { ChildQuoteTarget, QuoteTarget } from "./browserAi.cn";
import {
  VIDEO_DIRECTION_PRESETS,
  formatTimestamp,
  resolveVideoDirectionLabel,
  resolveVideoDiscussionItems,
  type ActiveVideoContext,
  type VideoContextResolution,
  type VideoDiscussionDirection,
  type VideoDiscussionRecord,
} from "./videoDiscussion.cn";
import { loadVideoDiscussions } from "./videoDiscussionStore.cn";

const listStyle = { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32, gap: 6 } as const;

function Row(props: {
  readonly title: string;
  readonly subtitle?: string;
  readonly selected?: boolean;
  readonly onPress: () => void;
  readonly trailing?: {
    readonly label: string;
    readonly accessibilityLabel?: string;
    readonly onPress: () => void;
  };
}) {
  return (
    <View
      className={cn(
        "flex-row items-center gap-2 rounded-xl border border-border px-3 py-2.5",
        props.selected && "border-primary bg-primary/10",
      )}
    >
      <Pressable accessibilityRole="button" onPress={props.onPress} className="min-w-0 flex-1">
        <Text numberOfLines={1} className="text-sm font-medium text-foreground">
          {props.title}
        </Text>
        {props.subtitle ? (
          <Text numberOfLines={1} className="mt-0.5 text-xs text-foreground-muted">
            {props.subtitle}
          </Text>
        ) : null}
      </Pressable>
      {props.trailing ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={props.trailing.accessibilityLabel}
          onPress={props.trailing.onPress}
          className="h-8 items-center justify-center rounded-lg border border-foreground-muted/40 bg-secondary px-3 active:opacity-75"
        >
          <Text className="text-xs font-medium text-foreground">{props.trailing.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function BrowserTabsSheet(props: {
  readonly state: BrowserTabsState;
  readonly onSelect: (id: string) => void;
  readonly onCloseTab: (id: string) => void;
  readonly onNewTab: () => void;
  readonly onDismiss: () => void;
}) {
  const full = props.state.tabs.length >= MAX_BROWSER_TABS;
  return (
    <Sheet
      title={`标签（${props.state.tabs.length}/${MAX_BROWSER_TABS}）`}
      onClose={props.onDismiss}
    >
      <ScrollView contentContainerStyle={listStyle}>
        {props.state.tabs.map((tab) => (
          <Row
            key={tab.id}
            title={tab.title || tab.url}
            subtitle={tab.url}
            selected={tab.id === props.state.activeId}
            onPress={() => props.onSelect(tab.id)}
            trailing={{ label: "关闭", onPress: () => props.onCloseTab(tab.id) }}
          />
        ))}
        <Row
          title={full ? "标签已满 8 个，新页面会在当前标签打开" : "+ 新标签（X 首页）"}
          onPress={props.onNewTab}
        />
      </ScrollView>
    </Sheet>
  );
}

export function BrowserBookmarksSheet(props: {
  readonly doc: BrowserBookmarksDocument;
  readonly notice: string | null;
  readonly readOnly: boolean;
  readonly onOpen: (url: string) => void;
  readonly onRemove: (url: string) => void;
  readonly onDismiss: () => void;
}) {
  return (
    <Sheet title="书签" onClose={props.onDismiss}>
      <ScrollView contentContainerStyle={listStyle}>
        {props.notice ? (
          <Text className="pb-1 text-xs text-foreground-muted">{props.notice}</Text>
        ) : null}
        {props.doc.items.map((item) => (
          <Row
            key={item.id}
            title={item.title}
            subtitle={item.url}
            onPress={() => props.onOpen(item.url)}
            {...(props.readOnly
              ? {}
              : { trailing: { label: "删除", onPress: () => props.onRemove(item.url) } })}
          />
        ))}
      </ScrollView>
    </Sheet>
  );
}

const MAX_TARGET_THREADS = 20;

function recentThreads(threads: ReadonlyArray<EnvironmentThreadShell>) {
  return threads
    .filter((thread) => thread.archivedAt === null)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_TARGET_THREADS);
}

const PLATFORM_LABELS = {
  youtube: "YouTube",
  x: "X 视频",
  web: "网页视频",
} as const;

function videoSubtitleSummary(video: ActiveVideoContext): string {
  if (video.subtitleSource === "textTracks") {
    return `已加载字幕 ${video.cues.length} 条（截至当前进度）`;
  }
  if (video.subtitleSource === "kiss") {
    return `KISS 双语字幕 ${video.kissLines.length} 条`;
  }
  return "未读到已加载字幕，仅附视频链接与进度";
}

export function BrowserAiSheet(props: {
  readonly initialPreset?: BrowserAiPreset["id"] | null;
  readonly busy: boolean;
  /** 有子会话正在新建；面板照常可关。 */
  readonly creatingChild?: boolean;
  readonly video?: VideoContextResolution | null;
  readonly videoLoading?: boolean;
  readonly onRun: (
    preset: BrowserAiPreset | null,
    target: QuoteTarget | ChildQuoteTarget,
    title: string,
  ) => void;
  readonly onStartVideoDiscussion?: (input: {
    readonly video: ActiveVideoContext;
    readonly direction: VideoDiscussionDirection;
    readonly customDirection: string;
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  }) => void;
  readonly onOpenVideoDiscussion?: (discussion: VideoDiscussionRecord) => void;
  readonly onAppendVideoQuote?: (
    discussion: VideoDiscussionRecord,
    video: ActiveVideoContext,
  ) => void;
  readonly onDismiss: () => void;
}) {
  const [presetId, setPresetId] = useState<BrowserAiPreset["id"] | null>(
    props.initialPreset ?? null,
  );
  const [direction, setDirection] = useState<VideoDiscussionDirection>("english");
  const [customDirection, setCustomDirection] = useState("");
  const allThreads = useAtomValue(steadyNavigationThreadShellsAtom);
  const drafts = useAtomValue(composerDraftsAtom);
  const queued = useAtomValue(threadOutboxManager.queuedMessagesByThreadKeyAtom);
  const threads = recentThreads(allThreads);
  const research = researchCopy(useLocale());
  const roles = useAtomValue(researchRolesAtom);
  const permissions = useAtomValue(threadRowPermissionsAtom);
  const childHosts = new Set(
    threads.filter(
      (thread) =>
        permissions.get(thread.environmentId)?.canOperateThread === true &&
        canHostResearch(thread, roles.get(keyOf(thread)), research),
    ),
  );
  const preset = BROWSER_AI_PRESETS.find((item) => item.id === presetId) ?? null;
  const latest = threads[0];
  const activeVideo = props.video?.status === "ok" ? props.video.video : null;
  const directionLabel = resolveVideoDirectionLabel(direction, customDirection);
  const videoDiscussions = useMemo(() => {
    if (activeVideo === null) return [];
    return resolveVideoDiscussionItems({
      store: loadVideoDiscussions(),
      queuedCreations: new Set(
        Object.values(queued)
          .flat()
          .filter((item) => item.creation)
          .map((item) => `${item.environmentId}:${item.threadId}`),
      ),
      videoKey: activeVideo.identity.videoKey,
      drafts,
      threads: allThreads,
    });
  }, [activeVideo, drafts, allThreads, queued]);
  const videoTime =
    activeVideo === null
      ? ""
      : activeVideo.duration > 0
        ? `${formatTimestamp(activeVideo.currentTime)} / ${formatTimestamp(activeVideo.duration)}`
        : formatTimestamp(activeVideo.currentTime);
  const videoSlot =
    activeVideo?.identity.videoCount &&
    activeVideo.identity.videoCount > 1 &&
    activeVideo.identity.videoIndex !== undefined
      ? ` · 第 ${activeVideo.identity.videoIndex + 1}/${activeVideo.identity.videoCount} 个`
      : "";
  const canStartVideo =
    activeVideo !== null && latest !== undefined && props.onStartVideoDiscussion !== undefined;

  return (
    <Sheet title="AI" dismissDisabled={props.busy} onClose={props.onDismiss}>
      {props.creatingChild ? (
        <Text accessibilityLiveRegion="polite" className="px-4 pt-2 text-xs text-foreground">
          正在新建子会话，可以先关掉，建好后引文在它的输入框里。
        </Text>
      ) : null}
      <ScrollView contentContainerStyle={listStyle}>
        {props.videoLoading ? (
          <Text className="pb-1 text-xs text-foreground-muted">
            正在读取当前视频进度与已加载字幕…
          </Text>
        ) : null}
        {activeVideo !== null ? (
          <View className="mb-2 gap-2 rounded-xl border border-border bg-secondary/40 p-3">
            <View className="gap-0.5">
              <Text numberOfLines={2} className="text-sm font-medium text-foreground">
                {activeVideo.title}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {`${PLATFORM_LABELS[activeVideo.identity.platform]} · ${videoTime}${videoSlot}`}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {videoSubtitleSummary(activeVideo)}
              </Text>
            </View>
            <View className="flex-row flex-wrap gap-2">
              {VIDEO_DIRECTION_PRESETS.map((item) => (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  onPress={() => setDirection(item.id)}
                  className={cn(
                    "rounded-full border border-border px-3 py-1.5",
                    item.id === direction && "border-primary bg-primary/10",
                  )}
                >
                  <Text className="text-xs text-foreground">{item.label}</Text>
                </Pressable>
              ))}
            </View>
            {direction === "custom" ? (
              <TextInput
                value={customDirection}
                onChangeText={setCustomDirection}
                placeholder="自填讨论方向（如：拆解技术方案，可留空）"
                maxLength={40}
                className="h-9 rounded-lg border border-border bg-screen px-3 text-xs text-foreground"
              />
            ) : null}
            {canStartVideo ? (
              <Row
                title={`+ 新建「${directionLabel}」陪读草稿`}
                subtitle="附当前进度引用写进新草稿，不会自动发送，可为同一视频开多个会话"
                onPress={() =>
                  !props.busy &&
                  props.onStartVideoDiscussion?.({
                    video: activeVideo,
                    direction,
                    customDirection,
                    environmentId: latest.environmentId,
                    projectId: latest.projectId,
                  })
                }
              />
            ) : latest === undefined ? (
              <Text className="text-xs text-foreground-muted">
                还没有会话项目，先连上电脑并建一个会话。
              </Text>
            ) : null}
            {videoDiscussions.length > 0 ? (
              <View className="gap-1.5 pt-1">
                <Text className="text-xs text-foreground-muted">
                  本视频已有的草稿与会话（{videoDiscussions.length}）
                </Text>
                {videoDiscussions.map((item) => (
                  <Row
                    key={item.record.id}
                    title={item.title}
                    subtitle={item.subtitle}
                    onPress={() => !props.busy && props.onOpenVideoDiscussion?.(item.record)}
                    {...(props.onAppendVideoQuote
                      ? {
                          trailing: {
                            label: "附引用",
                            onPress: () =>
                              !props.busy && props.onAppendVideoQuote?.(item.record, activeVideo),
                          },
                        }
                      : {})}
                  />
                ))}
              </View>
            ) : null}
            <Text className="text-xs text-foreground-muted">
              只取已加载的字幕片段。引用会保存在草稿里，由你确认发送。
            </Text>
          </View>
        ) : props.video?.status === "none" ? (
          <Text className="pb-1 text-xs text-foreground-muted">{props.video.reason}</Text>
        ) : null}

        <Text className="text-xs text-foreground-muted">
          {activeVideo !== null
            ? "也可以把选中文字或网页正文放进会话。"
            : "选区优先，没有选区引用页面正文；写进会话输入框，不会自动发送。"}
        </Text>
        <View className="flex-row flex-wrap gap-2 py-1">
          {[null, ...BROWSER_AI_PRESETS].map((item) => (
            <Pressable
              key={item?.id ?? "ask"}
              accessibilityRole="button"
              onPress={() => setPresetId(item?.id ?? null)}
              className={cn(
                "rounded-full border border-border px-3 py-1.5",
                (item?.id ?? null) === presetId && "border-primary bg-primary/10",
              )}
            >
              <Text className="text-xs text-foreground">{item?.label ?? "问 AI"}</Text>
            </Pressable>
          ))}
        </View>
        <Text className="pt-2 text-xs text-foreground-muted">发到哪个会话</Text>
        {childHosts.size > 0 ? (
          <Text className="text-xs text-foreground-muted">
            点会话写进它的输入框；点「+ 子会话」在它下面新建一个子会话再写。
          </Text>
        ) : null}
        {latest ? (
          <Row
            title="+ 新建草稿"
            subtitle={`与最近的「${latest.title}」同一项目`}
            onPress={() =>
              !props.busy &&
              props.onRun(
                preset,
                { kind: "new", environmentId: latest.environmentId, projectId: latest.projectId },
                "网页引文",
              )
            }
          />
        ) : (
          <Text className="text-xs text-foreground-muted">
            还没有会话，先连上电脑并建一个会话。
          </Text>
        )}
        {threads.map((thread) => (
          <Row
            key={`${thread.environmentId}:${thread.id}`}
            title={thread.title}
            onPress={() =>
              !props.busy &&
              props.onRun(
                preset,
                { kind: "thread", environmentId: thread.environmentId, threadId: thread.id },
                thread.title,
              )
            }
            {...(childHosts.has(thread)
              ? {
                  trailing: {
                    label: "+ 子会话",
                    accessibilityLabel: `在「${thread.title}」下新建子会话`,
                    onPress: () =>
                      !props.busy &&
                      props.onRun(preset, { kind: "child", main: thread }, thread.title),
                  },
                }
              : {})}
          />
        ))}
      </ScrollView>
    </Sheet>
  );
}

export type ContextAction =
  | "open-link"
  | "background-link"
  | "copy-link"
  | "share-link"
  | "external-link"
  | "open-image"
  | "copy-image"
  | "share-image";

const LINK_ACTIONS: ReadonlyArray<readonly [ContextAction, string]> = [
  ["open-link", "在新标签打开"],
  ["background-link", "在后台标签打开"],
  ["copy-link", "复制链接"],
  ["share-link", "分享链接"],
  ["external-link", "在系统浏览器打开"],
];
const IMAGE_ACTIONS: ReadonlyArray<readonly [ContextAction, string]> = [
  ["open-image", "在新标签打开图片"],
  ["copy-image", "复制图片地址"],
  ["share-image", "下载并分享图片"],
];

/** 长按网页里的链接或图片弹出的菜单。 */
export function BrowserContextSheet(props: {
  readonly link: string;
  readonly image: string;
  readonly text: string;
  readonly onAction: (action: ContextAction) => void;
  readonly onDismiss: () => void;
}) {
  const actions = [...(props.link ? LINK_ACTIONS : []), ...(props.image ? IMAGE_ACTIONS : [])];
  return (
    <Sheet title={props.text || props.link || props.image} onClose={props.onDismiss}>
      <ScrollView contentContainerStyle={listStyle}>
        <Text numberOfLines={2} className="text-xs text-foreground-muted">
          {props.link || props.image}
        </Text>
        {actions.map(([action, title]) => (
          <Row key={action} title={title} onPress={() => props.onAction(action)} />
        ))}
      </ScrollView>
    </Sheet>
  );
}
