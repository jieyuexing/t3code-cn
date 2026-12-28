// fork：实况镜头各错误码的说明文字。
import { getMessages, msg } from "gt-react-native";
import { Linking } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import type { LiveCameraError } from "./liveCameraSession.cn";

export const LIVE_CAMERA_ERRORS: Record<LiveCameraError, string> = {
  unsupported: msg("This phone cannot use the live camera."),
  "camera-permission": msg("Camera access was denied for this app. Open Settings to enable it."),
  "microphone-permission": msg(
    "Microphone access was denied, so recording cannot start. Open Settings to enable it.",
  ),
  "camera-busy": msg("Something else is using the camera. Close it, then try again."),
  "microphone-busy": msg("Something else is using the microphone. Stop it, then try again."),
  "camera-failed": msg("The camera stopped working. Open the live camera again."),
  "no-camera": msg("This phone has no camera on the other side."),
  "recording-failed": msg("The recording failed. Try again."),
  "recording-unavailable": msg(
    "This computer does not accept video attachments, so there is nowhere to put a recording.",
  ),
  "recording-interrupted": msg(
    "The connection dropped, so recording stopped. The part already recorded goes to the message box.",
  ),
  offline: msg("The computer has not received the picture yet. Record once the agent can see it."),
  forbidden: msg("This phone is not allowed to send files to the computer."),
  superseded: msg("The live camera was opened for this chat on another device."),
  background: msg("The live camera closes when you leave the chat or the app."),
};

/** 用户刚点的操作没做成时弹出来；镜头自己断掉的原因写在会话里，不弹。 */
export async function alertLiveCameraError(error: LiveCameraError) {
  const m = await getMessages();
  const needsSettings = error === "camera-permission" || error === "microphone-permission";
  Dialog.alert(
    m(msg("Live camera")),
    m(LIVE_CAMERA_ERRORS[error]),
    needsSettings
      ? [
          { text: m(msg("Cancel")), style: "cancel" },
          { text: m(msg("Open Settings")), onPress: () => void Linking.openSettings() },
        ]
      : undefined,
  );
}
