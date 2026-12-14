/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Sheet } from "../../components/ui/Sheet";
import { cn } from "../../lib/cn";
import { steadyNavigationThreadShellsAtom } from "../../state/threads";
import type { BrowserBookmarksDocument } from "./browserBookmarks.cn";
import { BROWSER_AI_PRESETS, type BrowserAiPreset } from "./browserQuote.cn";
import type { BrowserTabsState } from "./browserTabs.cn";
import { MAX_BROWSER_TABS } from "./browserTabs.cn";
import type { QuoteTarget } from "./browserAi.cn";

const listStyle = { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32, gap: 6 } as const;

function Row(props: {
  readonly title: string;
  readonly subtitle?: string;
  readonly selected?: boolean;
  readonly onPress: () => void;
  readonly trailing?: { readonly label: string; readonly onPress: () => void };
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

export function BrowserAiSheet(props: {
  readonly initialPreset?: BrowserAiPreset["id"] | null;
  readonly busy: boolean;
  readonly onRun: (preset: BrowserAiPreset | null, target: QuoteTarget, title: string) => void;
  readonly onDismiss: () => void;
}) {
  const [presetId, setPresetId] = useState<BrowserAiPreset["id"] | null>(
    props.initialPreset ?? null,
  );
  const threads = recentThreads(useAtomValue(steadyNavigationThreadShellsAtom));
  const preset = BROWSER_AI_PRESETS.find((item) => item.id === presetId) ?? null;
  const latest = threads[0];
  return (
    <Sheet title="AI" dismissDisabled={props.busy} onClose={props.onDismiss}>
      <ScrollView contentContainerStyle={listStyle}>
        <Text className="text-xs text-foreground-muted">
          选区优先，没有选区引用页面正文；写进会话输入框，不会自动发送。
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
