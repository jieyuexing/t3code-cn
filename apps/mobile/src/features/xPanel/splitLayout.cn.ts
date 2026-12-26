// iPad 浏览器与会话分屏的尺寸规则。
// 浏览器列 420pt 是手机版网页与地址栏实测可用的下限；会话列 375pt 是现行最窄 iPhone 的屏宽，
// 更窄的宽度会话控件没有在任何设备上出现过。上下分时会话窗格还要让出底部浮动标签栏约 100pt。
const SPLIT_MIN = {
  side: { browser: 420, chat: 375 },
  stack: { browser: 240, chat: 420 },
} as const;

export type SplitDirection = keyof typeof SPLIT_MIN;

export interface SplitPreference {
  /** 铺满的那一半；null 是两半都在。 */
  readonly full: "browser" | "chat" | null;
  /** 浏览器窗格占可分长度的比例，左右分与上下分各记各的。 */
  readonly side: number;
  readonly stack: number;
}

export const DEFAULT_SPLIT: SplitPreference = { full: null, side: 0.6, stack: 0.5 };

/** 宽屏左右分，竖屏上下分，都放不下返回 null。横竖看窗口；上下分的高度要扣掉顶部安全区。 */
export function splitDirection(
  window: { readonly width: number; readonly height: number },
  topInset: number,
): SplitDirection | null {
  const { width, height } = window;
  // 尺寸或安全区读不出数时不分屏，免得 NaN 进到样式和记忆里。
  if (!Number.isFinite(width + height + topInset)) return null;
  if (width >= height && width >= SPLIT_MIN.side.browser + SPLIT_MIN.side.chat) return "side";
  return width >= SPLIT_MIN.side.browser &&
    height - topInset >= SPLIT_MIN.stack.browser + SPLIT_MIN.stack.chat
    ? "stack"
    : null;
}

/** 浏览器窗格的长度：按记住的比例分，两个窗格都不小于下限。 */
export function splitBrowserLength(
  direction: SplitDirection,
  total: number,
  share: number,
): number {
  const min = SPLIT_MIN[direction];
  return Math.round(Math.max(min.browser, Math.min(share * total, total - min.chat)));
}

function share(value: unknown, fallback: number): number {
  return typeof value === "number" && value > 0 && value < 1 ? value : fallback;
}

export function parseSplitPreference(raw: unknown): SplitPreference {
  if (typeof raw !== "object" || raw === null) return DEFAULT_SPLIT;
  const saved = raw as Partial<Record<keyof SplitPreference, unknown>>;
  return {
    full: saved.full === "browser" || saved.full === "chat" ? saved.full : null,
    side: share(saved.side, DEFAULT_SPLIT.side),
    stack: share(saved.stack, DEFAULT_SPLIT.stack),
  };
}
