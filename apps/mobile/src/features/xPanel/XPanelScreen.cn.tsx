/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { StackActions, useIsFocused, useNavigation } from "@react-navigation/native";
import * as Clipboard from "expo-clipboard";
import {
  use,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Platform, Pressable, Share, TextInput, View } from "react-native";
import Animated, { FadeOut } from "react-native-reanimated";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import RNCWebViewModule from "react-native-webview/lib/NativeRNCWebViewModule";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { IconButton } from "../../components/ui/IconButton";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { useAppForeground } from "../../lib/appState";
import { useHardwareBack } from "../../lib/backHandler";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { uuidv4 } from "../../lib/uuid";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useSuppressAndroidHomeFab } from "../home/FabScrollContext";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import { useEnabledNavigationTabs } from "../layout/workspace/navigation-tabs";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import {
  BrowserAiSheet,
  BrowserBookmarksSheet,
  BrowserContextSheet,
  BrowserTabsSheet,
  type ContextAction,
} from "./BrowserSheets.cn";
import { ScriptsSheet, type PageMenuCommand } from "./ScriptsSheet.cn";
import { StudySheet, type StudyRequest } from "./StudySheet.cn";
import {
  appendVideoQuoteToDiscussion,
  createVideoDiscussionDraft,
  deliverQuoteToDraft,
} from "./browserAi.cn";
import {
  isAllowedVideoPageUrl,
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
  subscribeXPanelReturn,
  takePendingXPanelUrl,
  type PendingXPanelOpen,
} from "./xPanelOpenChannel.cn";
import { XPanelHeader } from "./XPanelHeader.cn";
import { LoadStallNotice } from "./LoadStallNotice.cn";
import {
  crashLooping,
  newLoadTrace,
  recordTermination,
  redactedAddress,
  stallAfterReveal,
  startNavigation,
  type LoadTrace,
  type Stall,
} from "./loadWatch.cn";
import type { XPanelMenuAction } from "./xPanelHeader.cn.types";
import {
  DEVICE_NOUN,
  LOAD_STALL_MS,
  PLATFORM_PAGE_SCRIPT,
  TOOLBAR_BACK_RETURNS,
  xPanelWebViewProps,
} from "./xPanelPlatform.cn";

const TABS_FILE = "tabs.json";
const BOOKMARKS_FILE = "bookmarks.json";
const QUOTE_TIMEOUT_MS = 3000;
// 页面加载时连发同一个外部地址（自动拉起应用）只问一次。
const EXTERNAL_PROMPT_DEDUPE_MS = 3000;
const SCRIPT_NOTICE_MS = 5000;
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
 * 底部第二格的浏览器面板：地址栏、多标签、书签与 AI 引文，首开仍是 x.com。只挂一个 WebView，
 * 后台标签只记网址，切换时重新加载；登录态在系统 WebView 的 cookie 与本地存储里。
 */
/** 分屏里的浏览器窗格：自带动作行，底部让位由分屏容器决定。 */
export interface XPanelSplitPane {
  readonly bottomInset: number;
  readonly onFullBrowser: () => void;
}

export function XPanelScreen(props: {
  readonly split?: XPanelSplitPane | undefined;
  readonly onSplit?: (() => void) | undefined;
}) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  // iOS 的导航栏盖在内容上，底部还浮着工作区标签栏；安卓两者都占自己的位置。
  const barOverlap = useBarOverlap();
  const dockClearance = useWorkspaceTabControls()?.bottomClearance ?? 0;
  // KeyboardProvider 让窗口不随键盘缩小，登录框要自己让出键盘高度。
  const keyboardHeight = useKeyboardState((keyboard) => keyboard.height);
  const webView = useRef<WebView<MediaCaptureProps>>(null);
  const hubEnvironment = useBrowserHubEnvironment();
  const openThread = useOpenThread();
  const selectTab = useSelectWorkspaceTab();
  const threadsEnabled = useEnabledNavigationTabs().includes("threads");
  const hasReturn = useSyncExternalStore(subscribeXPanelReturn, hasXPanelReturnHandler);
  const toolbarReturns = TOOLBAR_BACK_RETURNS && hasReturn;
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
  // 同一次运行里用户允许过的站点不再问摄像头、麦克风。
  // 允许过的网站与设备记在闸门里，本次运行内有效。
  const [mediaGate] = useState(() =>
    createMediaCaptureGate(
      (site, answer) =>
        Dialog.confirm({
          title: `允许 ${site.host} 使用${site.devices}？`,
          message: "这次打开 App 期间对该网站有效。",
          confirmText: "允许",
          cancelText: "拒绝",
          onConfirm: () => answer(true),
          onCancel: () => answer(false),
        }),
      (lockIdentifier, allowed) =>
        RNCWebViewModule.shouldStartLoadWithLockIdentifier(allowed, lockIdentifier),
    ),
  );
  const desktop = current.desktop === true;
  // 切标签、新建标签、桌面版切换都会重挂 WebView，新 WebView 首帧前是系统白底，
  // 所以每次挂载先盖一层主题色，网页画出首帧或加载结束再揭开。两个都等不到时超时揭开，不能一直盖着。
  const webViewKey = `${source.tabId}:${mountNonce}:${desktop ? "desktop" : "mobile"}`;
  // 换一个 WebView 实例，遮罩和超时提示从头算；来回切标签时 key 会重复，所以不能只按 key 比对。
  const [cover, setCover] = useState({
    key: webViewKey,
    revealed: false,
    stall: null as Stall,
  });
  if (cover.key !== webViewKey) setCover({ key: webViewKey, revealed: false, stall: null });
  // about: 空白页本来就不揭开，不算超时。
  const stall = cover.stall === "slow" && !revealsWebView(source.url) ? null : cover.stall;
  const loadTrace = useRef(newLoadTrace(0));
  const noteLoad = (patch: Partial<LoadTrace>) => {
    loadTrace.current = { ...loadTrace.current, ...patch };
  };
  const reveal = (url: string, event: "painted" | "loadEnd") => {
    const shown = revealsWebView(url);
    noteLoad({ lastEvent: shown ? event : `${event} about:` });
    if (shown) {
      noteLoad({ shown });
      const painted = event === "painted" ? url : null;
      const { opening } = loadTrace.current;
      setCover((previous) => ({
        ...previous,
        revealed: true,
        stall: stallAfterReveal(previous.stall, painted, opening),
      }));
    }
  };
  // 失败后连遮罩一起揭开：之后再开始加载只收起提示，定时器已经走过，不能把遮罩盖回去。
  const failLoad = () => {
    if (LOAD_STALL_MS !== null) {
      setCover((previous) => ({ ...previous, revealed: true, stall: "failed" }));
    }
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 超时定时器和原生事件记录跟着 WebView 实例建立与销毁
  useEffect(() => {
    loadTrace.current = newLoadTrace(Date.now());
    if (LOAD_STALL_MS === null) return;
    const timer = setTimeout(
      () =>
        setCover((previous) =>
          previous.key === webViewKey && !previous.revealed && previous.stall === null
            ? { ...previous, stall: "slow" }
            : previous,
        ),
      LOAD_STALL_MS,
    );
    return () => clearTimeout(timer);
  }, [webViewKey]);
  const remount = () => {
    setSource({ tabId: current.id, url: current.url });
    setMountNonce((nonce) => nonce + 1);
  };
  // 注入包在每次页面加载时读取；改开关或存值只影响下一次加载，当前页里脚本自己持有最新值。
  const injected = useMemo(
    () =>
      [
        PAGE_HELPER_SCRIPT,
        PLATFORM_PAGE_SCRIPT,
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
  // iOS 每个槽位把 selectedTab 固定成自己的页，切走要看槽位的 active。
  const slotActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const selected = useWorkspaceTabsSelector((state) => state.selectedTab === "x") !== false;
  const tabSelected = slotActive && selected;
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const visible = tabSelected && focused && foreground;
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
  const navigate = (url: string) => {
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
        title: `用系统${action.label}打开？`,
        message: action.url,
        confirmText: "打开",
        onConfirm: () => void tryOpenExternalUrl(action.url),
      });
    } else {
      Dialog.confirm({
        title: "这个链接想打开其他应用",
        message: `改在浏览器里打开网页版？\n${action.url}`,
        confirmText: "打开网页版",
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
      setBookmarksNotice("连不上电脑，显示的是上次同步的书签。");
      setBookmarksReadOnly(true);
      return null;
    }
    setBookmarks(parsed.doc);
    setBookmarksReadOnly(parsed.degraded);
    setBookmarksNotice(
      parsed.degraded ? "电脑上的书签文件损坏，暂时只读；在电脑上修好后再改。" : null,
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
      Dialog.alert("连不上电脑", "书签存在电脑上，连上后再收藏。");
      return;
    }
    if (latest.degraded) {
      Dialog.alert("书签暂时只读", "电脑上的书签文件损坏，在电脑上修好后再改。");
      return;
    }
    const next = change(latest.doc);
    if (next === null) {
      Dialog.alert("没能收藏", "只有网页能收藏，书签最多 100 个。");
      return;
    }
    const response = await hubRequest(hubEnvironment, "/browser/bookmarks", {
      method: "PUT",
      body: next,
    });
    const saved =
      response?.status === 200 ? parseBookmarksResponse(JSON.parse(response.text)) : null;
    if (saved === null) {
      Dialog.alert("没能保存书签", "电脑拒绝了这次修改，稍后再试。");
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

  const startVideoDiscussion = async (input: Parameters<typeof createVideoDiscussionDraft>[0]) => {
    setAiBusy(true);
    const record = await createVideoDiscussionDraft(input).catch((cause: unknown) => {
      Dialog.alert("没能新建陪读草稿", cause instanceof Error ? cause.message : "稍后再试。");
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
          draft: { draftId: discussion.draftKey, title: discussion.directionLabel },
        }),
      );
    }
  };

  const appendVideoQuote = async (discussion: VideoDiscussionRecord, video: ActiveVideoContext) => {
    setAiBusy(true);
    const ok = await appendVideoQuoteToDiscussion(discussion, video)
      .then(() => true)
      .catch((cause: unknown) => {
        Dialog.alert("没能附加视频引用", cause instanceof Error ? cause.message : "稍后再试。");
        return false;
      });
    setAiBusy(false);
    if (!ok) return;
    openVideoDiscussion(discussion);
  };

  const runAi = async (
    preset: Parameters<typeof deliverQuoteToDraft>[1],
    target: Parameters<typeof deliverQuoteToDraft>[2],
    title: string,
  ) => {
    setAiBusy(true);
    const quote: PageQuote = selection
      ? { kind: "selection", title: current.title, url: current.url, text: selection.text }
      : await requestQuote();
    if (preset?.needsSelection && quote.kind !== "selection") {
      setAiBusy(false);
      Dialog.alert("先划选文字", "「解释选中文字」要先在网页里长按划选一段文字。");
      return;
    }
    const draftKey = await deliverQuoteToDraft(quote, preset, target).catch((cause: unknown) => {
      Dialog.alert("没能写进会话", cause instanceof Error ? cause.message : "稍后再试。");
      return null;
    });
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
      setScriptsNotice(result.message);
      return;
    }
    commitLibrary(result.library);
    if (remountIfFirst && firstInstall && result.library.scripts.length > 0) {
      setSource({ tabId: current.id, url: current.url });
      setMountNonce((nonce) => nonce + 1);
    } else if (result.changes.length > 0) {
      setScriptsDirty(true);
    }
    setScriptsNotice(describeSync(result.changes, result.library.scripts.length, result.failed));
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
              "没能下载图片",
              `图片可能要登录才能看，或这台${DEVICE_NOUN}不支持分享文件。`,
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
        reveal(message.url, "painted");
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
        if (
          trustedScript(message.scriptId, message.token) &&
          message.scriptId === "kiss-translator-haken"
        ) {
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

  const onMenu = (action: XPanelMenuAction) => {
    if (action === "bookmarks") {
      setSheet("bookmarks");
      void refreshBookmarks();
    } else if (action === "scripts") {
      setSheet("scripts");
    } else if (action === "desktop") {
      commitTabs((prev) => updateTab(prev, current.id, { desktop: !desktop }));
      setSource({ tabId: current.id, url: current.url });
    } else {
      void tryOpenExternalUrl(current.url);
    }
  };

  const bookmarked = findBookmark(bookmarks, current.url) !== undefined;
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
      style={{
        paddingTop: props.split ? 0 : barOverlap,
        paddingBottom: props.split
          ? props.split.bottomInset
          : Platform.OS === "ios"
            ? keyboardHeight || dockClearance
            : Math.max(insets.bottom, keyboardHeight),
      }}
    >
      <XPanelHeader
        bookmarked={bookmarked}
        web={isWebUrl(current.url)}
        desktop={desktop}
        onToggleBookmark={() =>
          void changeBookmarks((doc) =>
            toggleBookmark(doc, { url: current.url, title: current.title }, uuidv4()),
          )
        }
        onOpenAi={openAiSheet}
        onMenu={onMenu}
        onFullBrowser={props.split?.onFullBrowser}
        onSplit={props.onSplit}
      />
      <View className="flex-row items-center gap-1 border-b border-border px-2 py-1.5">
        <IconButton
          accessibilityLabel="后退"
          icon="chevron.left"
          disabled={!nav.canGoBack && !toolbarReturns}
          onPress={() => {
            if (nav.canGoBack) webView.current?.goBack();
            else returnFromXPanel();
          }}
        />
        <IconButton
          accessibilityLabel="前进"
          icon="chevron.right"
          disabled={!nav.canGoForward}
          onPress={() => webView.current?.goForward()}
        />
        <TextInput
          value={address ?? current.url}
          onFocus={() => setAddress(current.url)}
          onBlur={() => setAddress(null)}
          onChangeText={setAddress}
          onSubmitEditing={() => {
            const url = address === null ? null : resolveBrowserAddress(address);
            setAddress(null);
            if (url !== null) navigate(url);
          }}
          selectTextOnFocus
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="go"
          placeholder="搜索或输入网址"
          numberOfLines={1}
          className="h-9 min-w-0 flex-1 rounded-full bg-secondary px-3 text-sm text-foreground"
        />
        <IconButton
          accessibilityLabel="刷新"
          icon="arrow.clockwise"
          onPress={() => webView.current?.reload()}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`标签，共 ${tabs.tabs.length} 个`}
          onPress={() => setSheet("tabs")}
          className="h-7 min-w-7 items-center justify-center rounded-md border-2 border-foreground px-1"
        >
          <Text className="text-xs font-semibold text-foreground">{tabs.tabs.length}</Text>
        </Pressable>
      </View>
      <View style={{ flex: 1 }}>
        <WebView<MediaCaptureProps>
          // 桌面版切换要换 UA，重挂 WebView 重新加载。
          key={webViewKey}
          ref={webView}
          style={{ flex: 1 }}
          source={{ uri: source.url }}
          {...xPanelWebViewProps({
            desktop,
            mobileUserAgent,
            isPad: Platform.OS === "ios" && Platform.isPad,
          })}
          // 下面两个事件只有 iOS 会发：网页进程被系统回收后是一片空白；下载交给系统分享面板。
          onContentProcessDidTerminate={() => {
            const terminations = recordTermination(loadTrace.current.terminations, Date.now());
            noteLoad({ terminations, lastEvent: "进程终止" });
            if (crashLooping(terminations)) failLoad();
            else webView.current?.reload();
          }}
          onLoadProgress={({ nativeEvent }) =>
            noteLoad({ progress: nativeEvent.progress, lastEvent: "progress" })
          }
          onError={({ nativeEvent }) => {
            noteLoad({
              error: `${nativeEvent.domain ?? ""} ${nativeEvent.code}`.trim(),
              lastEvent: "error",
            });
            failLoad();
          }}
          onFileDownload={({ nativeEvent }) => {
            void shareRemoteFile(nativeEvent.downloadUrl, "").then((ok) => {
              if (!ok) Dialog.alert("没能下载文件", "文件可能要登录才能下载。");
            });
          }}
          // 不在白名单的地址库会直接交给系统打开（会拉起 X 客户端），所以放开后自己判断。
          originWhitelist={["*"]}
          onShouldStartLoadWithRequest={(request) => {
            if (xPanelAllowsLoad(request.url)) return true;
            noteLoad({ blocked: redactedAddress(request.url), lastEvent: "拦截跳转" });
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
            commitTabs((prev) =>
              updateTab(prev, source.tabId, {
                url: state.url,
                ...(state.title && !state.loading ? { title: state.title } : {}),
              }),
            );
          }}
          onMessage={onMessage}
          hasOnMediaCaptureRequest
          onMediaCaptureRequest={({ nativeEvent }) => mediaGate(nativeEvent)}
          onLoadEnd={({ nativeEvent }) => reveal(nativeEvent.url, "loadEnd")}
          onLoadStart={({ nativeEvent }) => {
            loadTrace.current = startNavigation(loadTrace.current, nativeEvent.url, Date.now());
            setCover((previous) =>
              previous.stall === "failed" ? { ...previous, stall: null } : previous,
            );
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
          domStorageEnabled
          // 不传时系统 WebView 按系统字号放大网页文字，定高布局（如 V2EX 顶栏）会叠字；同 Fulguris 默认 100，靠双指缩放。
          textZoom={100}
          allowsFullscreenVideo
          // 与 Chrome、Fulguris 一致：https 页里的 http 图片、媒体可加载或自动升级，脚本仍拦。
          mixedContentMode="compatibility"
          downloadingMessage="开始下载，进度见通知栏"
          lackPermissionToDownloadMessage="没有存储权限，下载不了"
          decelerationRate={webViewDecelerationRate}
        />
        {cover.revealed || stall !== null ? null : (
          // WebView 自身底色就是网页的基底色，设成深色会让没写背景的网页变成深底黑字，所以只盖不改。
          <Animated.View
            exiting={FadeOut.duration(150)}
            pointerEvents="none"
            className="absolute inset-0 bg-screen"
          />
        )}
        {stall === null ? null : (
          <LoadStallNotice
            failed={stall === "failed"}
            desktop={desktop}
            trace={loadTrace}
            onReload={remount}
            onToggleDesktop={() => onMenu("desktop")}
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
          {(["查词翻译", "中转英 / 改地道", "问 AI"] as const).map((label) => (
            <Pressable
              key={label}
              accessibilityRole="button"
              onPress={() => {
                if (label === "问 AI") openAiSheet();
                else openStudy(label === "查词翻译" ? "lookup" : "compose");
              }}
              className="h-9 items-center justify-center rounded-full bg-secondary px-3 active:opacity-75"
            >
              <Text className="text-sm text-foreground">{label}</Text>
            </Pressable>
          ))}
          <View className="flex-1" />
          <IconButton accessibilityLabel="关闭" icon="xmark" onPress={() => setSelection(null)} />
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
