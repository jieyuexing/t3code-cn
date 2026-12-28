// fork：安卓原生采集模块 modules/t3-live-camera-cn 的入口；其他平台没有这个模块，取到 null。
import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ViewProps } from "react-native";

import type { LiveCameraRecordings } from "./liveCameraClips.cn";
import type {
  CameraFacing,
  LensControls,
  LiveCameraClip,
  LiveCameraDevice,
  NativeRecordingResult,
} from "./liveCameraSession.cn";

interface NativeLiveCameraModule extends Pick<
  LiveCameraDevice,
  "stop" | "captureFrame" | "startRecording" | "stopRecording" | "setZoom" | "setTorch"
> {
  start(facing: CameraFacing): Promise<void>;
  controls(): Promise<LensControls>;
  listRecordings(): Promise<ReadonlyArray<LiveCameraClip>>;
  removeRecording(id: string): Promise<void>;
  addListener(name: "onInterrupted", listener: (event: { reason: string }) => void): unknown;
  addListener(
    name: "onRecordingFinished",
    listener: (event: NativeRecordingResult) => void,
  ): unknown;
}

const native = requireOptionalNativeModule<NativeLiveCameraModule>("T3LiveCamera");

export const nativeLiveCamera: LiveCameraDevice | null = native && {
  start: (facing) => native.start(facing),
  stop: () => native.stop(),
  captureFrame: () => native.captureFrame(),
  startRecording: (threadKey, maxBytes, maxMillis, height, agentRecordingId) =>
    native.startRecording(threadKey, maxBytes, maxMillis, height, agentRecordingId),
  stopRecording: () => native.stopRecording(),
  controls: () => native.controls(),
  setZoom: (zoom) => native.setZoom(zoom),
  setTorch: (on) => native.setTorch(on),
  onInterrupted: (listener) => {
    native.addListener("onInterrupted", (event) => listener(event.reason));
  },
  onRecordingFinished: (listener) => {
    native.addListener("onRecordingFinished", listener);
  },
};

export const liveCameraRecordings: LiveCameraRecordings = {
  list: async () => (native ? native.listRecordings() : []),
  remove: async (id) => native?.removeRecording(id),
};

/** 取景画面。只负责显示，不挂也能采帧和录制；要显示就在开录前挂好。 */
export const LiveCameraPreview = native && requireNativeView<ViewProps>("T3LiveCamera");
