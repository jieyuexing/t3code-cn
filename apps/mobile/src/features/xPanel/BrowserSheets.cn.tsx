import { useAtomValue } from "@effect/atom-react";
import { researchCopy } from "@t3tools/client-runtime/mobile-research/copy";
import { canHostResearch, keyOf } from "@t3tools/client-runtime/mobile-research/threads";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { msg, part, plural, T, useGT, useMessages, type Msg, useLocale } from "gt-react-native";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, TextInput, View } from "react-native";

import type { MessageResolver } from "../../i18n/messages";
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
  videoDirectionLabel,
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
  const gt = useGT();
  const full = props.state.tabs.length >= MAX_BROWSER_TABS;
  return (
    <Sheet
      title={gt`Tabs (${{ count: props.state.tabs.length }}/${{ max: MAX_BROWSER_TABS }})`}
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
            trailing={{ label: gt`Close`, onPress: () => props.onCloseTab(tab.id) }}
          />
        ))}
        <Row
          title={
            full
              ? gt`All 8 tabs are in use. New pages open in the current tab.`
              : gt`+ New tab (X home)`
          }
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
  const gt = useGT();
  return (
    <Sheet title={gt`Bookmarks`} onClose={props.onDismiss}>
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
              : { trailing: { label: gt`Delete`, onPress: () => props.onRemove(item.url) } })}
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
  x: msg("X video"),
  web: msg("Web video"),
} as const;

function videoSubtitleSummary(video: ActiveVideoContext, resolve: MessageResolver): string {
  if (video.subtitleSource === "textTracks") {
    const count = video.cues.length;
    return resolve(
      msg`${plural(
        { count },
        {
          one: part`${{ count }} loaded subtitle (up to this point)`,
          other: part`${{ count }} loaded subtitles (up to this point)`,
        },
      )}`,
    );
  }
  if (video.subtitleSource === "kiss") {
    const count = video.kissLines.length;
    return resolve(
      msg`${plural(
        { count },
        {
          one: part`${{ count }} KISS bilingual subtitle`,
          other: part`${{ count }} KISS bilingual subtitles`,
        },
      )}`,
    );
  }
  return resolve(msg`No loaded subtitles. Only the video link and progress will be attached.`);
}

export function BrowserAiSheet(props: {
  readonly initialPreset?: BrowserAiPreset["id"] | null;
  readonly busy: boolean;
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
  const gt = useGT();
  const m = useMessages();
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
  const directionLabel = videoDirectionLabel(direction, m, customDirection);
  const videoDiscussions = useMemo(() => {
    if (activeVideo === null) return [];
    return resolveVideoDiscussionItems(
      {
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
      },
      m,
    );
  }, [activeVideo, drafts, allThreads, queued, m]);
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
      ? gt` · ${{ index: activeVideo.identity.videoIndex + 1 }}/${{ count: activeVideo.identity.videoCount }}`
      : "";
  const canStartVideo =
    activeVideo !== null && latest !== undefined && props.onStartVideoDiscussion !== undefined;

  return (
    <Sheet title="AI" dismissDisabled={props.busy} onClose={props.onDismiss}>
      <ScrollView contentContainerStyle={listStyle}>
        {props.videoLoading ? (
          <Text className="pb-1 text-xs text-foreground-muted">
            <T>Reading video progress and loaded subtitles…</T>
          </Text>
        ) : null}
        {activeVideo !== null ? (
          <View className="mb-2 gap-2 rounded-xl border border-border bg-secondary/40 p-3">
            <View className="gap-0.5">
              <Text numberOfLines={2} className="text-sm font-medium text-foreground">
                {activeVideo.title}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {`${m(PLATFORM_LABELS[activeVideo.identity.platform])} · ${videoTime}${videoSlot}`}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {videoSubtitleSummary(activeVideo, m)}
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
                  <Text className="text-xs text-foreground">{m(item.label)}</Text>
                </Pressable>
              ))}
            </View>
            {direction === "custom" ? (
              <TextInput
                value={customDirection}
                onChangeText={setCustomDirection}
                placeholder={gt`Your discussion topic (optional, e.g. break down the technical approach)`}
                maxLength={40}
                className="h-9 rounded-lg border border-border bg-screen px-3 text-xs text-foreground"
              />
            ) : null}
            {canStartVideo ? (
              <Row
                title={gt`+ New “${{ directionLabel }}” discussion draft`}
                subtitle={gt`Quote the current progress in an unsent draft. You can start multiple threads for the same video.`}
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
                <T>Connect to your computer and create a thread first.</T>
              </Text>
            ) : null}
            {videoDiscussions.length > 0 ? (
              <View className="gap-1.5 pt-1">
                <Text className="text-xs text-foreground-muted">
                  {gt`${plural(
                    { count: videoDiscussions.length },
                    {
                      one: part`Existing drafts and threads for this video (${{ count: videoDiscussions.length }} item)`,
                      other: part`Existing drafts and threads for this video (${{ count: videoDiscussions.length }} items)`,
                    },
                  )}`}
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
                            label: gt`Attach quote`,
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
              <T>
                Only loaded subtitles are quoted. The quote stays in the draft until you send it.
              </T>
            </Text>
          </View>
        ) : props.video?.status === "none" ? (
          <Text className="pb-1 text-xs text-foreground-muted">{m(props.video.reason)}</Text>
        ) : null}

        <Text className="text-xs text-foreground-muted">
          {activeVideo !== null
            ? gt`You can also add selected text or the page body to a thread.`
            : gt`Quote the selection, or the page body if nothing is selected. The quote goes into the composer without sending.`}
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
              <Text className="text-xs text-foreground">{item ? m(item.label) : gt`Ask AI`}</Text>
            </Pressable>
          ))}
        </View>
        <Text className="pt-2 text-xs text-foreground-muted">
          <T>Choose a thread</T>
        </Text>
        {childHosts.size > 0 ? (
          <Text className="text-xs text-foreground-muted">
            <T>
              Tap a thread to add the quote to its composer, or tap “+ Child thread” to create a
              child thread first.
            </T>
          </Text>
        ) : null}
        {latest ? (
          <Row
            title={gt`+ New draft`}
            subtitle={gt`In the same project as “${{ title: latest.title }}”`}
            onPress={() =>
              !props.busy &&
              props.onRun(
                preset,
                { kind: "new", environmentId: latest.environmentId, projectId: latest.projectId },
                gt`Web quote`,
              )
            }
          />
        ) : (
          <Text className="text-xs text-foreground-muted">
            <T>No threads yet. Connect to your computer and create one.</T>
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
                    label: gt`+ Child thread`,
                    accessibilityLabel: gt`Create a child thread under “${{ title: thread.title }}”`,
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

export const OPEN_IN_SYSTEM_BROWSER = msg({
  context: "browser menu action",
})`Open in system browser`;

const LINK_ACTIONS: ReadonlyArray<readonly [ContextAction, string | Msg]> = [
  ["open-link", msg("Open in new tab")],
  ["background-link", msg("Open in background tab")],
  ["copy-link", msg("Copy link")],
  ["share-link", msg("Share link")],
  ["external-link", OPEN_IN_SYSTEM_BROWSER],
];
const IMAGE_ACTIONS: ReadonlyArray<readonly [ContextAction, string]> = [
  ["open-image", msg("Open image in new tab")],
  ["copy-image", msg("Copy image address")],
  ["share-image", msg("Download and share image")],
];

/** 长按网页里的链接或图片弹出的菜单。 */
export function BrowserContextSheet(props: {
  readonly link: string;
  readonly image: string;
  readonly text: string;
  readonly onAction: (action: ContextAction) => void;
  readonly onDismiss: () => void;
}) {
  const m = useMessages();
  const actions = [...(props.link ? LINK_ACTIONS : []), ...(props.image ? IMAGE_ACTIONS : [])];
  return (
    <Sheet title={props.text || props.link || props.image} onClose={props.onDismiss}>
      <ScrollView contentContainerStyle={listStyle}>
        <Text numberOfLines={2} className="text-xs text-foreground-muted">
          {props.link || props.image}
        </Text>
        {actions.map(([action, title]) => (
          <Row key={action} title={m(title)} onPress={() => props.onAction(action)} />
        ))}
      </ScrollView>
    </Sheet>
  );
}
