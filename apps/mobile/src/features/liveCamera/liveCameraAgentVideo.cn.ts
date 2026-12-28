// fork：把 Agent 录的视频直接传到电脑上那一段的录制目录，不进输入框。
import type { LiveCameraClip, LiveCameraError } from "./liveCameraSession.cn";

export interface AgentVideo {
  readonly threadKey: string;
  /** 电脑上的那一段。 */
  readonly recordingId: string;
  /** 没录成时为 null，只告诉电脑不用等。 */
  readonly clip: LiveCameraClip | null;
  readonly problem: LiveCameraError | null;
}

const MAX_WAIT_MS = 10_000;

/**
 * 分块传，每块都是一次有时限的新请求：断网后卡在旧连接上的那块很快超时重来，不会拖住整段。
 * 从电脑实际收到的位置接着传，所以断网、App 重启后都不用从头开始。
 */
export function createAgentVideoSender(dependencies: {
  readonly chunkBytes: number;
  read(uri: string, offset: number, length: number): Promise<Uint8Array<ArrayBuffer>>;
  /** 连不上返回 null。`failures` 是这一块已经失败的次数。 */
  put(
    video: AgentVideo,
    offset: number,
    bytes: Uint8Array<ArrayBuffer>,
    failures: number,
  ): Promise<{
    readonly status: number;
    readonly receivedBytes: number;
    readonly complete: boolean;
  } | null>;
  remove(clipId: string): Promise<void>;
  sleep(ms: number): Promise<void>;
}) {
  const { chunkBytes, read, put, remove, sleep } = dependencies;
  return {
    /** 一直试到电脑收全，只有这时才删原件；`onDelayed` 表示这一次没传上，要等一会儿。 */
    send: async (video: AgentVideo, onDelayed: () => void): Promise<void> => {
      const { clip } = video;
      let offset = 0;
      let failures = 0;
      while (true) {
        const answer = await (
          clip ? read(clip.uri, offset, chunkBytes) : Promise.resolve(new Uint8Array())
        )
          .then((bytes) => put(video, offset, bytes, failures))
          .catch(() => null);
        if (answer?.status === 200 && answer.complete) break;
        // 请求本身不对，再试也一样；原件留着。
        if (answer?.status === 400) return;
        if (answer?.status === 200) {
          offset = answer.receivedBytes;
          failures = 0;
          continue;
        }
        failures += 1;
        onDelayed();
        await sleep(Math.min(MAX_WAIT_MS, 1_000 * 2 ** (failures - 1)));
      }
      if (clip) await remove(clip.id);
    },
  };
}
