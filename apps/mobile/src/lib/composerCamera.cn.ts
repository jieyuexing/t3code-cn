import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts";
import { msg } from "gt-react-native";
import { m } from "../i18n/messages";
import { estimateBase64ByteSize } from "./base64";
import { renderPhoto } from "./composerImageFit";
import {
  ownedComposerImageAttachment,
  persistComposerAttachmentFile,
  type DraftComposerAttachment,
} from "./composerImages";
import { beginForegroundHandoff } from "./foreground-handoff";

export interface ComposerPhotoResult {
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  readonly error: string | null;
  readonly permissionDenied?: boolean;
}

let cameraHandoffActive = false;

function isCameraUnavailableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /simulator|is not available|unavailable|resolve (?:the )?(?:camera )?activity|no camera/i.test(
    message,
  );
}

async function isIosSimulator(): Promise<boolean> {
  try {
    const device = await import("expo-device");
    return device.isDevice === false && (device.osName === "iOS" || device.osName === "iPadOS");
  } catch {
    return false;
  }
}

async function deleteTemporaryFile(uri: string): Promise<void> {
  if (!uri.startsWith("file:")) return;
  try {
    const { File } = await import("expo-file-system");
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch (error) {
    console.warn("Failed to remove temporary composer photo", uri, error);
  }
}

type CameraLaunch =
  | {
      readonly kind: "launched";
      readonly uri: string | undefined;
      readonly fileName: string | null | undefined;
    }
  | { readonly kind: "stopped"; readonly result: ComposerPhotoResult };

async function launchCamera(): Promise<CameraLaunch> {
  const stop = (result: ComposerPhotoResult): CameraLaunch => ({ kind: "stopped", result });
  const unavailable = () =>
    stop({ attachments: [], error: m(msg("Camera is unavailable on this device.")) });
  const couldNotOpen = () => stop({ attachments: [], error: m(msg("Could not open the camera.")) });
  // expo-image-picker opens UIImagePickerController with the camera source without checking the iOS Simulator has one.
  if (await isIosSimulator()) return unavailable();

  let imagePicker: typeof import("expo-image-picker");
  try {
    imagePicker = await import("expo-image-picker");
  } catch {
    return unavailable();
  }

  const denied = () => stop({ attachments: [], error: null, permissionDenied: true });
  try {
    const current = await imagePicker.getCameraPermissionsAsync();
    if (!current.granted) {
      if (!current.canAskAgain) return denied();
      const requested = await imagePicker.requestCameraPermissionsAsync();
      if (!requested.granted) return denied();
    }
  } catch {
    return couldNotOpen();
  }

  try {
    const result = await imagePicker.launchCameraAsync({
      mediaTypes: ["images"],
      base64: false,
      quality: 1,
    });
    const asset = result.canceled ? undefined : result.assets?.[0];
    return { kind: "launched", uri: asset?.uri, fileName: asset?.fileName };
  } catch (error) {
    return isCameraUnavailableError(error) ? unavailable() : couldNotOpen();
  }
}

export async function takeComposerPhoto(input: {
  readonly existingCount: number;
  readonly acceptSelection?: () => boolean;
}): Promise<ComposerPhotoResult> {
  if (PROVIDER_SEND_TURN_MAX_ATTACHMENTS - input.existingCount <= 0) {
    return {
      attachments: [],
      error: m(
        msg`You can attach up to ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} attachments per message.`,
      ),
    };
  }
  if (cameraHandoffActive) return { attachments: [], error: null };

  cameraHandoffActive = true;
  // Android permission prompts and the camera intent both report background; hold the handoff across them.
  const endHandoff = beginForegroundHandoff();
  let launch: CameraLaunch;
  try {
    launch = await launchCamera();
  } finally {
    endHandoff();
    cameraHandoffActive = false;
  }
  if (launch.kind === "stopped") return launch.result;

  const { uri } = launch;
  if (uri === undefined) return { attachments: [], error: null };
  const temporaryUris = [uri];
  try {
    if (input.acceptSelection?.() === false) return { attachments: [], error: null };

    const rawName = launch.fileName?.trim() || "photo.jpg";
    const name = /\.jpe?g$/i.test(rawName) ? rawName : `${rawName.replace(/\.[^.]+$/, "")}.jpg`;
    let rendered: { base64: string; uri: string };
    try {
      rendered = await renderPhoto(uri);
      temporaryUris.push(rendered.uri);
    } catch {
      return { attachments: [], error: m(msg`Could not read '${{ name }}'.`) };
    }

    const sizeBytes = estimateBase64ByteSize(rendered.base64);
    if (sizeBytes <= 0) {
      return { attachments: [], error: m(msg`Could not read '${{ name }}'.`) };
    }
    if (sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
      return { attachments: [], error: m(msg`'${{ name }}' exceeds the 10 MB attachment limit.`) };
    }

    try {
      const fileUri = await persistComposerAttachmentFile(
        rendered.uri,
        name,
        PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
      );
      return {
        attachments: [
          await ownedComposerImageAttachment({ fileUri, name, mimeType: "image/jpeg" }),
        ],
        error: null,
      };
    } catch (cause) {
      return {
        attachments: [],
        error: errorDisplayMessage(cause, m) ?? m(msg`Could not read '${{ name }}'.`),
      };
    }
  } finally {
    await Promise.all(temporaryUris.map(deleteTemporaryFile));
  }
}
