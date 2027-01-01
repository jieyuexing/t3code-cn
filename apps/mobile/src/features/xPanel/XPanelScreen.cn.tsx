import { getMessages, msg, useGT, useMessages } from "gt-react-native";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { StackActions, useIsFocused, useNavigation } from "@react-navigation/native";
import * as Clipboard from "expo-clipboard";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Pressable, Share, View, type GestureResponderEvent } from "react-native";
import Animated, { FadeOut } from "react-native-reanimated";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import type { WebViewScrollEvent } from "react-native-webview/lib/WebViewTypes";
import RNCWebViewModule from "react-native-webview/lib/NativeRNCWebViewModule";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { IconButton } from "../../components/ui/IconButton";
import {
  useHasWorkspaceAppBar,
  WorkspaceAppBar,
} from "../../components/ui/WorkspaceAppBar.android";
import { useAppForeground } from "../../lib/appState";
import { useHardwareBack } from "../../lib/backHandler";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { uuidv4 } from "../../lib/uuid";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";
import { useSuppressAndroidHomeFab } from "../home/FabScrollContext";
import { useWorkspaceTabsSelector } from "../layout/workspace/WorkspaceTabsContext";
import { useEnabledNavigationTabs } from "../layout/workspace/navigation-tabs";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { openSettings } from "../settings/settings-navigation";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import {
  BrowserAiSheet,
  BrowserBookmarksSheet,
  BrowserContextSheet,
  BrowserTabsSheet,
  type ContextAction,
} from "./BrowserSheets.cn";
import { X_PANEL_TAB_LABELS } from "./xPanelTab.cn";
import { ScriptsSheet, type PageMenuCommand } from "./ScriptsSheet.cn";
import { STUDY_MODE_LABELS, StudySheet, type StudyRequest } from "./StudySheet.cn";
import {
  appendVideoQuoteToDiscussion,
  createVideoDiscussionDraft,
  deliverQuoteToChildThread,
  deliverQuoteToDraft,
  type ChildQuoteTarget,
} from "./browserAi.cn";
import { isDubScript } from "./dubBridge.cn";
import {
  isAllowedVideoPageUrl,
  videoDiscussionDirectionLabel,
  selectActiveVideoContext,
  videoContextRequestScript,
  type ActiveVideoContext,
  type VideoContextResolution,
  type VideoDiscussionRecord,
} from "./videoDiscussion.cn";
import {
  DEFAULT_BOOKMARKS,
  findBookmark,
  parseBookmarksResponse,
  toggleBookmark,
  type BrowserBookmarksDocument,
} from "./browserBookmarks.cn";
import { shareRemoteFile } from "./browserDownload.cn";
import { hubJson, hubRequest, useBrowserHubEnvironment } from "./browserHub.cn";
import { parsePageQuote, type PageQuote } from "./browserQuote.cn";
import { readStoredJson, writeStoredJson } from "./browserStorage.cn";
import { createMediaCaptureGate, type MediaCaptureProps } from "./mediaCapture.cn";
import { BrowserTopBar, type BrowserMenuAction } from "./BrowserTopBar.cn";
import {
  INITIAL_BAR_SCROLL,
  nextBarScroll,
  pageOf,
  setXPanelNavigationHidden,
  settleBarScroll,
} from "./xPanelChrome.cn";
import {
  activeTab,
  closeTab,
  initialTabsState,
  openTab,
  parseTabsState,
  updateTab,
  type BrowserTabsState,
} from "./browserTabs.cn";
import {
  DESKTOP_VIEWPORT_SCRIPT,
  EXIT_FULLSCREEN_SCRIPT,
  PAGE_HELPER_SCRIPT,
  PAUSE_MEDIA_SCRIPT,
  SELECTION_WATCH_SCRIPT,
  parsePageMessage,
  quoteRequestScript,
} from "./pageScripts.cn";
import {
  VIDEO_RESUME_SCRIPT,
  VIDEO_RESUME_CAPTURE_SCRIPT,
  VIDEO_RESUME_WAKE_SCRIPT,
} from "./videoResume.cn";
import { sentenceAround } from "./studyLogic.cn";
import {
  injectableScripts,
  loadGmValues,
  loadLibrary,
  loadSources,
  saveGmValues,
  saveLibrary,
  syncLibrary,
  withGmValue,
  type UserscriptLibrary,
} from "./userscriptStore.cn";
import {
  gmDownloadReplyScript,
  gmMenuScript,
  gmNotifyScript,
  gmXhrReplyScript,
  runGmXhr,
  setDubScopeVisible,
  abortGmXhr,
  stopDubScope,
} from "./userscriptXhr.cn";
import {
  CLIPBOARD_GRANTS,
  DOWNLOAD_GRANTS,
  NOTIFICATION_GRANTS,
  OPEN_TAB_GRANTS,
  buildInjectionBundle,
  describeSync,
  gmAllowed,
} from "./userscripts.cn";
import {
  X_PANEL_HOME_URL,
  desktopUserAgent,
  externalLinkAction,
  isWebUrl,
  resolveBrowserAddress,
  xPanelAllowsLoad,
  revealsWebView,
  xPanelNewWindowAction,
} from "./xPanelLinks.cn";
import {
  clearXPanelReturnHandler,
  consumePendingXPanelUrl,
  hasXPanelReturnHandler,
  peekPendingXPanelUrl,
  returnFromXPanel,
  subscribeXPanelOpen,
  takePendingXPanelUrl,
  type PendingXPanelOpen,
} from "./xPanelOpenChannel.cn";

const TABS_FILE = "tabs.json";
const BOOKMARKS_FILE = "bookmarks.json";
const QUOTE_TIMEOUT_MS = 3000;
// 页面加载时连发同一个外部地址（自动拉起应用）只问一次。
const EXTERNAL_PROMPT_DEDUPE_MS = 3000;
const SCRIPT_NOTICE_MS = 5000;
const PULL_TO_REVEAL = 48;
// 一分钟内渲染进程第二次退出就不再自动重挂，免得页面反复崩溃时没完没了地重载。
const CRASH_RETRY_MS = 60_000;

/** 补丁版 react-native-webview 独有的属性，见 fork-notes/x-panel.md。 */
type BrowserWebViewProps = MediaCaptureProps & { readonly clipsInsetsToBounds: boolean };

type SheetName = "tabs" | "bookmarks" | "ai" | "study" | "scripts" | "context" | null;

function loadTabs(): BrowserTabsState {
  return parseTabsState(readStoredJson(TABS_FILE)) ?? initialTabsState(uuidv4());
}

function loadScripts() {
  const library = loadLibrary();
  return { library, sources: loadSources(library) };
}

function loadCachedBookmarks(): BrowserBookmarksDocument {
  return parseBookmarksResponse(readStoredJson(BOOKMARKS_FILE))?.doc ?? DEFAULT_BOOKMARKS;
}

/**
 * 安卓底部第二格的浏览器面板：地址栏、多标签、书签与 AI 引文，首开仍是 x.com。只挂一个 WebView，
 * 后台标签只记网址，切换时重新加载；登录态在系统 WebView 的 cookie 与本地存储里。
 */
export function XPanelScreen() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  // KeyboardProvider 让窗口不随键盘缩小，登录框要自己让出键盘高度。
  const keyboardHeight = useKeyboardState((keyboard) => keyboard.height);
  const webView = useRef<WebView<BrowserWebViewProps>>(null);
  const hubEnvironment = useBrowserHubEnvironment();
  const openThread = useOpenThread();
  const selectTab = useSelectWorkspaceTab();
  const threadsEnabled = useEnabledNavigationTabs().includes("threads");
  // 「新建会话」按钮会盖住网页；藏掉后底部只按安全区留白。
  useSuppressAndroidHomeFab(true);

  const [initial] = useState(() => {
    const loaded = loadTabs();
    const pending = peekPendingXPanelUrl();
    if (pending === null) return { tabs: loaded, consumed: null as PendingXPanelOpen | null };
    return { tabs: openTab(loaded, pending.url, uuidv4()), consumed: pending };
  });
  const [tabs, setTabsState] = useState(initial.tabs);
  const tabsRef = useRef(tabs);
  const current = activeTab(tabs);
  // WebView 的 source 只在换标签或地址栏跳转时变；页内导航只改标签记录，否则每次都会重载。
  const [source, setSource] = useState(() => ({ tabId: current.id, url: current.url }));
  const [nav, setNav] = useState({ canGoBack: false, canGoForward: false });
  const [address, setAddress] = useState<string | null>(null);
  const [sheet, setSheet] = useState<SheetName>(null);
  const [bookmarks, setBookmarks] = useState(loadCachedBookmarks);
  const [bookmarksNotice, setBookmarksNotice] = useState<string | null>(null);
  const [bookmarksReadOnly, setBookmarksReadOnly] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [selection, setSelection] = useState<{ text: string; block: string } | null>(null);
  const [studyRequest, setStudyRequest] = useState<StudyRequest | null>(null);
  const [videoContext, setVideoContext] = useState<VideoContextResolution | null>(null);
  const [videoLoading, setVideoLoading] = useState(false);
  const videoRequest = useRef<{
    id: string;
    finish: (candidates?: ReadonlyArray<unknown>) => void;
  } | null>(null);
  const quoteWaiters = useRef(new Map<string, (raw: unknown, sourceUrl?: string) => void>());
  const [scripts, setScripts] = useState(loadScripts);
  const [gmValues, setGmValues] = useState(loadGmValues);
  // 页面脚本的 GM 消息都要带回这个随机串；它只在注入包的闭包里，网页自己的代码拿不到。
  const [gmToken] = useState(uuidv4);
  // 换 WebView 的 key 会按最新注入包重新挂载；首次同步装上脚本时用它让当前页立刻生效。
  const [mountNonce, setMountNonce] = useState(0);
  const autoSynced = useRef(false);
  const [menuCommands, setMenuCommands] = useState<ReadonlyArray<PageMenuCommand>>([]);
  const [scriptsSyncing, setScriptsSyncing] = useState(false);
  const [scriptsNotice, setScriptsNotice] = useState<string | null>(null);
  const [scriptsDirty, setScriptsDirty] = useState(false);
  const [contextTarget, setContextTarget] = useState({ link: "", image: "", text: "" });
  const [scriptNotice, setScriptNotice] = useState<{
    id: string;
    title: string;
    text: string;
  } | null>(null);
  const scriptNoticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // 系统 WebView 的默认 UA，由页面上报；桌面版标签据此换算，拿到之前用固定值。
  const [mobileUserAgent, setMobileUserAgent] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  // 向下滚网页时收起顶栏与底部导航。
  const [scrolledDown, setScrolledDown] = useState(false);
  // 收起还是展开只由它决定，scrolledDown 是画到版面上的那一份，不反写回来。
  const barScroll = useRef(INITIAL_BAR_SCROLL);
  const touching = useRef(false);
  const touchStartY = useRef(0);
  // 手指最后碰的是顶栏（可能正开着菜单），再碰网页之前两栏不动。
  const barHeld = useRef(false);
  // 渲染进程退出且不再自动重挂时记下当时的 WebView key，等用户点刷新。
  const [goneKey, setGoneKey] = useState<string | null>(null);
  const lastCrash = useRef(Number.NEGATIVE_INFINITY);
  const sharedBar = useHasWorkspaceAppBar();
  // 同一次运行里用户允许过的站点不再问摄像头、麦克风。
  // 允许过的网站与设备记在闸门里，本次运行内有效。
  const [mediaGate] = useState(() =>
    createMediaCaptureGate(
      (site, answer) => {
        void getMessages().then((resolve) =>
          Dialog.confirm({
            title: resolve(
              msg`Allow ${{ host: site.host }} to use the ${{ devices: resolve(site.devices) }}?`,
            ),
            message: resolve(msg("This applies to this site until you close the app.")),
            confirmText: resolve(msg("Allow")),
            cancelText: resolve(msg("Deny")),
            onConfirm: () => answer(true),
            onCancel: () => answer(false),
          }),
        );
      },
      (lockIdentifier, allowed) =>
        RNCWebViewModule.shouldStartLoadWithLockIdentifier(allowed, lockIdentifier),
    ),
  );
  const desktop = current.desktop === true;
  // 切标签、新建标签、桌面版切换都会重挂 WebView，新 WebView 首帧前是系统白底，
  // 所以每次挂载先盖一层主题色，网页画出首帧或加载结束再揭开。
  const webViewKey = `${source.tabId}:${mountNonce}:${desktop ? "desktop" : "mobile"}`;
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const reveal = (url: string) => {
    if (revealsWebView(url)) setRevealedKey(webViewKey);
  };
  // 注入包在每次页面加载时读取；改开关或存值只影响下一次加载，当前页里脚本自己持有最新值。
  const injected = useMemo(
    () =>
      [
        PAGE_HELPER_SCRIPT,
        VIDEO_RESUME_SCRIPT,
        desktop ? DESKTOP_VIEWPORT_SCRIPT : "",
        SELECTION_WATCH_SCRIPT,
        buildInjectionBundle(
          injectableScripts(scripts.library, scripts.sources, gmValues),
          gmToken,
        ),
      ].join("\n"),
    [scripts, gmValues, gmToken, desktop],
  );

  // 面板切走、被会话页盖住或 App 进后台时网页还在跑，视频会继续出声。
  const tabSelected = useWorkspaceTabsSelector((state) => state.selectedTab === "x") !== false;
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const visible = tabSelected && focused && foreground;
  // 编辑地址、开着面板或离开这一页时顶栏和底部导航必须在。
  const barPinned = !visible || sheet !== null || address !== null;
  if (barPinned && scrolledDown) setScrolledDown(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 底部导航画在根屏上，经面板外的开关同步
  useLayoutEffect(() => {
    setXPanelNavigationHidden(scrolledDown);
    return () => setXPanelNavigationHidden(false);
  }, [scrolledDown]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 固定展开时丢掉还没画上去的收起决定
  useLayoutEffect(() => {
    if (barPinned) barScroll.current = { ...barScroll.current, collapsed: false, travel: 0 };
  }, [barPinned]);
  // 每个新挂的 WebView 从头算：旧页的滚动位置、触摸和锁定不能带过来。
  const attachWebView = useCallback((instance: WebView<BrowserWebViewProps> | null) => {
    webView.current = instance;
    if (instance === null) return;
    barScroll.current = INITIAL_BAR_SCROLL;
    touching.current = false;
    setScrolledDown(false);
  }, []);
  // 换页、换标签时回到展开状态。滚动位置接着记，否则下一次上报会被当成向下滚了很远，马上又收起。
  const resetBar = () => {
    barScroll.current = { ...INITIAL_BAR_SCROLL, y: barScroll.current.y };
    setScrolledDown(false);
  };
  // 键盘弹着时网页高度本来就在变；和全屏、固定展开一样，滚动和抬手都不改两栏。
  const barFrozen = () => barPinned || fullscreen || keyboardHeight > 0 || barHeld.current;
  const onScroll = ({ nativeEvent }: WebViewScrollEvent) => {
    const y = nativeEvent.contentOffset.y;
    if (barFrozen()) {
      barScroll.current = { ...barScroll.current, y, travel: 0 };
      return;
    }
    barScroll.current = nextBarScroll(
      barScroll.current,
      {
        y,
        contentHeight: nativeEvent.contentSize.height,
        viewportHeight: nativeEvent.layoutMeasurement.height,
        touching: touching.current,
      },
      Date.now(),
    );
    if (!touching.current) setScrolledDown(barScroll.current.collapsed);
  };
  // 手指按着时只记判定，抬手才动版面：网页在手指下换高度会被当成往回拖，顶栏跟着来回闪。
  const onTouchStart = ({ nativeEvent }: GestureResponderEvent) => {
    if (!touching.current) touchStartY.current = nativeEvent.pageY;
    touching.current = true;
    barHeld.current = false;
  };
  const onTouchEnd = ({ nativeEvent }: GestureResponderEvent) => {
    touching.current = nativeEvent.touches.length > 0;
    if (touching.current || barFrozen()) return;
    // 页面锁住滚动或短得滚不动时没有滚动上报，靠手指向下拖把顶栏叫回来。
    const pulled = nativeEvent.pageY - touchStartY.current > PULL_TO_REVEAL;
    if (pulled) barScroll.current = { ...barScroll.current, collapsed: false };
    const { collapsed } = barScroll.current;
    if (collapsed !== scrolledDown) {
      barScroll.current = settleBarScroll(barScroll.current, Date.now());
    }
    setScrolledDown(collapsed);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 面板不可见时暂停 WebView 媒体，切走 tab 时清空一次性返回原页面记录
  useEffect(() => {
    webView.current?.injectJavaScript(
      visible ? VIDEO_RESUME_WAKE_SCRIPT : VIDEO_RESUME_CAPTURE_SCRIPT + PAUSE_MEDIA_SCRIPT,
    );
    if (!tabSelected) clearXPanelReturnHandler();
  }, [visible, tabSelected]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 本机朗读是 WebView 之外的资源：切后台、换 WebView、销毁时只停这个 WebView 的配音朗读（换页在导航回调里停）
  useEffect(() => {
    setDubScopeVisible(webViewKey, visible);
    return () => setDubScopeVisible(webViewKey, false);
  }, [visible, webViewKey]);

  const commitTabs = (update: (prev: BrowserTabsState) => BrowserTabsState) => {
    const next = update(tabsRef.current);
    if (next === tabsRef.current) return;
    tabsRef.current = next;
    void writeStoredJson(TABS_FILE, next);
    setTabsState(next);
  };
  const setTabs = (next: BrowserTabsState) => commitTabs(() => next);
  const showTab = (next: BrowserTabsState) => {
    setTabs(next);
    const tab = activeTab(next);
    setSource((prev) =>
      prev.tabId === tab.id && prev.url === tab.url ? prev : { tabId: tab.id, url: tab.url },
    );
    setNav({ canGoBack: false, canGoForward: false });
    setSelection(null);
    resetBar();
  };
  const openExternalTab = useEffectEvent((url: string) => {
    showTab(openTab(tabsRef.current, url, uuidv4()));
    setAddress(null);
    setSheet(null);
    setFullscreen(false);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 消费冷启动待开链接并订阅外部打开通道（外部事件源）
  useEffect(() => {
    if (initial.consumed !== null) {
      consumePendingXPanelUrl(initial.consumed.id);
      void writeStoredJson(TABS_FILE, initial.tabs);
    }
    const extra = takePendingXPanelUrl();
    if (extra !== null) openExternalTab(extra);
    return subscribeXPanelOpen((url) => openExternalTab(url));
  }, [initial]);
  const gone = goneKey === webViewKey;
  const remount = () => setMountNonce((nonce) => nonce + 1);
  const navigate = (url: string) => {
    if (gone) remount();
    if (url === source.url && source.tabId === current.id) webView.current?.reload();
    else setSource({ tabId: current.id, url });
    commitTabs((prev) => updateTab(prev, current.id, { url }));
  };

  const lastExternalPrompt = useRef({ url: "", at: 0 });
  // 拦下的非网页地址：邮件、电话交给系统，intent 改开网页回退；都先问，iframe 自动跳的也不会直接顶掉当前页。
  const promptExternal = (url: string) => {
    const action = externalLinkAction(url);
    const now = Date.now();
    const last = lastExternalPrompt.current;
    if (action === null || (last.url === url && now - last.at < EXTERNAL_PROMPT_DEDUPE_MS)) return;
    lastExternalPrompt.current = { url, at: now };
    if (action.kind === "system") {
      Dialog.confirm({
        title: gt`Open with the system ${{ app: m(action.label) }} app?`,
        message: action.url,
        confirmText: gt({ context: "verb, opens a destination" })`Open`,
        onConfirm: () => void tryOpenExternalUrl(action.url),
      });
    } else {
      Dialog.confirm({
        title: gt`This link wants to open another app`,
        message: gt`Open the web version in the browser?\n${{ url: action.url }}`,
        confirmText: gt`Open web version`,
        onConfirm: () => navigate(action.url),
      });
    }
  };

  // 根屏对浏览器让出返回键：先退出全屏或网页后退，退到头优先回到跳来前的会话页，否则回聊天。
  useHardwareBack(fullscreen || nav.canGoBack || hasXPanelReturnHandler() || threadsEnabled, () => {
    if (fullscreen) {
      // 标记先清掉：网页假报全屏时下一次返回照常。
      setFullscreen(false);
      webView.current?.injectJavaScript(EXIT_FULLSCREEN_SCRIPT);
    } else if (nav.canGoBack) webView.current?.goBack();
    else if (!returnFromXPanel() && threadsEnabled) selectTab("threads");
    return true;
  });

  const refreshBookmarks = async () => {
    const parsed = parseBookmarksResponse(await hubJson(hubEnvironment, "/browser/bookmarks"));
    if (parsed === null) {
      setBookmarksNotice(gt`Can’t reach the computer. Showing last synced bookmarks.`);
      setBookmarksReadOnly(true);
      return null;
    }
    setBookmarks(parsed.doc);
    setBookmarksReadOnly(parsed.degraded);
    setBookmarksNotice(
      parsed.degraded
        ? gt`The bookmark file is damaged. Bookmarks are read-only until the file is fixed on the computer.`
        : null,
    );
    void writeStoredJson(BOOKMARKS_FILE, parsed.doc);
    return parsed;
  };

  // PUT 是整份替换，所以先取电脑上的最新一份再改，别覆盖桌面端刚加的书签。
  const changeBookmarks = async (
    change: (doc: BrowserBookmarksDocument) => BrowserBookmarksDocument | null,
  ) => {
    const latest = await refreshBookmarks();
    if (latest === null) {
      Dialog.alert(gt`Can’t reach the computer`, gt`Connect to the computer to save bookmarks.`);
      return;
    }
    if (latest.degraded) {
      Dialog.alert(
        gt`Bookmarks are read-only`,
        gt`The bookmark file is damaged. Fix it on the computer before making changes.`,
      );
      return;
    }
    const next = change(latest.doc);
    if (next === null) {
      Dialog.alert(gt`Couldn’t bookmark page`, gt`You can bookmark up to 100 web pages.`);
      return;
    }
    const response = await hubRequest(hubEnvironment, "/browser/bookmarks", {
      method: "PUT",
      body: next,
    });
    const saved =
      response?.status === 200 ? parseBookmarksResponse(JSON.parse(response.text)) : null;
    if (saved === null) {
      Dialog.alert(
        gt`Couldn’t save bookmark`,
        gt`The computer rejected the change. Try again later.`,
      );
      return;
    }
    setBookmarks(saved.doc);
    void writeStoredJson(BOOKMARKS_FILE, saved.doc);
  };

  const requestQuote = () =>
    new Promise<PageQuote>((resolve) => {
      const fallback = { url: current.url, title: current.title };
      const requestId = uuidv4();
      const timer = setTimeout(() => finish(null), QUOTE_TIMEOUT_MS);
      const finish = (raw: unknown, sourceUrl?: string) => {
        clearTimeout(timer);
        quoteWaiters.current.delete(requestId);
        resolve(parsePageQuote(raw, fallback, sourceUrl));
      };
      quoteWaiters.current.set(requestId, finish);
      webView.current?.injectJavaScript(quoteRequestScript(requestId));
    });

  // 只在打开面板时取一次快照。网页只能回传候选，所属标签和地址由浏览器决定。
  const openAiSheet = () => {
    videoRequest.current?.finish();
    setVideoContext(null);
    setSheet("ai");
    if (!isAllowedVideoPageUrl(current.url)) return;
    const id = uuidv4();
    setVideoLoading(true);
    const timer = setTimeout(() => finish(), QUOTE_TIMEOUT_MS);
    const finish = (candidates?: ReadonlyArray<unknown>) => {
      clearTimeout(timer);
      if (videoRequest.current?.id !== id) return;
      videoRequest.current = null;
      setVideoLoading(false);
      const tab = activeTab(tabsRef.current);
      if (candidates?.length && tab.id === current.id && tab.url === current.url) {
        setVideoContext(selectActiveVideoContext(tab.url, tab.title, candidates));
      }
    };
    videoRequest.current = { id, finish };
    webView.current?.injectJavaScript(videoContextRequestScript(id));
  };

  const clearVideoContext = () => {
    videoRequest.current?.finish();
    setVideoContext(null);
  };

  // 退出过的 WebView 实例不能再用，只能换一个；先把两栏叫回来，失效页面的入口一起收掉。
  const onRenderProcessGone = () => {
    resetBar();
    setFullscreen(false);
    setSelection(null);
    setMenuCommands([]);
    clearVideoContext();
    setNav({ canGoBack: false, canGoForward: false });
    stopDubScope(webViewKey);
    // 退出事件可能和新开标签、换网址同批到达，渲染闭包里的标签是旧的。
    const tab = activeTab(tabsRef.current);
    // 已经切到别的标签：不覆盖它排队中的网址，也不算它的自动重试。
    if (tab.id !== source.tabId) return;
    setSource({ tabId: tab.id, url: tab.url });
    const now = Date.now();
    if (now - lastCrash.current > CRASH_RETRY_MS) remount();
    else setGoneKey(webViewKey);
    lastCrash.current = now;
  };

  const startVideoDiscussion = async (input: Parameters<typeof createVideoDiscussionDraft>[0]) => {
    setAiBusy(true);
    const record = await createVideoDiscussionDraft(input).catch((cause: unknown) => {
      Dialog.alert(
        gt`Couldn’t create video discussion draft`,
        thrownErrorMessage(cause, m) ?? gt`Try again later.`,
      );
      return null;
    });
    setAiBusy(false);
    if (record) openVideoDiscussion(record);
  };

  const openVideoDiscussion = (discussion: VideoDiscussionRecord) => {
    setSheet(null);
    if (discussion.environmentId !== undefined && discussion.threadId !== undefined) {
      openThread({ environmentId: discussion.environmentId, threadId: discussion.threadId });
    } else if (discussion.draftKey) {
      navigation.dispatch(
        StackActions.push("Thread", {
          draft: {
            draftId: discussion.draftKey,
            title: videoDiscussionDirectionLabel(discussion, m),
          },
        }),
      );
    }
  };

  const appendVideoQuote = async (discussion: VideoDiscussionRecord, video: ActiveVideoContext) => {
    setAiBusy(true);
    const ok = await appendVideoQuoteToDiscussion(discussion, video)
      .then(() => true)
      .catch((cause: unknown) => {
        Dialog.alert(
          gt`Couldn’t attach video quote`,
          thrownErrorMessage(cause, m) ?? gt`Try again later.`,
        );
        return false;
      });
    setAiBusy(false);
    if (!ok) return;
    openVideoDiscussion(discussion);
  };

  const runAi = async (
    preset: Parameters<typeof deliverQuoteToDraft>[1],
    target: Parameters<typeof deliverQuoteToDraft>[2] | ChildQuoteTarget,
    title: string,
  ) => {
    const takeQuote = async () => {
      const quote: PageQuote = selection
        ? { kind: "selection", title: current.title, url: current.url, text: selection.text }
        : await requestQuote();
      if (!preset?.needsSelection || quote.kind === "selection") return quote;
      Dialog.alert(
        gt`Select text first`,
        gt`To explain selected text, press and hold on the page and select some text.`,
      );
      return null;
    };
    const failed = (cause: unknown) => {
      Dialog.alert(
        gt`Couldn’t write to thread`,
        thrownErrorMessage(cause, m) ?? gt`Try again later.`,
      );
      return null;
    };
    if (target.kind === "child") {
      await deliverQuoteToChildThread(
        preset,
        target.main,
        { closePanel: () => setSheet(null), takeQuote },
        m,
      ).catch(failed);
      return;
    }
    setAiBusy(true);
    const quote = await takeQuote();
    if (quote === null) return setAiBusy(false);
    const draftKey = await deliverQuoteToDraft(quote, preset, target).catch(failed);
    setAiBusy(false);
    if (draftKey === null) return;
    setSheet(null);
    if (target.kind === "thread") {
      openThread({ environmentId: target.environmentId, threadId: target.threadId });
    } else {
      navigation.dispatch(StackActions.push("Thread", { draft: { draftId: draftKey, title } }));
    }
  };

  const commitLibrary = (library: UserscriptLibrary) => {
    saveLibrary(library);
    setScripts({ library, sources: loadSources(library) });
  };

  const syncScripts = async (remountIfFirst: boolean) => {
    setScriptsSyncing(true);
    const firstInstall = scripts.library.scripts.length === 0;
    const result = await syncLibrary(hubEnvironment, scripts.library);
    setScriptsSyncing(false);
    if (!result.ok) {
      setScriptsNotice(m(result.message));
      return;
    }
    commitLibrary(result.library);
    if (remountIfFirst && firstInstall && result.library.scripts.length > 0) {
      setSource({ tabId: current.id, url: current.url });
      setMountNonce((nonce) => nonce + 1);
    } else if (result.changes.length > 0) {
      setScriptsDirty(true);
    }
    setScriptsNotice(describeSync(result.changes, result.library.scripts.length, result.failed, m));
  };

  const autoSync = useEffectEvent((environmentId: typeof hubEnvironment) => {
    if (environmentId === null || autoSynced.current) return;
    autoSynced.current = true;
    void syncScripts(true);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 连上电脑后自动拉一次脚本库（外部 HTTP），之后靠手动同步
  useEffect(() => autoSync(hubEnvironment), [hubEnvironment]);

  const trustedScript = (scriptId: string, token: string) =>
    token === gmToken && scripts.sources[scriptId] !== undefined;
  const scriptMeta = (scriptId: string) =>
    scripts.library.scripts.find(
      (item) => item.id === scriptId && scripts.sources[item.id] !== undefined,
    );
  const scriptMay = (
    message: { readonly scriptId: string; readonly token: string },
    grants: ReadonlyArray<string>,
  ) =>
    gmAllowed(
      {
        meta: scriptMeta(message.scriptId),
        pageUrl: current.url,
        token: message.token,
        expectedToken: gmToken,
      },
      grants,
    );

  const hideScriptNotice = (id: string) => {
    clearTimeout(scriptNoticeTimer.current);
    setScriptNotice((notice) => (notice?.id === id ? null : notice));
    webView.current?.injectJavaScript(gmNotifyScript(id, "done"));
  };

  const openInNewTab = (url: string, background = false) => {
    const next = openTab(tabsRef.current, url, uuidv4(), background);
    if (background) setTabs(next);
    else showTab(next);
  };

  const onContextAction = (action: ContextAction) => {
    const { link, image } = contextTarget;
    setSheet(null);
    switch (action) {
      case "open-link":
        return openInNewTab(link);
      case "background-link":
        return openInNewTab(link, true);
      case "copy-link":
        return void Clipboard.setStringAsync(link);
      case "share-link":
        return void Share.share({ message: link });
      case "external-link":
        return void tryOpenExternalUrl(link);
      case "open-image":
        return openInNewTab(image);
      case "copy-image":
        return void Clipboard.setStringAsync(image);
      case "share-image":
        return void shareRemoteFile(image, "").then((ok) => {
          if (!ok)
            Dialog.alert(
              gt`Couldn’t download image`,
              gt`The image may require a login, or this phone may not support file sharing.`,
            );
        });
    }
  };

  const onMessage = (event: WebViewMessageEvent) => {
    const message = parsePageMessage(event.nativeEvent.data);
    if (message === null) return;
    switch (message.type) {
      case "video-context":
        if (videoRequest.current?.id === message.requestId)
          videoRequest.current.finish(message.candidates);
        return;
      case "quote":
        quoteWaiters.current.get(message.requestId)?.(message, event.nativeEvent.url);
        return;
      case "selection":
        setSelection(message.text ? { text: message.text, block: message.block } : null);
        return;
      case "context":
        setContextTarget({ link: message.link, image: message.image, text: message.text });
        setSheet("context");
        return;
      case "ua":
        if (/Android/.test(message.ua)) setMobileUserAgent((prev) => prev ?? message.ua);
        return;
      case "fullscreen":
        setFullscreen(message.on);
        return;
      case "painted":
        reveal(message.url);
        return;
      case "gm-open":
        if (scriptMay(message, OPEN_TAB_GRANTS) && isWebUrl(message.url)) {
          openInNewTab(message.url, message.background);
        }
        return;
      case "gm-clipboard":
        if (scriptMay(message, CLIPBOARD_GRANTS)) void Clipboard.setStringAsync(message.text);
        return;
      case "gm-notify":
        if (!scriptMay(message, NOTIFICATION_GRANTS)) return;
        clearTimeout(scriptNoticeTimer.current);
        setScriptNotice({ id: message.notifyId, title: message.title, text: message.text });
        scriptNoticeTimer.current = setTimeout(
          () => hideScriptNotice(message.notifyId),
          SCRIPT_NOTICE_MS,
        );
        return;
      case "gm-download": {
        const reply = (error?: string) =>
          webView.current?.injectJavaScript(gmDownloadReplyScript(message.requestId, error));
        if (!scriptMay(message, DOWNLOAD_GRANTS) || !isWebUrl(message.url)) {
          reply("not_permitted");
          return;
        }
        void shareRemoteFile(message.url, message.name).then((ok) =>
          reply(ok ? undefined : "download_failed"),
        );
        return;
      }
      case "gm-set": {
        if (!trustedScript(message.scriptId, message.token)) return;
        setGmValues((prev) => {
          const next = withGmValue(prev, message);
          saveGmValues(next);
          return next;
        });
        return;
      }
      case "gm-menu":
        if (!trustedScript(message.scriptId, message.token)) return;
        setMenuCommands((prev) => [
          ...prev.filter((command) => command.scriptId !== message.scriptId),
          ...message.commands.map((command) => ({ ...command, scriptId: message.scriptId })),
        ]);
        return;
      case "gm-xhr-abort":
        if (trustedScript(message.scriptId, message.token) && isDubScript(message.scriptId)) {
          abortGmXhr(webViewKey, message.requestId);
        }
        return;
      case "gm-xhr": {
        void runGmXhr({
          message,
          meta: scriptMeta(message.scriptId),
          pageUrl: current.url,
          expectedToken: gmToken,
          environmentId: hubEnvironment,
          scope: webViewKey,
        }).then((reply) =>
          webView.current?.injectJavaScript(gmXhrReplyScript(message.requestId, reply)),
        );
        return;
      }
    }
  };

  const bookmarked = findBookmark(bookmarks, current.url) !== undefined;
  const submitAddress = () => {
    const url = address === null ? null : resolveBrowserAddress(address);
    setAddress(null);
    if (url !== null) navigate(url);
  };
  const onMenuAction = (action: BrowserMenuAction) => {
    switch (action) {
      case "back":
        return webView.current?.goBack();
      case "forward":
        return webView.current?.goForward();
      case "reload":
        return gone ? remount() : webView.current?.reload();
      case "bookmark":
        return void changeBookmarks((doc) =>
          toggleBookmark(doc, { url: current.url, title: current.title }, uuidv4()),
        );
      case "bookmarks":
        setSheet("bookmarks");
        return void refreshBookmarks();
      case "scripts":
        return setSheet("scripts");
      case "desktop":
        commitTabs((prev) => updateTab(prev, current.id, { desktop: !desktop }));
        return setSource({ tabId: current.id, url: current.url });
      case "external":
        return void tryOpenExternalUrl(current.url);
    }
  };
  const openStudy = (mode: StudyRequest["mode"]) => {
    if (selection === null) return;
    setStudyRequest({
      mode,
      text: selection.text,
      context: sentenceAround(selection.block, selection.text),
      pageUrl: current.url,
      pageTitle: current.title,
    });
    setSheet("study");
  };

  return (
    <View
      className="flex-1 bg-screen"
      style={{ paddingBottom: Math.max(insets.bottom, keyboardHeight) }}
    >
      {sharedBar ? null : (
        <NativeStackScreenOptions
          options={{ headerShown: false, title: m(X_PANEL_TAB_LABELS.x) }}
        />
      )}
      {/* 面板画自己的单行顶栏，让共享顶栏让位。 */}
      <WorkspaceAppBar title={m(X_PANEL_TAB_LABELS.x)} hidden />
      <BrowserTopBar
        collapsed={scrolledDown}
        url={current.url}
        address={address}
        canGoBack={nav.canGoBack}
        canGoForward={nav.canGoForward}
        bookmarked={bookmarked}
        desktop={desktop}
        tabCount={tabs.tabs.length}
        onChangeAddress={setAddress}
        onSubmitAddress={submitAddress}
        onShowTabs={() => setSheet("tabs")}
        onShowAi={openAiSheet}
        onMenuAction={onMenuAction}
        onHold={() => {
          barHeld.current = true;
        }}
        onOpenEnvironments={() => openSettings(navigation, "SettingsEnvironments")}
      />
      <View
        style={{ flex: 1 }}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
      >
        {gone ? (
          <Pressable
            accessibilityRole="button"
            onPress={remount}
            className="flex-1 items-center justify-center active:opacity-75"
          >
            <Text className="text-sm text-foreground">{gt`Reload`}</Text>
          </Pressable>
        ) : (
          <WebView<BrowserWebViewProps>
            // 桌面版切换要换 UA，重挂 WebView 重新加载。
            key={webViewKey}
            ref={attachWebView}
            style={{ flex: 1 }}
            // 网页的安全区只算实际压住 WebView 的系统栏；不开时 V2EX 这类页头会空一截、叠字。
            clipsInsetsToBounds
            source={{ uri: source.url }}
            // 只有用户在这个标签点了「桌面版网站」才换 UA，默认 UA 不动。
            {...(desktop ? { userAgent: desktopUserAgent(mobileUserAgent) } : {})}
            // 不在白名单的地址库会直接交给系统打开（会拉起 X 客户端），所以放开后自己判断。
            originWhitelist={["*"]}
            onShouldStartLoadWithRequest={(request) => {
              if (xPanelAllowsLoad(request.url)) return true;
              promptExternal(request.url);
              return false;
            }}
            onOpenWindow={({ nativeEvent }) => {
              if (xPanelNewWindowAction(nativeEvent.targetUrl) === "tab") {
                openInNewTab(nativeEvent.targetUrl);
              }
            }}
            onNavigationStateChange={(state) => {
              setNav({ canGoBack: state.canGoBack, canGoForward: state.canGoForward });
              if (state.url !== current.url) {
                clearVideoContext();
                stopDubScope(webViewKey);
              }
              // 有些网页边滚边改网址里的参数和锚点，那不算换页。
              if (state.loading || pageOf(state.url) !== pageOf(current.url)) resetBar();
              commitTabs((prev) =>
                updateTab(prev, source.tabId, {
                  url: state.url,
                  ...(state.title && !state.loading ? { title: state.title } : {}),
                }),
              );
            }}
            onMessage={onMessage}
            onScroll={onScroll}
            onRenderProcessGone={onRenderProcessGone}
            hasOnMediaCaptureRequest
            onMediaCaptureRequest={({ nativeEvent }) => mediaGate(nativeEvent)}
            onLoadEnd={({ nativeEvent }) => reveal(nativeEvent.url)}
            onLoadStart={() => {
              clearVideoContext();
              stopDubScope(webViewKey);
              setSelection(null);
              setFullscreen(false);
              setMenuCommands([]);
            }}
            injectedJavaScriptBeforeContentLoaded={injected}
            // 安卓的文档开始注入在 onPageStarted 里补跑，偶尔赶不上；加载完再注入一次，脚本自己去重。
            injectedJavaScript={injected}
            thirdPartyCookiesEnabled
            sharedCookiesEnabled
            domStorageEnabled
            // 不传时系统 WebView 按系统字号放大网页文字，定高布局（如 V2EX 顶栏）会叠字；同 Fulguris 默认 100，靠双指缩放。
            textZoom={100}
            allowsFullscreenVideo
            // 与 Chrome、Fulguris 一致：https 页里的 http 图片、媒体可加载或自动升级，脚本仍拦。
            mixedContentMode="compatibility"
            downloadingMessage={gt`Download started. Check notifications for progress.`}
            lackPermissionToDownloadMessage={gt`Storage permission is required to download.`}
            decelerationRate={webViewDecelerationRate}
          />
        )}
        {gone || revealedKey === webViewKey ? null : (
          // WebView 自身底色就是网页的基底色，设成深色会让没写背景的网页变成深底黑字，所以只盖不改。
          <Animated.View
            exiting={FadeOut.duration(150)}
            pointerEvents="none"
            className="absolute inset-0 bg-screen"
          />
        )}
      </View>
      {scriptNotice !== null ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            webView.current?.injectJavaScript(gmNotifyScript(scriptNotice.id, "click"));
            hideScriptNotice(scriptNotice.id);
          }}
          className="border-t border-border bg-card px-3 py-2 active:opacity-75"
        >
          <Text numberOfLines={1} className="text-sm font-medium text-foreground">
            {scriptNotice.title}
          </Text>
          {scriptNotice.text ? (
            <Text numberOfLines={2} className="text-xs text-foreground-muted">
              {scriptNotice.text}
            </Text>
          ) : null}
        </Pressable>
      ) : null}
      {selection !== null && sheet === null ? (
        <View className="flex-row items-center gap-2 border-t border-border bg-card px-3 py-2">
          {(["lookup", "compose", "ask"] as const).map((mode) => (
            <Pressable
              key={mode}
              accessibilityRole="button"
              onPress={() => {
                if (mode === "ask") openAiSheet();
                else openStudy(mode);
              }}
              className="h-9 items-center justify-center rounded-full bg-secondary px-3 active:opacity-75"
            >
              <Text className="text-sm text-foreground">
                {mode === "ask" ? gt`Ask AI` : m(STUDY_MODE_LABELS[mode])}
              </Text>
            </Pressable>
          ))}
          <View className="flex-1" />
          <IconButton
            accessibilityLabel={gt`Close`}
            icon="xmark"
            onPress={() => setSelection(null)}
          />
        </View>
      ) : null}
      {sheet === "context" ? (
        <BrowserContextSheet
          {...contextTarget}
          onAction={onContextAction}
          onDismiss={() => setSheet(null)}
        />
      ) : null}
      {sheet === "study" && studyRequest !== null ? (
        <StudySheet
          request={studyRequest}
          environmentId={hubEnvironment}
          onDismiss={() => setSheet(null)}
        />
      ) : null}
      {sheet === "tabs" ? (
        <BrowserTabsSheet
          state={tabs}
          onSelect={(id) => {
            setSheet(null);
            if (id !== tabsRef.current.activeId) {
              clearXPanelReturnHandler();
              showTab({ ...tabsRef.current, activeId: id });
            }
          }}
          onCloseTab={(id) => {
            const prev = tabsRef.current;
            const next = closeTab(prev, id, uuidv4());
            if (next.activeId === prev.activeId) setTabs(next);
            else showTab(next);
          }}
          onNewTab={() => {
            setSheet(null);
            clearXPanelReturnHandler();
            showTab(openTab(tabsRef.current, X_PANEL_HOME_URL, uuidv4()));
          }}
          onDismiss={() => setSheet(null)}
        />
      ) : null}
      {sheet === "bookmarks" ? (
        <BrowserBookmarksSheet
          doc={bookmarks}
          notice={bookmarksNotice}
          readOnly={bookmarksReadOnly}
          onOpen={(url) => {
            setSheet(null);
            navigate(url);
          }}
          onRemove={(url) =>
            void changeBookmarks((doc) => {
              const item = findBookmark(doc, url);
              return item
                ? { version: 1, items: doc.items.filter((entry) => entry !== item) }
                : doc;
            })
          }
          onDismiss={() => setSheet(null)}
        />
      ) : null}
      {sheet === "scripts" ? (
        <ScriptsSheet
          library={scripts.library}
          pageUrl={current.url}
          commands={menuCommands}
          syncing={scriptsSyncing}
          notice={scriptsNotice}
          dirty={scriptsDirty}
          onSync={() => void syncScripts(false)}
          onToggle={(id, enabled) => {
            commitLibrary({
              ...scripts.library,
              overrides: { ...scripts.library.overrides, [id]: enabled },
            });
            setScriptsDirty(true);
          }}
          onCommand={(command) => {
            setSheet(null);
            webView.current?.injectJavaScript(gmMenuScript(command.scriptId, command.id));
          }}
          onReload={() => {
            setScriptsDirty(false);
            setSheet(null);
            webView.current?.reload();
          }}
          onDismiss={() => setSheet(null)}
        />
      ) : null}
      {sheet === "ai" ? (
        <BrowserAiSheet
          busy={aiBusy}
          video={videoContext}
          videoLoading={videoLoading}
          onStartVideoDiscussion={(input) => void startVideoDiscussion(input)}
          onOpenVideoDiscussion={openVideoDiscussion}
          onAppendVideoQuote={(discussion, video) => void appendVideoQuote(discussion, video)}
          onRun={(preset, target, title) => void runAi(preset, target, title)}
          onDismiss={() => {
            clearVideoContext();
            setSheet(null);
          }}
        />
      ) : null}
    </View>
  );
}
