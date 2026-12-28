// fork：会话实时摄像头的界面接口。只在会话停留在屏幕上时工作，离开会话、退后台或锁屏即停止。
import { useIsFocused } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { Camera } from "expo-camera";
import { File } from "expo-file-system";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { use, useEffect, useSyncExternalStore } from "react";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { uuidv4 } from "../../lib/uuid";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useWorkspaceTabsSelector } from "../layout/workspace/WorkspaceTabsContext";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { cameraLease, microphoneLease } from "./captureLease.cn";
import { createAgentVideoSender } from "./liveCameraAgentVideo.cn";
import { createLiveCameraClips } from "./liveCameraClips.cn";
import { alertLiveCameraError } from "./liveCameraCopy.cn";
import { liveCameraDrafts } from "./liveCameraDrafts.cn";
import { recordingLimits } from "./liveCameraMetrics.cn";
import { createLiveCamera, type LiveCameraError } from "./liveCameraSession.cn";
import { liveCameraThreadExists } from "./liveCameraThread.cn";
import { createLiveCameraUplink, putAgentVideo } from "./liveCameraUplink.cn";
import { liveCameraRecordings, nativeLiveCamera } from "./nativeLiveCamera.cn";

const KEEP_AWAKE_TAG = "live-camera";

const clips = createLiveCameraClips({
  recordings: liveCameraRecordings,
  drafts: liveCameraDrafts,
  threadExists: liveCameraThreadExists,
  now: Date.now,
});

const agentVideos = createAgentVideoSender({
  chunkBytes: 1024 * 1024,
  read: async (uri, offset, length) => {
    const handle = new File(uri).open();
    try {
      handle.offset = offset;
      return await handle.readBytes(length);
    } finally {
      handle.close();
    }
  },
  put: putAgentVideo,
  remove: liveCameraRecordings.remove,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});

const liveCamera = createLiveCamera({
  device: nativeLiveCamera,
  requestCameraPermission: async () => (await Camera.requestCameraPermissionsAsync()).granted,
  requestMicrophonePermission: async () =>
    (await Camera.requestMicrophonePermissionsAsync()).granted,
  microphoneGranted: async () => (await Camera.getMicrophonePermissionsAsync()).granted,
  acquireCamera: cameraLease.acquire,
  acquireMicrophone: microphoneLease.acquire,
  keepAwake: () => {
    const awake = activateKeepAwakeAsync(KEEP_AWAKE_TAG);
    void awake.catch(() => {});
    return () => void awake.then(() => deactivateKeepAwake(KEEP_AWAKE_TAG)).catch(() => {});
  },
  attachClip: clips.attach,
  sendVideo: agentVideos.send,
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

/** 当前连接的附件上限；电脑不收视频附件时为 0。 */
const maxVideoBytes = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
    .fileAttachments?.maxUploadBytes ?? 0;

/** 只在这个会话停留在屏幕上时调用；离开由 useLiveCamera 负责停。 */
export const openLiveCamera = ({ environmentId, threadId }: LiveCameraThread) =>
  run(
    () =>
      liveCamera.start({
        threadKey: scopedThreadKey(environmentId, threadId),
        uplink: createLiveCameraUplink({ environmentId, threadId, sessionId: uuidv4() }),
        limits: () => recordingLimits(maxVideoBytes(environmentId)),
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
    uploads: state.uploads.filter((upload) => upload.threadKey === threadKey),
  };
}

export const liveCameraActions = {
  stop: (thread: LiveCameraThread) =>
    liveCamera.stop(scopedThreadKey(thread.environmentId, thread.threadId)),
  switchCamera: () => run(liveCamera.switchCamera, ["no-camera"]),
  startRecording: () =>
    run(liveCamera.startRecording, [
      "microphone-permission",
      "microphone-busy",
      "recording-failed",
      "recording-storage-full",
      "recording-unavailable",
      "offline",
    ]),
  stopRecording: () => void liveCamera.stopRecording(),
  retryClips: (thread: LiveCameraThread) =>
    void liveCamera.retryClips(scopedThreadKey(thread.environmentId, thread.threadId)),
  dismissError: liveCamera.dismissError,
};
