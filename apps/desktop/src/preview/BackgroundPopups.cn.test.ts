import * as NodeEvents from "node:events";

import type * as Electron from "electron";
import { expect, it, vi } from "vite-plus/test";

import { answersWindowHidden, keepPopupsQuiet, quietPopupOptions } from "./BackgroundPopups.cn.ts";

const RUN_DIALOG = "-run-dialog";

const makeHost = () => {
  const state = { visible: true, minimized: false, focused: true, destroyed: false };
  const whenAlive = (read: () => boolean) => () => {
    if (state.destroyed) throw new TypeError("Object has been destroyed");
    return read();
  };
  const window = Object.assign(new NodeEvents.EventEmitter(), {
    isDestroyed: () => state.destroyed,
    isVisible: whenAlive(() => state.visible),
    isMinimized: whenAlive(() => state.minimized),
    isFocused: whenAlive(() => state.focused),
  });
  const setFocus = (focused: boolean) => {
    state.focused = focused;
    window.emit(focused ? "focus" : "blur");
  };
  return { setFocus, state, window };
};

const makePage = (
  state: { shown: boolean; agentActing: boolean },
  initialHost: ReturnType<typeof makeHost> | null = makeHost(),
) => {
  let host = initialHost;
  const events = new NodeEvents.EventEmitter();
  const native = vi.fn();
  events.on(RUN_DIALOG, native);
  const page = Object.assign(events, {
    isDestroyed: () => false,
    hostWebContents: {
      getOwnerBrowserWindow: () => host?.window ?? null,
      executeJavaScript: async () => "visible",
    },
  }) as never as Electron.WebContents;
  const popups = keepPopupsQuiet(page, {
    shown: () => state.shown,
    agentActing: () => state.agentActing,
  });
  const alert = () => {
    const answer = vi.fn();
    events.emit(RUN_DIALOG, { message: "你好" }, answer);
    return answer;
  };
  return {
    alert,
    events,
    native,
    page,
    popups,
    state,
    setHost: (next: ReturnType<typeof makeHost>) => {
      host = next;
    },
    setFocus: host?.setFocus ?? (() => undefined),
    window: host?.window ?? new NodeEvents.EventEmitter(),
    windowState: host?.state ?? {},
  };
};

it("后台标签和 Agent 正在操作的标签不弹原生框，用户自己浏览时照常弹", () => {
  for (const [shown, agentActing, calls] of [
    [false, false, 0],
    [true, true, 0],
    [true, false, 1],
  ] as const) {
    const page = makePage({ shown, agentActing });
    page.alert();
    expect(page.native, `shown=${shown} agentActing=${agentActing}`).toHaveBeenCalledTimes(calls);
  }
});

it("没人回应的弹窗等用户看到标签时补弹一次；已经回应过的不再弹", () => {
  const page = makePage({ shown: false, agentActing: false });
  const answer = page.alert();
  page.popups.showWaiting();
  expect(page.native).not.toHaveBeenCalled();

  page.state.shown = true;
  page.popups.showWaiting();
  page.popups.showWaiting();
  expect(page.native).toHaveBeenCalledExactlyOnceWith({ message: "你好" }, answer);

  page.state.shown = false;
  page.alert();
  page.popups.answered();
  page.state.shown = true;
  page.popups.showWaiting();
  expect(page.native).toHaveBeenCalledTimes(1);
});

it("放手时替没回应的弹窗选取消，页面不会卡住，之后恢复原生弹窗", () => {
  const page = makePage({ shown: false, agentActing: false });
  const answer = page.alert();
  page.popups.dispose();

  expect(answer).toHaveBeenCalledExactlyOnceWith(false, "");
  page.alert();
  expect(page.native).toHaveBeenCalledTimes(1);
});

it.each([
  ["最小化", { visible: true, minimized: true }, "restore"],
  ["隐藏", { visible: false, minimized: false }, "show"],
] as const)("T3 窗口%s时继续暂扣，窗口回来才补弹", (_name, hidden, back) => {
  const page = makePage({ shown: true, agentActing: true });
  Object.assign(page.windowState, hidden);
  page.alert();
  page.state.agentActing = false;
  page.popups.showWaiting();
  expect(page.native).not.toHaveBeenCalled();

  Object.assign(page.windowState, { visible: true, minimized: false });
  page.window.emit(back);
  expect(page.native).toHaveBeenCalledTimes(1);
});

it("T3 看得见但没有焦点时一直暂扣，真的拿到焦点才补弹一次", () => {
  const page = makePage({ shown: true, agentActing: false });
  page.setFocus(false);
  const answer = page.alert();
  page.window.emit("restore");
  page.window.emit("show");
  page.popups.showWaiting();
  expect(page.native).not.toHaveBeenCalled();

  page.setFocus(true);
  expect(page.native).toHaveBeenCalledExactlyOnceWith({ message: "你好" }, answer);
  page.setFocus(false);
  page.setFocus(true);
  expect(page.native).toHaveBeenCalledTimes(1);
});

it.each([
  ["标签没显示", { shown: false, agentActing: false }],
  ["Agent 还在操作", { shown: true, agentActing: true }],
] as const)("T3 拿到焦点但%s：继续暂扣，轮到用户时补弹一次", (_name, state) => {
  const page = makePage({ ...state });
  page.setFocus(false);
  page.alert();
  page.setFocus(true);
  expect(page.native).not.toHaveBeenCalled();

  Object.assign(page.state, { shown: true, agentActing: false });
  page.popups.showWaiting();
  page.popups.showWaiting();
  expect(page.native).toHaveBeenCalledTimes(1);
});

it("暂扣的对话框被答掉或页面走掉之后，T3 再拿到焦点也不弹", () => {
  const page = makePage({ shown: true, agentActing: false });
  page.setFocus(false);
  page.alert();
  page.popups.answered();
  page.setFocus(true);

  page.setFocus(false);
  page.alert();
  page.events.emit("-cancel-dialogs");
  page.setFocus(true);
  expect(page.native).not.toHaveBeenCalled();
});

it("放手时只替自己的页面答掉并摘掉监听，同一窗口里别的页面照样补弹", () => {
  const host = makeHost();
  const page = makePage({ shown: true, agentActing: false }, host);
  const other = makePage({ shown: true, agentActing: false }, host);
  host.setFocus(false);
  const [answer, otherAnswer] = [page.alert(), other.alert()];
  page.popups.dispose();
  expect(answer).toHaveBeenCalledExactlyOnceWith(false, "");

  host.setFocus(true);
  expect(page.native).not.toHaveBeenCalled();
  expect(other.native).toHaveBeenCalledExactlyOnceWith({ message: "你好" }, otherAnswer);
  other.popups.dispose();
  for (const event of host.window.eventNames()) expect(host.window.listenerCount(event)).toBe(0);
});

it("T3 窗口销毁后不再去问它，放手时照样答掉", () => {
  const page = makePage({ shown: true, agentActing: false });
  page.setFocus(false);
  Object.assign(page.windowState, { destroyed: true });
  const answer = page.alert();
  page.popups.showWaiting();
  expect(page.native).not.toHaveBeenCalled();
  page.popups.dispose();
  expect(answer).toHaveBeenCalledExactlyOnceWith(false, "");
});

it("用户答完一个，页面马上又弹一个：T3 没有离开前台就直接弹", () => {
  const page = makePage({ shown: true, agentActing: false });
  page.alert();
  // macOS 收起对话框的那一刻，键盘焦点还没回到 T3 窗口，之后也不会再有 focus 事件。
  Object.assign(page.windowState, { focused: false });
  page.alert();
  expect(page.native).toHaveBeenCalledTimes(2);
  expect(quietPopupOptions(page.page)).toEqual({});
});

it("找不到 T3 窗口就等不到它的焦点：对话框轮到用户时照常弹，小窗不激活", () => {
  const page = makePage({ shown: true, agentActing: true }, null);
  page.alert();
  expect(page.native).not.toHaveBeenCalled();
  page.state.agentActing = false;
  page.popups.showWaiting();
  expect(page.native).toHaveBeenCalledTimes(1);
  expect(quietPopupOptions(page.page)).toEqual({ show: false });
});

it("一开始找不到 T3 窗口、后来找到了：按它真实的焦点决定，放手时摘掉监听", () => {
  const page = makePage({ shown: true, agentActing: true }, null);
  const answer = page.alert();
  const host = makeHost();
  host.setFocus(false);
  page.setHost(host);
  expect(quietPopupOptions(page.page)).toEqual({ show: false });

  page.state.agentActing = false;
  page.popups.showWaiting();
  expect(page.native).not.toHaveBeenCalled();
  host.setFocus(true);
  host.setFocus(false);
  host.setFocus(true);
  expect(page.native).toHaveBeenCalledExactlyOnceWith({ message: "你好" }, answer);
  expect(quietPopupOptions(page.page)).toEqual({});

  page.popups.dispose();
  for (const event of host.window.eventNames()) expect(host.window.listenerCount(event)).toBe(0);
});

it("一开始找不到 T3 窗口、后来找到了：没有焦点时新弹的对话框也扣着", () => {
  const page = makePage({ shown: true, agentActing: false }, null);
  const host = makeHost();
  host.setFocus(false);
  page.setHost(host);
  page.alert();
  expect(page.native).not.toHaveBeenCalled();
  host.setFocus(true);
  expect(page.native).toHaveBeenCalledTimes(1);
});

const makeWindow = () => {
  const { setFocus, state, window } = makeHost();
  Object.assign(state, { visible: false, focused: false });
  const native = vi.fn();
  const webContents = Object.assign(new NodeEvents.EventEmitter(), {
    isDestroyed: () => state.destroyed,
    hostWebContents: null,
    getOwnerBrowserWindow: () => window,
  });
  webContents.on(RUN_DIALOG, native);
  return Object.assign(window, {
    webContents,
    native,
    setFocus,
    state,
    alert: () => {
      const answer = vi.fn();
      webContents.emit(RUN_DIALOG, { message: "请先同意" }, answer);
      return answer;
    },
    showInactive: vi.fn(() => {
      state.visible = true;
    }),
    destroy: vi.fn(),
  });
};

it("不激活地打开的小窗自己又弹对话框：等小窗拿到焦点才弹，恰好一次", () => {
  const page = makePage({ shown: true, agentActing: false });
  page.setFocus(false);
  const popup = makeWindow();
  page.events.emit("did-create-window", popup);
  const answer = popup.alert();
  // T3 主窗口拿到焦点不等于用户在看这个小窗；原来的标签切走、关掉也不影响它。
  page.setFocus(true);
  page.popups.dispose();
  expect(popup.native).not.toHaveBeenCalled();
  expect(answer).not.toHaveBeenCalled();

  popup.setFocus(true);
  popup.setFocus(false);
  popup.setFocus(true);
  expect(popup.native).toHaveBeenCalledExactlyOnceWith({ message: "请先同意" }, answer);
});

it("用户正在用的小窗弹对话框，照常马上弹", () => {
  const page = makePage({ shown: true, agentActing: false });
  const popup = makeWindow();
  Object.assign(popup.state, { visible: true });
  page.events.emit("did-create-window", popup);
  popup.setFocus(true);
  popup.alert();
  expect(popup.native).toHaveBeenCalledTimes(1);
});

it("小窗关掉以后，扣着的对话框不再弹，也不留监听", () => {
  const page = makePage({ shown: true, agentActing: false });
  const popup = makeWindow();
  page.events.emit("did-create-window", popup);
  popup.alert();
  popup.state.destroyed = true;
  popup.webContents.emit("destroyed");
  popup.emit("focus");
  expect(popup.native).not.toHaveBeenCalled();
  for (const event of popup.eventNames()) expect(popup.listenerCount(event)).toBe(0);
});

it.each([
  ["标签在后台", { shown: false, agentActing: false }],
  ["Agent 正在操作", { shown: true, agentActing: true }],
  ["标签在后台、Agent 正在操作", { shown: false, agentActing: true }],
] as const)("%s时弹出的小窗不激活地显示，之后不藏也不关", (_name, state) => {
  const page = makePage(state);
  expect(quietPopupOptions(page.page)).toEqual({ show: false });
  const popup = makeWindow();
  page.events.emit("did-create-window", popup);
  expect(popup.showInactive).toHaveBeenCalledTimes(1);
  page.popups.showWaiting();
  page.popups.dispose();
  expect(popup.isVisible()).toBe(true);
  expect(popup.destroy).not.toHaveBeenCalled();
});

it("用户自己浏览时弹出的小窗照常打开", () => {
  expect(quietPopupOptions(makePage({ shown: true, agentActing: false }).page)).toEqual({});
});

it("标签显示着、回合也结束了，但用户在用别的程序：小窗不激活", () => {
  const page = makePage({ shown: true, agentActing: false });
  page.setFocus(false);
  expect(quietPopupOptions(page.page)).toEqual({ show: false });
});

it.each([
  ["看得见", { visible: true, minimized: false }, { hidden: false }],
  ["最小化", { visible: true, minimized: true }, { hidden: true }],
  ["隐藏", { visible: false, minimized: false }, { hidden: true }],
])("服务端问 T3 窗口状态时按窗口本身回答：%s", async (_name, windowState, answer) => {
  const page = makePage({ shown: true, agentActing: false });
  Object.assign(page.windowState, windowState);
  expect(await answersWindowHidden(page.page, "T3.windowHidden")).toEqual(answer);
});

it("找不到 T3 窗口时说不知道；别的方法不管", async () => {
  const page = makePage({ shown: true, agentActing: false });
  Object.assign(page.page.hostWebContents!, { getOwnerBrowserWindow: () => null });
  expect(await answersWindowHidden(page.page, "T3.windowHidden")).toEqual({});
  expect(answersWindowHidden(page.page, "Page.reload")).toBeNull();
});
