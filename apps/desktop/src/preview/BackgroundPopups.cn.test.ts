import * as NodeEvents from "node:events";

import type * as Electron from "electron";
import { expect, it, vi } from "vite-plus/test";

import { answersWindowHidden, keepPopupsQuiet, quietPopupOptions } from "./BackgroundPopups.cn.ts";

const RUN_DIALOG = "-run-dialog";

const makePage = (state: { shown: boolean; agentActing: boolean; personActed?: boolean }) => {
  const events = new NodeEvents.EventEmitter();
  const native = vi.fn();
  events.on(RUN_DIALOG, native);
  const windowState = { visible: true, minimized: false };
  const window = Object.assign(new NodeEvents.EventEmitter(), {
    isDestroyed: () => false,
    isVisible: () => windowState.visible,
    isMinimized: () => windowState.minimized,
  });
  const page = Object.assign(events, {
    isDestroyed: () => false,
    hostWebContents: {
      getOwnerBrowserWindow: () => window,
      executeJavaScript: async () => "visible",
    },
  }) as never as Electron.WebContents;
  const popups = keepPopupsQuiet(page, {
    shown: () => state.shown,
    agentActing: () => state.agentActing,
    personActed: () => state.personActed === true,
  });
  const alert = () => {
    const answer = vi.fn();
    events.emit(RUN_DIALOG, { message: "你好" }, answer);
    return answer;
  };
  return { alert, events, native, page, popups, state, window, windowState };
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
  const popup = makeWindow();
  Object.assign(page.windowState, hidden);
  page.alert();
  page.events.emit("did-create-window", popup);
  page.state.agentActing = false;
  page.popups.showWaiting();
  expect(page.native).not.toHaveBeenCalled();
  expect(popup.showInactive).not.toHaveBeenCalled();

  Object.assign(page.windowState, { visible: true, minimized: false });
  page.window.emit(back);
  expect(page.native).toHaveBeenCalledTimes(1);
  expect(popup.showInactive).toHaveBeenCalledTimes(1);
  page.popups.dispose();
  expect(page.window.listenerCount(back)).toBe(0);
});

const makeWindow = () => {
  const state = { visible: false };
  return Object.assign(new NodeEvents.EventEmitter(), {
    isVisible: () => state.visible,
    showInactive: vi.fn(() => {
      state.visible = true;
    }),
    destroy: vi.fn(),
  });
};

it("Agent 操作时弹出的小窗先藏着，标签显示后再显示且不激活；从没显示过才关掉", () => {
  const page = makePage({ shown: false, agentActing: true });
  expect(quietPopupOptions(page.page)).toEqual({ show: false });
  const seen = makeWindow();
  page.events.emit("did-create-window", seen);
  expect(seen.showInactive).not.toHaveBeenCalled();
  page.state.shown = true;
  page.popups.showWaiting();
  expect(seen.showInactive).toHaveBeenCalledTimes(1);

  page.state.shown = false;
  const unseen = makeWindow();
  page.events.emit("did-create-window", unseen);
  page.popups.dispose();
  expect(unseen.destroy).toHaveBeenCalledTimes(1);
  expect(seen.destroy).not.toHaveBeenCalled();
});

it.each([
  ["用户自己打开的", { agentActing: false }],
  ["同一回合两边都动过手、分不清谁打开的", { agentActing: true, personActed: true }],
])("%s小窗不藏也不关，哪怕弹出时正好切走了标签", (_name, acting) => {
  const page = makePage({ shown: false, ...acting });
  const login = makeWindow();
  page.events.emit("did-create-window", login);
  expect(login.showInactive).toHaveBeenCalledTimes(1);
  page.popups.dispose();
  expect(login.destroy).not.toHaveBeenCalled();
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
