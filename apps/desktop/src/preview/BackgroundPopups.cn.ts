import { PREVIEW_WINDOW_HIDDEN_METHOD } from "@t3tools/contracts/previewAutomation";
import type * as Electron from "electron";

/** Electron 内部事件：网页调 alert、confirm、prompt 时弹原生框，弹出会把 T3 激活到系统前台。 */
const RUN_DIALOG = "-run-dialog";
const CANCEL_DIALOGS = "-cancel-dialogs";

type RunDialog = (info: unknown, answer: (accept: boolean, promptText: string) => void) => void;

interface Watching {
  readonly shown: () => boolean;
  readonly agentActing: () => boolean;
  /** 这个回合里用户也动过手，小窗可能是用户那一下打开的。 */
  readonly personActed: () => boolean;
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

const quietPages = new WeakMap<Electron.WebContents, Watching>();
const isQuiet = ({ shown, agentActing }: Watching) => !shown() || agentActing();

/** 网页弹小窗时用的窗口选项：没人在看或 Agent 正在操作时先不显示，免得抢走系统焦点。 */
export const quietPopupOptions = (
  opener: Electron.WebContents,
): Electron.BrowserWindowConstructorOptions => {
  const watching = quietPages.get(opener);
  return watching && isQuiet(watching) ? { show: false } : {};
};

/**
 * 没人在看或 Agent 正在操作的标签先不弹原生框，轮到用户时还没人回应再补弹；Agent 弹的小窗同理。
 * T3 窗口最小化或隐藏也算没人在看。macOS 锁屏时 Electron 不发 `show`，解锁后才补弹。
 */
export const keepPopupsQuiet = (webContents: Electron.WebContents, tab: Watching) => {
  const hostWindow = hostWindowOf(webContents);
  const watching: Watching = {
    shown: () => tab.shown() && isOnScreen(hostWindow),
    agentActing: tab.agentActing,
    personActed: tab.personActed,
  };
  const events = webContents as unknown as NodeJS.EventEmitter;
  const native = events.listeners(RUN_DIALOG) as Array<RunDialog>;
  let waiting: Parameters<RunDialog> | null = null;
  const hiddenWindows = new Set<Electron.BrowserWindow>();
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
    if (window.isVisible()) return;
    // 分不清是谁打开的就显示，登录小窗藏起来或关掉都会害用户登不上。
    if (watching.shown() || !watching.agentActing() || watching.personActed())
      return window.showInactive();
    hiddenWindows.add(window);
    window.once("closed", () => hiddenWindows.delete(window));
  };
  quietPages.set(webContents, watching);
  webContents.on("did-create-window", onWindow);
  if (native.length > 0) {
    for (const listener of native) events.off(RUN_DIALOG, listener);
    events.on(RUN_DIALOG, onDialog);
    events.on(CANCEL_DIALOGS, answered);
  }
  const showWaiting = () => {
    if (watching.shown()) {
      for (const window of hiddenWindows) window.showInactive();
      hiddenWindows.clear();
    }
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
    /** 服务端不再管这个页面：没回应的按「取消」处理，否则页面会一直停着；Agent 弹的、没人见过的小窗关掉。 */
    dispose: () => {
      quietPages.delete(webContents);
      hostWindow?.off("restore", showWaiting);
      hostWindow?.off("show", showWaiting);
      for (const window of hiddenWindows) if (!window.isVisible()) window.destroy();
      hiddenWindows.clear();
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

/** 服务端问 T3 窗口是否最小化或隐藏；别的方法返回 null，照常转给网页。 */
export const answersWindowHidden = (webContents: Electron.WebContents, method: string) => {
  if (method !== PREVIEW_WINDOW_HIDDEN_METHOD) return null;
  const host = webContents.hostWebContents;
  return Promise.resolve(host?.executeJavaScript("document.visibilityState")).then((state) => ({
    hidden: state === "hidden",
  }));
};
