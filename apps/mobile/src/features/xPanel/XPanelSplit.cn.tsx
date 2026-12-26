/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { HeaderHeightContext } from "@react-navigation/elements";
import { useIsFocused, useNavigationState } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { use, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Platform, Pressable, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useKeyboardState } from "react-native-keyboard-controller";
import { runOnJS } from "react-native-reanimated";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText } from "../../components/ui/AppText";
import { IconButton } from "../../components/ui/IconButton";
import { useDeviceType, useNativeLayoutMetrics } from "../../native/native-layout-metrics";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useThreadShell } from "../../state/entities";
import {
  useWorkspacePaneState,
  WorkspacePaneStateContext,
} from "../layout/adaptive-workspace-context";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import {
  currentWorkspaceSelections,
  hydrateWorkspaceSelections,
  rememberWorkspaceThread,
} from "../layout/workspace/workspace-selection-store";
import { WorkspaceThreadSidebar } from "../layout/workspace/WorkspaceThreadSidebar";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import { workspaceRoutesOf } from "../layout/workspace-overlay-routes";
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
  // 取窗口级的顶部安全区：页面内的可能随原生导航栏显隐变化，判定不能跟着布局变。
  const insets = useSafeAreaInsets();
  const top = useNativeLayoutMetrics()?.safeArea.top ?? insets.top;
  const direction =
    Platform.OS === "ios" && deviceType === "pad" ? splitDirection(window, top) : null;
  return { direction, saved, split: saved.full === "browser" ? null : direction, top };
}

/** 浏览器标签的内容：iPad 上与会话分屏，其他设备就是整屏浏览器。 */
export function XPanelSplit() {
  const deviceType = useDeviceType();
  return Platform.OS === "ios" && deviceType === "pad" ? <PadSplit /> : <XPanelScreen />;
}

function recentThread() {
  const last = currentWorkspaceSelections().threads;
  return last
    ? scopeThreadRef(EnvironmentId.make(last.environmentId), ThreadId.make(last.threadId))
    : null;
}

/** 会话窗格显示最近会话；进入本页、盖住本页的整页返回时各取一次。 */
function useChatThread(tabShown: boolean, focused: boolean) {
  const view = !tabShown ? "hidden" : focused ? "front" : "covered";
  const [chat, setChat] = useState<{ view: typeof view; thread: ScopedThreadRef | null }>({
    view: "hidden",
    thread: null,
  });
  // 渲染期间就定下来：放进 effect 会先挂一帧旧会话，把没看过的它标成已读。
  if (chat.view !== view) {
    setChat((previous) => ({
      view,
      thread: previous.view === "hidden" || view === "front" ? recentThread() : previous.thread,
    }));
  }
  // 内存里还没有时，可能只是盘还没读完。
  const missing = tabShown && !chat.thread;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 会话选择还没读完时等一次读盘
  useEffect(() => {
    if (!missing) return;
    void hydrateWorkspaceSelections().then(() => {
      setChat((previous) => ({ ...previous, thread: recentThread() }));
    });
  }, [missing]);
  const pick = (thread: ScopedThreadRef) => {
    rememberWorkspaceThread(thread);
    setChat((previous) => ({ ...previous, thread }));
  };
  return [tabShown ? chat.thread : null, pick] as const;
}

function PadSplit() {
  const { direction, saved, split, top } = useXPanelSplit();
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardState((keyboard) => keyboard.height);
  const slotActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const selected = useWorkspaceTabsSelector((state) => state.selectedTab === "x") !== false;
  const tabShown = slotActive && selected;
  const focused = useIsFocused();
  const [thread, pickThread] = useChatThread(tabShown, focused);
  const [listOpen, setListOpen] = useState(false);
  // 抽屉里的会话行和徽标都能推入整页；弹层盖在上面时抽屉留着。
  const pageOnTop = useNavigationState(
    (state) =>
      workspaceRoutesOf(state.routes.slice(0, state.index + 1)).workspace.at(-1)?.name !== "Home",
  );
  if (listOpen && !(tabShown && split && !pageOnTop)) setListOpen(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 抽屉开着时要让外层原生标签容器收起标签栏
  useEffect(() => {
    setSplitDrawerOpen(listOpen);
    return () => setSplitDrawerOpen(false);
  }, [listOpen]);
  // 拖动中的浏览器长度，松手才写进记忆。手势回调读 ref，不等重渲染。
  const [drag, setDrag] = useState<SplitDrag | null>(null);
  const dragRef = useRef<SplitDrag | null>(null);

  const side = split === "side";
  const total = side ? window.width : window.height - top;
  // 整屏会话盖在浏览器上面，浏览器窗格不改尺寸，回到分屏时网页原样。
  const chatFull = split !== null && saved.full === "chat";
  // 布局一变就换新对象（变回原样也是新的），按旧布局开始的拖动从此不认。
  const [layout, setLayout] = useState({ split, total, chatFull });
  // total 用 Object.is：尺寸读成 NaN 时 !== 永远不等，会一直重渲染。
  if (layout.split !== split || !Object.is(layout.total, total) || layout.chatFull !== chatFull) {
    setLayout({ split, total, chatFull });
  }
  const length = !split
    ? 0
    : drag?.layout === layout
      ? drag.length
      : splitBrowserLength(split, total, saved[split]);

  return (
    <View className="flex-1 bg-screen">
      {/* 拖动、旋转、进出分屏只改样式：浏览器窗格永远是第一个子元素，WebView 不会重建。 */}
      <View
        style={{
          flex: 1,
          paddingTop: split ? top : 0,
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
              dragRef.current = { layout, start: length, length };
            }}
            onDrag={(x, y) => {
              const active = dragRef.current;
              if (active?.layout !== layout) return;
              // 左右分时浏览器在右边，往右拖是变窄。
              const next = active.start + (side ? -x : y);
              dragRef.current = {
                ...active,
                length: splitBrowserLength(split, total, next / total),
              };
              setDrag(dragRef.current);
            }}
            onDragEnd={(success) => {
              const ended = dragRef.current;
              dragRef.current = null;
              setDrag(null);
              if (success && ended?.layout === layout && ended.length !== ended.start) {
                saveSplitPreference({ [split]: ended.length / total });
              }
            }}
          />
        ) : null}
        {split ? (
          <SplitChat
            thread={thread}
            front={focused}
            onPick={pickThread}
            full={chatFull}
            top={top}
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
                selectedThreadKey: thread
                  ? scopedThreadKey(thread.environmentId, thread.threadId)
                  : null,
                onSelectThread: (next) => {
                  pickThread(scopeThreadRef(next.environmentId, next.id));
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

interface SplitDrag {
  readonly layout: object;
  readonly start: number;
  readonly length: number;
}

function SplitDivider(props: {
  readonly direction: SplitDirection;
  readonly onDragStart: () => void;
  readonly onDrag: (x: number, y: number) => void;
  readonly onDragEnd: (success: boolean) => void;
}) {
  const start = useEffectEvent(() => props.onDragStart());
  const drag = useEffectEvent((x: number, y: number) => props.onDrag(x, y));
  const end = useEffectEvent((success: boolean) => props.onDragEnd(success));
  const [gesture] = useState(() =>
    Gesture.Pan()
      .onStart(() => {
        runOnJS(start)();
      })
      .onUpdate((event) => {
        runOnJS(drag)(event.translationX, event.translationY);
      })
      .onFinalize((_event, success) => {
        runOnJS(end)(success);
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
  readonly thread: ScopedThreadRef | null;
  /** 没有整页盖在浏览器上。 */
  readonly front: boolean;
  readonly onPick: (thread: ScopedThreadRef) => void;
  readonly full: boolean;
  readonly top: number;
  readonly onOpenList: () => void;
}) {
  const { thread } = props;
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardState((keyboard) => keyboard.height);
  const dockClearance = useWorkspaceTabControls()?.bottomClearance ?? 0;
  const shell = useThreadShell(thread);
  const paneState = useWorkspacePaneState();
  const selectDetail = useSelectWorkspaceDetail();
  const [handoffs, setHandoffs] = useState(0);
  // 里层导航器只许停在窗格的这个会话上：要去别处就交给外层，里层按新 key 重建。
  const handoff = (target: ReactNavigation.RootParamList["Thread"]) => {
    setHandoffs((count) => count + 1);
    if (target.draft) {
      selectDetail({ name: "Thread", params: { draft: target.draft } });
    } else if (target.environmentId && target.threadId) {
      props.onPick(
        scopeThreadRef(
          EnvironmentId.make(String(target.environmentId)),
          ThreadId.make(String(target.threadId)),
        ),
      );
    }
  };
  return (
    // 会话输入框按「窗格底边就是窗口底边」跟随键盘，键盘弹起时不能再给标签栏让位。
    <View
      className={props.full ? "absolute inset-x-0 bottom-0 bg-screen" : "flex-1"}
      style={{
        top: props.full ? props.top : 0,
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
              {/* 窗格没有检查器栏：关联会话、设备和本地预览走和竖屏一样的路。 */}
              <WorkspacePaneStateContext
                value={{ ...paneState, fileInspector: { supported: false, width: null } }}
              >
                {/* 换会话要连导航状态一起换：只换里层导航器，正文和发送目标会停在上一个会话。 */}
                <ThreadPreviewRoute
                  key={`${scopedThreadKey(thread.environmentId, thread.threadId)}:${handoffs}`}
                  environmentId={thread.environmentId}
                  threadId={thread.threadId}
                >
                  {(route) => {
                    const params: ReactNavigation.RootParamList["Thread"] = route.params;
                    return !params.draft &&
                      params.environmentId === thread.environmentId &&
                      params.threadId === thread.threadId ? (
                      <ThreadRouteScreen
                        route={route}
                        inspectorPresentation={{ onClose: props.onOpenList }}
                      />
                    ) : (
                      <PaneHandoff front={props.front} onHandoff={() => handoff(params)} />
                    );
                  }}
                </ThreadPreviewRoute>
              </WorkspacePaneStateContext>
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

/** 正文不挂，避免在旧标题下显示别的会话或把它标成已读。整页盖着时先等，用户另开了会话就以那个为准。 */
function PaneHandoff(props: { readonly front: boolean; readonly onHandoff: () => void }) {
  const handoff = useEffectEvent(() => props.onHandoff());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 里层导航器换了路由，外层要在上屏前跟着换
  useLayoutEffect(() => {
    if (props.front) handoff();
  }, [props.front]);
  return null;
}
