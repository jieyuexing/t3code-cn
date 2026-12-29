import { PREVIEW_WINDOW_HIDDEN_METHOD } from "@t3tools/contracts/previewAutomation";
import type * as Electron from "electron";

/** Electron 内部事件：网页调 alert、confirm 时弹原生框，弹出会把 T3 激活到系统前台。prompt 在 Electron 里直接抛错。 */
const RUN_DIALOG = "-run-dialog";
const CANCEL_DIALOGS = "-cancel-dialogs";

type RunDialog = (info: unknown, answer: (accept: boolean, promptText: string) => void) => void;

interface Watching {
  readonly shown: () => boolean;
  readonly agentActing: () => boolean;
}

/** Electron 内部方法，`BrowserWindow.fromWebContents` 也靠它；拿不到时按看得见处理。 */
const hostWindowOf = (webContents: Electron.WebContents) =>
  (
    webContents.hostWebContents as unknown as {
      getOwnerBrowserWindow?: () => Electron.BrowserWindow | null;
    } | null
  )?.getOwnerBrowserWindow?.() ?? null;

const isOnScreen = (window: Electron.BrowserWindow | null) =>
  !window || window.isDestroyed() || (window.isVisible() && !window.isMinimized());

const isFocused = (window: Electron.BrowserWindow | null) =>
  window !== null && !window.isDestroyed() && window.isFocused();

const quietPages = new WeakMap<Electron.WebContents, Watching>();
const isQuiet = ({ shown, agentActing }: Watching) => !shown() || agentActing();

/**
 * 网页弹小窗时用的窗口选项。标签显示着、回合也结束了，用户仍可能在用别的程序，
 * 所以只有 T3 窗口真的拿着焦点、标签也轮到用户时才照常激活，其余先不显示，创建后再不激活地显示。
 */
export const quietPopupOptions = (
  opener: Electron.WebContents,
): Electron.BrowserWindowConstructorOptions => {
  const watching = quietPages.get(opener);
  if (!watching) return {};
  return isQuiet(watching) || !isFocused(hostWindowOf(opener)) ? { show: false } : {};
};

/**
 * 没人在看或 Agent 正在操作的标签先不弹原生框，轮到用户时还没人回应再补弹。T3 窗口最小化或隐藏也算没人在看。
 * 小窗分不清是谁打开的，可能是用户的登录窗，所以从不藏起或关掉，要不要激活见 `quietPopupOptions`。
 */
export const keepPopupsQuiet = (webContents: Electron.WebContents, tab: Watching) => {
  const hostWindow = hostWindowOf(webContents);
  const watching: Watching = {
    shown: () => tab.shown() && isOnScreen(hostWindow),
    agentActing: tab.agentActing,
  };
  const events = webContents as unknown as NodeJS.EventEmitter;
  const native = events.listeners(RUN_DIALOG) as Array<RunDialog>;
  let waiting: Parameters<RunDialog> | null = null;
  const show = (dialog: Parameters<RunDialog>) => {
    for (const listener of native) Reflect.apply(listener, webContents, dialog);
  };
  const onDialog: RunDialog = (...dialog) => {
    if (isQuiet(watching)) waiting = dialog;
    else show(dialog);
  };
  const answered = () => {
    waiting = null;
  };
  const onWindow = (window: Electron.BrowserWindow) => {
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
    if (!waiting || isQuiet(watching)) return;
    const dialog = waiting;
    waiting = null;
    show(dialog);
  };
  hostWindow?.on("restore", showWaiting);
  hostWindow?.on("show", showWaiting);
  return {
    answered,
    showWaiting,
    /** 服务端不再管这个页面：没回应的按「取消」处理，否则页面会一直停着。 */
    dispose: () => {
      quietPages.delete(webContents);
      hostWindow?.off("restore", showWaiting);
      hostWindow?.off("show", showWaiting);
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
