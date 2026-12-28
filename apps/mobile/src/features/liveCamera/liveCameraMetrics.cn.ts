import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";

import type { RecordingLimits } from "./liveCameraSession.cn";

/** 键盘弹出或横屏时也要露出的一条消息的高度。 */
const MESSAGE_HEIGHT = 88;
/** 再挤也留得下左上角的状态文字。 */
const MIN_PICTURE_HEIGHT = 40;

/** 画面高度取宽度的 3/4；放不下时先缩画面，给一条消息和完整输入框让位。 */
export function liveCameraPictureHeight(input: {
  readonly width: number;
  /** 会话标题以下的总高度。 */
  readonly height: number;
  readonly keyboardHeight: number;
  readonly composerHeight: number;
  /** 画面以外的固定部分：按钮、说明和间距。 */
  readonly chromeHeight: number;
}): number {
  const room =
    input.height -
    input.keyboardHeight -
    input.composerHeight -
    input.chromeHeight -
    MESSAGE_HEIGHT;
  return Math.round(Math.max(MIN_PICTURE_HEIGHT, Math.min(input.width * 0.75, room)));
}

/** 录制用时，形如 0:42。 */
export function recordingClock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const MIN_SIZE_RESERVE_BYTES = 1024 * 1024;

/**
 * 附件上限就是连接方式：直连能收大文件，录 1080p、最长 10 分钟；经中继时只有 50 MB，录 720p、最长 3 分钟。
 * 录制器只按写入的音画计数，文件尾的元数据另占几百 KB，所以除比例外还要留够固定余量。
 */
export function recordingLimits(maxVideoBytes: number): RecordingLimits {
  const maxBytes = Math.floor(
    maxVideoBytes - Math.max(maxVideoBytes * 0.05, MIN_SIZE_RESERVE_BYTES),
  );
  return maxVideoBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES
    ? { maxBytes, maxSeconds: 600, height: 1080 }
    : { maxBytes, maxSeconds: 180, height: 720 };
}

/** 录像文件名里的时间，形如 20261228-164205。带秒，同一分钟录的两段不会重名。 */
export function recordingStamp(startedAt: number): string {
  const time = new Date(startedAt);
  const two = (value: number) => String(value).padStart(2, "0");
  const day = [time.getFullYear(), time.getMonth() + 1, time.getDate()].map(two).join("");
  return `${day}-${[time.getHours(), time.getMinutes(), time.getSeconds()].map(two).join("")}`;
}
