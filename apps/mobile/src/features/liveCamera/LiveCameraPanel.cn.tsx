// fork：会话实时摄像头的画面与按钮，固定在会话标题下面；关掉后只在需要说明时留一条提示。
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { type LayoutChangeEvent, Pressable, StyleSheet, View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";

import { AppText } from "../../components/ui/AppText";
import { Notice } from "../../components/ui/Notice";
import { cn } from "../../lib/cn";
import { useVisibleSecondClock } from "../threads/use-visible-second-clock";
import { LIVE_CAMERA_ERRORS } from "./liveCameraCopy.cn";
import { liveCameraPictureHeight, recordingClock } from "./liveCameraMetrics.cn";
import type { LiveCameraState } from "./liveCameraSession.cn";
import { LiveCameraPreview } from "./nativeLiveCamera.cn";
import { liveCameraActions, openLiveCamera, useLiveCamera } from "./useLiveCamera.cn";

const SIDE_MARGIN = 12;
const GAP = 8;

export function LiveCameraPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly width: number;
  readonly height: number;
  readonly composerHeight: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const thread = { environmentId: props.environmentId, threadId: props.threadId };
  const { state, clips, uploads } = useLiveCamera(thread);
  const keyboardHeight = useKeyboardState((keyboard) => (keyboard.isVisible ? keyboard.height : 0));
  const [chromeHeight, setChromeHeight] = useState(0);
  const measureChrome = (event: LayoutChangeEvent) =>
    setChromeHeight(Math.round(event.nativeEvent.layout.height));

  const on = state !== null && state.phase !== "idle";
  const error = state?.error ?? null;
  const unattached = clips.some((clip) => clip.attachFailed);
  const delayed = uploads.some((upload) => upload.delayed);
  if (!on && error === null && !unattached && !delayed) return null;

  const width = props.width - SIDE_MARGIN * 2;
  return (
    <View className="bg-thread-canvas" style={{ paddingHorizontal: SIDE_MARGIN, paddingTop: GAP }}>
      {on && LiveCameraPreview ? (
        <View
          className="overflow-hidden rounded-xl bg-black"
          style={{
            height: liveCameraPictureHeight({ ...props, width, keyboardHeight, chromeHeight }),
          }}
        >
          <LiveCameraPreview style={StyleSheet.absoluteFill} />
          <LiveCameraStatus state={state} />
        </View>
      ) : null}
      <View onLayout={measureChrome} style={{ paddingVertical: GAP, gap: GAP }}>
        {on ? <LiveCameraControls {...props} state={state} /> : null}
        {error !== null ? (
          <LiveCameraNote
            message={m(LIVE_CAMERA_ERRORS[error])}
            onDismiss={liveCameraActions.dismissError}
            action={
              on ? null : (
                <PanelButton
                  label={gt`Open live camera again`}
                  onPress={() => void openLiveCamera(thread)}
                />
              )
            }
          />
        ) : null}
        {unattached ? (
          <LiveCameraNote
            message={gt`A recording is not saved in the message box yet. If attachments or phone storage are full, make room, then retry.`}
            action={
              <PanelButton label={gt`Retry`} onPress={() => liveCameraActions.retryClips(thread)} />
            }
          />
        ) : null}
        {delayed ? (
          <LiveCameraNote
            message={gt`A video the agent recorded has not fully reached the computer. It keeps trying while T3 Code is open.`}
            action={null}
          />
        ) : null}
      </View>
    </View>
  );
}

function LiveCameraStatus({ state }: { readonly state: LiveCameraState }) {
  const gt = useGT();
  const startedAt = state.recordingStartedAt;
  const seconds = useVisibleSecondClock(startedAt !== null, (now) =>
    startedAt === null
      ? 0
      : Math.min(state.recordingMaxSeconds, Math.max(0, Math.round((now - startedAt) / 1_000))),
  );
  const time = `${recordingClock(seconds)} / ${recordingClock(state.recordingMaxSeconds)}`;
  const recording = state.recording === "recording";
  const text = recording
    ? state.agentRecording
      ? state.uplink !== "online"
        ? gt`The agent is recording ${{ time }}, connection lost`
        : state.framesPaused
          ? gt`The agent is recording ${{ time }}, but cannot see for now`
          : gt`The agent is recording ${{ time }}`
      : state.uplink !== "online"
        ? gt`Recording ${{ time }}, connection lost`
        : state.framesPaused
          ? gt`Recording ${{ time }}, the agent cannot see for now`
          : gt`Recording ${{ time }}`
    : state.phase === "starting"
      ? gt`Opening the camera…`
      : state.recording === "stopping"
        ? gt`Saving the recording…`
        : state.uplink === "online"
          ? gt`The agent can see and control this camera`
          : state.uplink === "connecting"
            ? gt`Connecting, the agent cannot see yet`
            : gt`Connection lost, the agent cannot see`;
  return (
    <View
      // 每秒变的用时不念，状态变化才念。
      accessibilityLiveRegion={recording ? "none" : "polite"}
      pointerEvents="none"
      className="absolute left-2 top-2 rounded-md bg-black/70 px-2 py-[3px]"
      style={{ maxWidth: "92%" }}
    >
      {/* 中英文混排比单种文字高，默认行高会裁掉字母下缘。 */}
      <AppText className="text-2xs leading-[18px] text-white">{text}</AppText>
    </View>
  );
}

function LiveCameraControls(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly state: LiveCameraState;
}) {
  const gt = useGT();
  const { phase, recording } = props.state;
  const ready = phase === "live" && recording === "idle";
  return (
    <View className="flex-row" style={{ gap: GAP }}>
      <PanelButton
        label={gt({ context: "switch between the front and back camera" })`Flip`}
        disabled={!ready}
        onPress={() => void liveCameraActions.switchCamera()}
      />
      {recording === "recording" || recording === "stopping" ? (
        <PanelButton
          label={gt`Stop recording`}
          tone="danger"
          disabled={recording === "stopping"}
          onPress={liveCameraActions.stopRecording}
        />
      ) : (
        <PanelButton
          label={gt({ context: "verb, start recording video" })`Record`}
          disabled={!ready}
          onPress={() => void liveCameraActions.startRecording()}
        />
      )}
      <PanelButton
        label={gt({ context: "verb, turn off the live camera" })`Close`}
        onPress={() => void liveCameraActions.stop(props)}
      />
    </View>
  );
}

function LiveCameraNote(props: {
  readonly message: string;
  readonly action: ReactNode;
  readonly onDismiss?: () => void;
}) {
  return (
    <View style={{ gap: GAP }}>
      <Notice
        message={props.message}
        {...(props.onDismiss ? { onDismiss: props.onDismiss } : {})}
      />
      {props.action ? <View className="flex-row">{props.action}</View> : null}
    </View>
  );
}

/** 三个按钮要等宽，文字长的语言缩小字号而不换行。 */
function PanelButton(props: {
  readonly label: string;
  readonly tone?: "danger";
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: props.disabled === true }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={cn(
        "min-h-[48px] flex-1 basis-0 items-center justify-center rounded-xl border px-1.5 active:opacity-70 disabled:opacity-50",
        props.tone === "danger" ? "border-danger-border bg-danger" : "border-border bg-secondary",
      )}
    >
      <AppText
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.7}
        className={cn(
          "text-sm font-t3-medium",
          props.tone === "danger" ? "text-danger-foreground" : "text-secondary-foreground",
        )}
      >
        {props.label}
      </AppText>
    </Pressable>
  );
}
