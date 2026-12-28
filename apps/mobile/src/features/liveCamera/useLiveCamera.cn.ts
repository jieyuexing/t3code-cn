// fork：会话实况镜头的界面接口。只在会话停留在屏幕上时工作，离开会话、退后台或锁屏即停止。
import { useIsFocused } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { Camera } from "expo-camera";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { use, useEffect, useSyncExternalStore } from "react";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { uuidv4 } from "../../lib/uuid";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useWorkspaceTabsSelector } from "../layout/workspace/WorkspaceTabsContext";
import { cameraLease, microphoneLease } from "./captureLease.cn";
import { createLiveCameraClips } from "./liveCameraClips.cn";
import { alertLiveCameraError } from "./liveCameraCopy.cn";
import { liveCameraDrafts } from "./liveCameraDrafts.cn";
import { recordingLimits } from "./liveCameraMetrics.cn";
import { createLiveCamera, type LiveCameraError } from "./liveCameraSession.cn";
import { liveCameraThreadExists } from "./liveCameraThread.cn";
import { createLiveCameraUplink } from "./liveCameraUplink.cn";
import { liveCameraRecordings, nativeLiveCamera } from "./nativeLiveCamera.cn";

const KEEP_AWAKE_TAG = "live-camera";

const clips = createLiveCameraClips({
  recordings: liveCameraRecordings,
  drafts: liveCameraDrafts,
  threadExists: liveCameraThreadExists,
  now: Date.now,
});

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
  attachClip: clips.attach,
  leftoverClips: clips.leftover,
  now: Date.now,
});

void liveCamera.recoverClips().catch((error) => {
  console.warn("[live-camera] could not recover recordings", error);
});

export const liveCameraSupported = nativeLiveCamera !== null;

interface LiveCameraThread {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/** 做完用户点的这一步；没做成就弹出原因，不再留在会话里。 */
async function run(action: () => Promise<void>, expected: ReadonlyArray<LiveCameraError>) {
  await action();
  const { error } = liveCamera.get();
  if (error === null || !expected.includes(error)) return;
  liveCamera.dismissError();
  await alertLiveCameraError(error);
}

/** 只在这个会话停留在屏幕上时调用；离开由 useLiveCamera 负责停。 */
export const openLiveCamera = ({ environmentId, threadId }: LiveCameraThread) =>
  run(
    () =>
      liveCamera.start({
        threadKey: scopedThreadKey(environmentId, threadId),
        uplink: createLiveCameraUplink({ environmentId, threadId, sessionId: uuidv4() }),
      }),
    ["unsupported", "camera-permission", "camera-busy", "camera-failed", "no-camera"],
  );

export function useLiveCamera({ environmentId, threadId }: LiveCameraThread) {
  const threadKey = scopedThreadKey(environmentId, threadId);
  const state = useSyncExternalStore(liveCamera.subscribe, liveCamera.get);
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const tab = useWorkspaceTabsSelector((tabs) => tabs.selectedTab);
  const present = useIsFocused() && tabActive && (tab === undefined || tab === "threads");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the camera and microphone must be released when this thread leaves the screen
  useEffect(() => {
    if (!present) return;
    return () => void liveCamera.stop(threadKey, "background");
  }, [present, threadKey]);

  return {
    /** 实况或它留下的说明不属于这个会话时为 null。 */
    state: state.threadKey === threadKey ? state : null,
    clips: state.clips.filter((clip) => clip.threadKey === threadKey),
  };
}

export const liveCameraActions = {
  stop: (thread: LiveCameraThread) =>
    liveCamera.stop(scopedThreadKey(thread.environmentId, thread.threadId)),
  switchCamera: () => run(liveCamera.switchCamera, ["no-camera"]),
  /** `maxVideoBytes` 是当前连接的附件上限；电脑不收视频附件时为 undefined。 */
  startRecording: (maxVideoBytes: number | undefined) =>
    run(
      () => liveCamera.startRecording(recordingLimits(maxVideoBytes ?? 0)),
      [
        "microphone-permission",
        "microphone-busy",
        "recording-failed",
        "recording-storage-full",
        "recording-unavailable",
        "offline",
      ],
    ),
  stopRecording: () => void liveCamera.stopRecording(),
  retryClips: (thread: LiveCameraThread) =>
    void liveCamera.retryClips(scopedThreadKey(thread.environmentId, thread.threadId)),
  dismissError: liveCamera.dismissError,
};
