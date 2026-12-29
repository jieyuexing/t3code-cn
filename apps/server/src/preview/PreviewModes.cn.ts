// oxlint-disable effecttsgo/global-timers -- 与 ServerBrowser 一样在 Effect 之外等待。
import {
  PREVIEW_WINDOW_HIDDEN_METHOD,
  type PreviewAutomationStatus,
  type PreviewBrowserMode,
  type PreviewDisplay,
} from "@t3tools/contracts/previewAutomation";
import type { CDPSession } from "playwright-core";

import { within } from "./PreviewStill.cn.ts";
import { ServerBrowserOperationError } from "./ServerBrowserPage.ts";

const HIDE_WAIT_MS = 1_500;
const HIDE_POLL_MS = 50;

const refused = (reason: string) =>
  new ServerBrowserOperationError({
    tag: "PreviewAutomationExecutionError",
    message: reason,
    detail: { reason },
  });

/** 明确要求有头的标签：桌面接不上时报错，之后也不许悄悄换成无头。 */
export const makeTabModes = () => {
  const headedOnly = new Set<string>();
  const headlessChosen = new Set<string>();
  return {
    requireHeaded: (key: string) => {
      headedOnly.add(key);
    },
    /** 主动要无头，不算桌面没接住。 */
    chooseHeadless: (key: string) => {
      headlessChosen.add(key);
    },
    choseHeadless: (key: string) => headlessChosen.has(key),
    forget: (key: string) => {
      headedOnly.delete(key);
      headlessChosen.delete(key);
    },
    assertHeadlessAllowed: (key: string) => {
      if (headedOnly.has(key))
        throw refused(
          "No headed tab: the T3 Code desktop app did not take it, usually because no T3 Code window is open. Nothing was opened headless instead.",
        );
    },
    assertCanOpen: (
      wanted: PreviewBrowserMode | undefined,
      now: {
        readonly current: PreviewBrowserMode | undefined;
        readonly desktopAvailable: boolean;
        /** 会接着用的那个标签；隔离的标签没有 `profileId`，`named` 是调用者点了名。 */
        readonly reused:
          | {
              readonly named: boolean;
              readonly isolated: boolean;
              readonly profileId: string | undefined;
            }
          | undefined;
        /** 要的配置；没有这个配置时报错。 */
        readonly profileId: () => string | undefined;
      },
    ) => {
      if (wanted === "headless" && now.current === "headless" && now.reused) {
        const { named, isolated, profileId = isolated ? undefined : "default" } = now.reused;
        const asked = now.profileId();
        if (asked === undefined && !isolated && !named)
          throw refused(
            "Your open headless tab shares a browser profile, so it may be signed in. Pass reuseExistingTab=false for an isolated tab, or its tabId to keep using it.",
          );
        if (asked !== undefined && asked !== profileId)
          throw refused(
            "This headless tab uses another browser profile and keeps it. Pass reuseExistingTab=false without tabId to open a tab with the profile you asked for, or leave out profileId to keep using this one.",
          );
      }
      if (wanted === undefined || wanted === now.current) return;
      if (now.current !== undefined)
        throw refused(
          `This tab is ${now.current} and cannot become ${wanted}. Open a new one with reuseExistingTab=false.`,
        );
      if (wanted === "headed" && !now.desktopAvailable)
        throw refused(
          "No headed tab: this environment runs without the T3 Code desktop app, as remote and web-only servers do. Use mode=headless.",
        );
    },
  };
};

export const WINDOW_UNCONFIRMED =
  "T3 Code could not confirm that its window is on screen, so this tab counts as background.";

/** 想要的前后台没有做到时，说明真实原因。 */
export const displayReason = (
  wanted: PreviewDisplay | undefined,
  status: Pick<PreviewAutomationStatus, "display" | "visible" | "mode">,
  clients: {
    readonly desktopAvailable: boolean;
    readonly viewers: number;
    readonly watched: boolean;
  },
): string | undefined => {
  if (wanted === undefined || status.display === wanted) return undefined;
  if (wanted === "background")
    return clients.watched
      ? "A client is watching this tab, so it stays on screen there."
      : "This tab is still open in the browser panel, so it stays there.";
  if (status.visible) return "The T3 Code window is minimized or hidden. It was not raised.";
  if (status.mode === "headed")
    return "The user is looking at another thread, or their browser panel shows something else.";
  if (clients.viewers > 0) return "A client has the tab open, but not on screen.";
  return clients.desktopAvailable
    ? "No T3 Code window or phone is showing this thread."
    : "No web, desktop or phone client is showing this thread.";
};

/** 客户端收到撤回后才会收起画面；用户自己打开的不会收起，所以只等一小会儿。 */
export const waitUntilHidden = async (visible: () => boolean, deadlineMs: number) => {
  const until = Math.min(deadlineMs, performance.now() + HIDE_WAIT_MS);
  while (visible() && performance.now() < until)
    await new Promise((resolve) => setTimeout(resolve, HIDE_POLL_MS));
};

/** T3 窗口最小化或隐藏时标签仍在面板里，但没人看得到。问不出来是 `null`。 */
export const windowHidden = async (cdp: CDPSession, limitMs: number) => {
  const answer = await within(cdp.send(PREVIEW_WINDOW_HIDDEN_METHOD as never), limitMs);
  return (answer as { readonly hidden?: boolean } | null)?.hidden ?? null;
};
