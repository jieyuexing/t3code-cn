import { msg } from "gt-react-native";
import { isWebUrl } from "./xPanelLinks.cn";

/** 补丁版 react-native-webview 的 onMediaCaptureRequest 事件（见 fork-notes/x-panel.md）。 */
export type MediaCaptureRequest = {
  readonly origin: string;
  readonly audio: boolean;
  readonly video: boolean;
  readonly lockIdentifier: number;
};

export type MediaCaptureProps = {
  readonly hasOnMediaCaptureRequest: boolean;
  readonly onMediaCaptureRequest: (event: { readonly nativeEvent: MediaCaptureRequest }) => void;
};

export type MediaCaptureAsk = { readonly host: string; readonly devices: string };

/** 按「网站 + 设备」记：缺哪样问哪样，都允许过就放行，非网页一律拒。 */
export function mediaCaptureDecision(request: MediaCaptureRequest, allowed: ReadonlySet<string>) {
  if (!isWebUrl(request.origin) || (!request.audio && !request.video)) return "deny" as const;
  const { origin, host } = new URL(request.origin);
  const missing = (
    [
      [request.video, "video", msg("camera")],
      [request.audio, "audio", msg("microphone")],
    ] as const
  ).filter(([wanted, device]) => wanted && !allowed.has(`${origin} ${device}`));
  if (missing.length === 0) return "allow" as const;
  return {
    host,
    devices: missing.length === 2 ? msg("camera and microphone") : missing[0]![2],
    keys: missing.map(([, device]) => `${origin} ${device}`),
  };
}

/**
 * 原生侧每个请求都在等回复，所以排队一次只问一个：弹窗互相顶掉时前一个会按拒绝收场，
 * 网站分两次要麦克风和摄像头也不会丢掉前一次；问完再判下一个，刚允许的设备不重复问。
 */
export function createMediaCaptureGate(
  ask: (site: MediaCaptureAsk, answer: (allowed: boolean) => void) => void,
  reply: (lockIdentifier: number, allowed: boolean) => void,
) {
  const allowed = new Set<string>();
  const queue: MediaCaptureRequest[] = [];
  let asking = false;
  const next = () => {
    while (!asking) {
      const request = queue.shift();
      if (request === undefined) return;
      const decision = mediaCaptureDecision(request, allowed);
      if (decision === "deny" || decision === "allow") {
        reply(request.lockIdentifier, decision === "allow");
        continue;
      }
      asking = true;
      let answered = false;
      ask(decision, (ok) => {
        if (answered) return;
        answered = true;
        if (ok) for (const key of decision.keys) allowed.add(key);
        reply(request.lockIdentifier, ok);
        asking = false;
        next();
      });
    }
  };
  return (request: MediaCaptureRequest) => {
    queue.push(request);
    next();
  };
}
