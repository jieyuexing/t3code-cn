import { PREVIEW_WINDOW_HIDDEN_METHOD } from "@t3tools/contracts/previewAutomation";
import type * as Electron from "electron";

/** Electron 内部事件：网页调 alert、confirm 时弹原生框，弹出可能把 T3 激活到系统前台。prompt 在 Electron 里直接抛错。 */
const RUN_DIALOG = "-run-dialog";
const CANCEL_DIALOGS = "-cancel-dialogs";

type RunDialog = (info: unknown, answer: (accept: boolean, promptText: string) => void) => void;

interface Tab {
  readonly shown: () => boolean;
  readonly agentActing: () => boolean;
}

interface Watching {
  /** 标签显示在屏幕上，Agent 也没在操作。 */
  readonly usersTurn: () => boolean;
  /** T3 窗口有没有焦点；找不到窗口时不知道，是 null。 */
  readonly focused: () => boolean | null;
}

/** 标签在 T3 窗口里，小窗自己就是窗口。Electron 内部方法，`BrowserWindow.fromWebContents` 也靠它；拿不到时按看得见处理。 */
const hostWindowOf = (webContents: Electron.WebContents) =>
  (
    (webContents.hostWebContents ?? webContents) as unknown as {
      getOwnerBrowserWindow?: () => Electron.BrowserWindow | null;
    }
  ).getOwnerBrowserWindow?.() ?? null;

const isOnScreen = (window: Electron.BrowserWindow | null) =>
  !window || window.isDestroyed() || (window.isVisible() && !window.isMinimized());

const quietPages = new WeakMap<Electron.WebContents, Watching>();

/** 网页弹小窗时用的窗口选项：轮到用户、T3 也拿着焦点才照常激活，其余先不显示，创建后再不激活地显示。 */
export const quietPopupOptions = (
  opener: Electron.WebContents,
): Electron.BrowserWindowConstructorOptions => {
  const watching = quietPages.get(opener);
  return !watching || (watching.usersTurn() && watching.focused()) ? {} : { show: false };
};

/**
 * 标签没轮到用户，或者用户在用别的程序时，先不弹原生框，等 T3 拿到焦点、也轮到用户时还没人回应再补弹。
 * 小窗分不清是谁打开的，可能是用户的登录窗，所以从不藏起或关掉，要不要激活见 `quietPopupOptions`。
 */
export const keepPopupsQuiet = (webContents: Electron.WebContents, tab: Tab) => {
  let hostWindow: Electron.BrowserWindow | null = null;
  // macOS 的 `isFocused` 看键盘焦点，focus、blur 事件看主窗口。对话框收起时键盘焦点可能还没回来，
  // 之后又不再有 focus 事件，所以没收到 blur 就算还在前台。
  let active = false;
  /** 一开始可能还找不到窗口，所以没找到就每次再找，找到了才开始听它的焦点。 */
  const findHost = () => {
    if (hostWindow) return hostWindow;
    hostWindow = hostWindowOf(webContents);
    if (!hostWindow || hostWindow.isDestroyed()) return hostWindow;
    active = hostWindow.isFocused();
    hostWindow.on("restore", showWaiting);
    hostWindow.on("show", showWaiting);
    hostWindow.on("focus", onFocus);
    hostWindow.on("blur", onBlur);
    return hostWindow;
  };
  const watching: Watching = {
    usersTurn: () => tab.shown() && isOnScreen(findHost()) && !tab.agentActing(),
    focused: () => {
      const window = findHost();
      return window && !window.isDestroyed() && (active || window.isFocused());
    },
  };
  // 轮到用户时还找不到窗口，就等不到它的焦点，只能直接弹，免得页面一直停着。
  const mayShow = () => watching.usersTurn() && watching.focused() !== false;
  const events = webContents as unknown as NodeJS.EventEmitter;
  const native = events.listeners(RUN_DIALOG) as Array<RunDialog>;
  let waiting: Parameters<RunDialog> | null = null;
  const show = (dialog: Parameters<RunDialog>) => {
    for (const listener of native) Reflect.apply(listener, webContents, dialog);
  };
  const onDialog: RunDialog = (...dialog) => {
    if (mayShow()) show(dialog);
    else waiting = dialog;
  };
  const answered = () => {
    waiting = null;
  };
  const onWindow = (window: Electron.BrowserWindow) => {
    // 小窗里的网页也会弹对话框。Agent 操作不了小窗，只等小窗自己拿到焦点。
    const own = keepPopupsQuiet(window.webContents, {
      shown: () => true,
      agentActing: () => false,
    });
    window.webContents.once("destroyed", own.dispose);
    if (!window.isVisible()) window.showInactive();
  };
  quietPages.set(webContents, watching);
  webContents.on("did-create-window", onWindow);
  if (native.length > 0) {
    for (const listener of native) events.off(RUN_DIALOG, listener);
    events.on(RUN_DIALOG, onDialog);
    events.on(CANCEL_DIALOGS, answered);
  }
  const showWaiting = () => {
    if (!waiting || !mayShow()) return;
    const dialog = waiting;
    waiting = null;
    show(dialog);
  };
  const onFocus = () => {
    active = true;
    showWaiting();
  };
  const onBlur = () => {
    active = false;
  };
  findHost();
  return {
    answered,
    showWaiting,
    /** 服务端不再管这个页面：没回应的按「取消」处理，否则页面会一直停着。 */
    dispose: () => {
      quietPages.delete(webContents);
      hostWindow?.off("restore", showWaiting);
      hostWindow?.off("show", showWaiting);
      hostWindow?.off("focus", onFocus);
      hostWindow?.off("blur", onBlur);
      if (webContents.isDestroyed()) return;
      webContents.off("did-create-window", onWindow);
      if (native.length === 0) return;
      events.off(RUN_DIALOG, onDialog);
      events.off(CANCEL_DIALOGS, answered);
      for (const listener of native) events.on(RUN_DIALOG, listener);
      waiting?.[1](false, "");
      waiting = null;
    },
  };
};

/** 服务端问 T3 窗口是否最小化或隐藏，找不到窗口时答不出；别的方法返回 null，照常转给网页。 */
export const answersWindowHidden = (webContents: Electron.WebContents, method: string) => {
  if (method !== PREVIEW_WINDOW_HIDDEN_METHOD) return null;
  const window = hostWindowOf(webContents);
  return Promise.resolve(window ? { hidden: !isOnScreen(window) } : {});
};
