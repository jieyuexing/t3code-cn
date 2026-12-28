// fork：会话实况镜头的界面接口。只在会话停留在屏幕上时工作，离开会话、退后台或锁屏即停止。
import { useIsFocused } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { Camera } from "expo-camera";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { use, useEffect, useSyncExternalStore } from "react";

import { uuidv4 } from "../../lib/uuid";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useWorkspaceTabsSelector } from "../layout/workspace/WorkspaceTabsContext";
import { cameraLease, microphoneLease } from "./captureLease.cn";
import { createLiveCamera, type CameraFacing } from "./liveCameraSession.cn";
import { createLiveCameraUplink } from "./liveCameraUplink.cn";
import { nativeLiveCamera } from "./nativeLiveCamera.cn";

const KEEP_AWAKE_TAG = "live-camera";
const MIN_SIZE_RESERVE_BYTES = 1024 * 1024;

/** 录制器只按写入的音画计数，文件尾的元数据另占几百 KB，所以除比例外还要留够固定余量。 */
const recordingLimit = (maxVideoBytes: number) =>
  Math.floor(maxVideoBytes - Math.max(maxVideoBytes * 0.05, MIN_SIZE_RESERVE_BYTES));

const liveCamera = createLiveCamera({
  device: nativeLiveCamera,
  requestCameraPermission: async () => (await Camera.requestCameraPermissionsAsync()).granted,
  requestMicrophonePermission: async () =>
    (await Camera.requestMicrophonePermissionsAsync()).granted,
  acquireCamera: cameraLease.acquire,
  acquireMicrophone: microphoneLease.acquire,
  keepAwake: () => {
    const awake = activateKeepAwakeAsync(KEEP_AWAKE_TAG);
    void awake.catch(() => {});
    return () => void awake.then(() => deactivateKeepAwake(KEEP_AWAKE_TAG)).catch(() => {});
  },
  now: Date.now,
});

export function useLiveCamera(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** 当前连接的附件上限；电脑不收视频附件时为 undefined，此时只能看不能录。 */
  readonly maxVideoBytes: number | undefined;
}) {
  const { environmentId, threadId, maxVideoBytes } = input;
  const threadKey = `${environmentId}:${threadId}`;
  const state = useSyncExternalStore(liveCamera.subscribe, liveCamera.get);
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const tab = useWorkspaceTabsSelector((tabs) => tabs.selectedTab);
  const present = useIsFocused() && tabActive && (tab === undefined || tab === "threads");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the camera and microphone must be released when this thread leaves the screen
  useEffect(() => {
    if (!present) return;
    return () => void liveCamera.stop(threadKey);
  }, [present, threadKey]);

  return {
    state,
    clips: state.clips.filter((clip) => clip.threadKey === threadKey),
    start: (facing?: CameraFacing) => {
      if (!present) return Promise.resolve();
      const uplink = createLiveCameraUplink({ environmentId, threadId, sessionId: uuidv4() });
      return liveCamera.start({ threadKey, uplink }, facing);
    },
    stop: () => liveCamera.stop(threadKey),
    switchCamera: liveCamera.switchCamera,
    startRecording: () => liveCamera.startRecording(recordingLimit(maxVideoBytes ?? 0)),
    stopRecording: liveCamera.stopRecording,
    takeClip: liveCamera.takeClip,
  };
}
