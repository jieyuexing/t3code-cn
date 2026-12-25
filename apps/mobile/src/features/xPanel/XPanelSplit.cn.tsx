/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { HeaderHeightContext } from "@react-navigation/elements";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { use, useEffect, useEffectEvent, useRef, useState } from "react";
import { Platform, Pressable, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useKeyboardState } from "react-native-keyboard-controller";
import { runOnJS } from "react-native-reanimated";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText } from "../../components/ui/AppText";
import { IconButton } from "../../components/ui/IconButton";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useDeviceType } from "../../native/native-layout-metrics";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useThreadShell } from "../../state/entities";
import {
  currentWorkspaceSelections,
  hydrateWorkspaceSelections,
} from "../layout/workspace/workspace-selection-store";
import { WorkspaceThreadSidebar } from "../layout/workspace/WorkspaceThreadSidebar";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import { InspectorContentScope } from "../threads/thread-inspector-preview";
import { ThreadPreviewRoute } from "../threads/thread-preview-route";
import { ThreadRouteScreen } from "../threads/ThreadRouteScreen";
import { splitBrowserLength, splitDirection, type SplitDirection } from "./splitLayout.cn";
import { saveSplitPreference, setSplitDrawerOpen, useSplitPreference } from "./splitStore.cn";
import { XPanelScreen } from "./XPanelScreen.cn";

const LIST_WIDTH = 320;

/** `direction` 为 null 表示这块屏幕不分屏（iPhone、安卓或窗口太小）。 */
export function useXPanelSplit() {
  const deviceType = useDeviceType();
  const window = useWindowDimensions();
  const saved = useSplitPreference();
  const direction = Platform.OS === "ios" && deviceType === "pad" ? splitDirection(window) : null;
  return { direction, saved, split: saved.full === "browser" ? null : direction };
}

/** 浏览器标签的内容：iPad 上与会话分屏，其他设备就是整屏浏览器。 */
export function XPanelSplit() {
  const deviceType = useDeviceType();
  return Platform.OS === "ios" && deviceType === "pad" ? <PadSplit /> : <XPanelScreen />;
}

type ChatThread = { readonly environmentId: string; readonly threadId: string };

const chatThreadKey = (thread: ChatThread) =>
  scopedThreadKey(EnvironmentId.make(thread.environmentId), ThreadId.make(thread.threadId));

/** 会话窗格跟着最近打开过的会话走；在抽屉里另选后，到别处打开新会话之前保持所选。 */
function useChatThread(tabShown: boolean) {
  const [chat, setChat] = useState<{ seen: string | null; thread: ChatThread | null }>({
    seen: null,
    thread: null,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 上次打开的会话记在工作区选择的模块变量里，回到本页时读一次
  useEffect(() => {
    if (!tabShown) return;
    void hydrateWorkspaceSelections().then(() => {
      const last = currentWorkspaceSelections().threads;
      const seen = last ? chatThreadKey(last) : null;
      setChat((previous) =>
        previous.seen === seen
          ? previous
          : {
              seen,
              thread: last ? { environmentId: last.environmentId, threadId: last.threadId } : null,
            },
      );
    });
  }, [tabShown]);
  const show = (thread: ChatThread) => setChat((previous) => ({ ...previous, thread }));
  return [chat.thread, show] as const;
}

function PadSplit() {
  const { direction, saved, split } = useXPanelSplit();
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardState((keyboard) => keyboard.height);
  const slotActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const selected = useWorkspaceTabsSelector((state) => state.selectedTab === "x") !== false;
  const tabShown = slotActive && selected;
  const [thread, showThread] = useChatThread(tabShown);
  const [listOpen, setListOpen] = useState(false);
  if (listOpen && !(tabShown && split)) setListOpen(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 抽屉开着时要让外层原生标签容器收起标签栏
  useEffect(() => {
    setSplitDrawerOpen(listOpen);
    return () => setSplitDrawerOpen(false);
  }, [listOpen]);
  // 拖动中的浏览器长度，松手才写进记忆。
  const [dragged, setDragged] = useState<number | null>(null);
  const dragStart = useRef(0);

  const side = split === "side";
  const total = side ? window.width : window.height - insets.top;
  const length = split ? (dragged ?? splitBrowserLength(split, total, saved[split])) : 0;
  // 整屏会话盖在浏览器上面，浏览器窗格不改尺寸，回到分屏时网页原样。
  const chatFull = split !== null && saved.full === "chat";

  return (
    <View className="flex-1 bg-screen">
      {/* 拖动、旋转、进出分屏只改样式：浏览器窗格永远是第一个子元素，WebView 不会重建。 */}
      <View
        style={{
          flex: 1,
          paddingTop: split ? insets.top : 0,
          flexDirection: side ? "row-reverse" : "column",
        }}
      >
        <View
          collapsable={false}
          accessibilityElementsHidden={chatFull}
          style={split ? (side ? { width: length } : { height: length }) : { flex: 1 }}
        >
          <XPanelScreen
            split={
              split
                ? {
                    bottomInset: side ? (chatFull ? 0 : keyboardHeight) || insets.bottom : 0,
                    onFullBrowser: () => saveSplitPreference({ full: "browser" }),
                  }
                : undefined
            }
            onSplit={direction ? () => saveSplitPreference({ full: null }) : undefined}
          />
        </View>
        {split && !chatFull ? (
          <SplitDivider
            direction={split}
            onDragStart={() => {
              dragStart.current = length;
            }}
            onDrag={(x, y) => {
              // 左右分时浏览器在右边，往右拖是变窄。
              const next = dragStart.current + (side ? -x : y);
              setDragged(splitBrowserLength(split, total, next / total));
            }}
            onDragEnd={() => {
              if (dragged === null) return;
              saveSplitPreference({ [split]: dragged / total });
              setDragged(null);
            }}
          />
        ) : null}
        {split ? (
          <SplitChat
            thread={tabShown ? thread : null}
            full={chatFull}
            onOpenList={() => setListOpen(true)}
          />
        ) : null}
      </View>
      {/* 分隔条带 z-10，容器被拍平后会压到抽屉上。 */}
      {listOpen ? (
        <View className="absolute inset-0 z-20 flex-row">
          <View style={{ width: LIST_WIDTH }}>
            <WorkspaceThreadSidebar
              drawer={{
                width: LIST_WIDTH,
                selectedThreadKey: thread ? chatThreadKey(thread) : null,
                onSelectThread: (next) => {
                  showThread({
                    environmentId: String(next.environmentId),
                    threadId: String(next.id),
                  });
                  setListOpen(false);
                },
              }}
            />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭会话列表"
            className="flex-1 bg-black/30"
            onPress={() => setListOpen(false)}
          />
        </View>
      ) : null}
    </View>
  );
}

function SplitDivider(props: {
  readonly direction: SplitDirection;
  readonly onDragStart: () => void;
  readonly onDrag: (x: number, y: number) => void;
  readonly onDragEnd: () => void;
}) {
  const start = useEffectEvent(() => props.onDragStart());
  const drag = useEffectEvent((x: number, y: number) => props.onDrag(x, y));
  const end = useEffectEvent(() => props.onDragEnd());
  const [gesture] = useState(() =>
    Gesture.Pan()
      .onStart(() => {
        runOnJS(start)();
      })
      .onUpdate((event) => {
        runOnJS(drag)(event.translationX, event.translationY);
      })
      .onFinalize(() => {
        runOnJS(end)();
      }),
  );
  const side = props.direction === "side";
  return (
    <GestureDetector gesture={gesture}>
      <View
        accessibilityLabel="拖动调整分屏比例"
        className={
          side
            ? "z-10 -mx-3 w-6 items-center justify-center self-stretch"
            : "z-10 -my-3 h-6 items-center justify-center self-stretch"
        }
      >
        <View
          className={side ? "absolute h-full w-px bg-border" : "absolute h-px w-full bg-border"}
        />
        <View
          className={
            side
              ? "h-10 w-1.5 rounded-full bg-foreground-muted"
              : "h-1.5 w-10 rounded-full bg-foreground-muted"
          }
        />
      </View>
    </GestureDetector>
  );
}

/** 会话窗格。浏览器标签没被选中时不挂会话页，免得在后台把它标成已读；草稿在全局仓库里。 */
function SplitChat(props: {
  readonly thread: ChatThread | null;
  readonly full: boolean;
  readonly onOpenList: () => void;
}) {
  const { thread } = props;
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardState((keyboard) => keyboard.height);
  const dockClearance = useWorkspaceTabControls()?.bottomClearance ?? 0;
  const shell = useThreadShell(
    thread
      ? scopeThreadRef(EnvironmentId.make(thread.environmentId), ThreadId.make(thread.threadId))
      : null,
  );
  return (
    // 会话输入框按「窗格底边就是窗口底边」跟随键盘，键盘弹起时不能再给标签栏让位。
    <View
      className={props.full ? "absolute inset-x-0 bottom-0 bg-screen" : "flex-1"}
      style={{
        top: props.full ? insets.top : 0,
        paddingBottom: keyboardHeight > 0 ? 0 : dockClearance,
      }}
    >
      <View className="flex-row items-center border-b border-border px-2">
        <IconButton accessibilityLabel="会话列表" icon="sidebar.left" onPress={props.onOpenList} />
        <AppText
          numberOfLines={1}
          className="min-w-0 flex-1 text-base font-t3-bold text-foreground"
        >
          {shell?.title ?? "会话"}
        </AppText>
        {props.full ? (
          <IconButton
            accessibilityLabel="分屏"
            icon="square.split.2x1"
            onPress={() => saveSplitPreference({ full: null })}
          />
        ) : (
          <IconButton
            accessibilityLabel="整屏会话"
            icon="arrow.up.left.and.arrow.down.right"
            disabled={!thread}
            onPress={() => saveSplitPreference({ full: "chat" })}
          />
        )}
      </View>
      {thread ? (
        <HeaderHeightContext value={0}>
          <SafeAreaInsetsContext
            value={{ ...insets, top: 0, bottom: keyboardHeight > 0 ? insets.bottom : 0 }}
          >
            <InspectorContentScope>
              <ThreadPreviewRoute environmentId={thread.environmentId} threadId={thread.threadId}>
                {(route) => (
                  <ThreadRouteScreen
                    route={route}
                    inspectorPresentation={{ onClose: props.onOpenList }}
                  />
                )}
              </ThreadPreviewRoute>
            </InspectorContentScope>
          </SafeAreaInsetsContext>
        </HeaderHeightContext>
      ) : (
        <View className="flex-1 items-center justify-center px-6">
          <Pressable
            accessibilityRole="button"
            className="h-11 justify-center rounded-full bg-secondary px-5 active:opacity-75"
            onPress={props.onOpenList}
          >
            <AppText className="text-sm text-secondary-foreground">选择一个会话</AppText>
          </Pressable>
        </View>
      )}
    </View>
  );
}
