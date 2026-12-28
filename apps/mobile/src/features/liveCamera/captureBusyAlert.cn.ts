// fork：实况占着相机或麦克风时，拍照、录像与语音听写在这里得到明确提示。
import { msg, getMessages } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { cameraLease, microphoneLease } from "./captureLease.cn";

/** 占不到相机时弹提示并返回 null，不打开相机。 */
export function captureWithCamera<T>(capture: () => Promise<T>): Promise<T | null> {
  const release = cameraLease.acquire();
  if (!release) {
    void alertCameraBusy();
    return Promise.resolve(null);
  }
  return capture().finally(release);
}

async function alertCameraBusy() {
  const m = await getMessages();
  Dialog.alert(
    m(msg("Camera in use")),
    m(msg("The live camera is using it. Stop the live camera, then try again.")),
  );
}

/** 占不到麦克风时弹提示并抛错，听写随之停在自己的错误状态。 */
export async function acquireDictationMicrophone(): Promise<() => void> {
  const release = microphoneLease.acquire();
  if (release) return release;
  const m = await getMessages();
  Dialog.alert(
    m(msg("Microphone in use")),
    m(msg("The live camera is recording. Stop the recording, then try again.")),
  );
  throw new Error("The live camera is using the microphone.");
}
