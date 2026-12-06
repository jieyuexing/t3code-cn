import { msg } from "gt-react-native";
import { Linking } from "react-native";
import * as Dialog from "../components/ui/Dialog";
import { m } from "../i18n/messages";
import { takeComposerPhoto } from "../lib/composerCamera.cn";
import type { DraftComposerAttachment } from "../lib/composerImages";
import {
  captureComposerDraftInsertion,
  countComposerDraftAttachmentsAfterSelection,
  type ComposerDraftInsertion,
} from "./use-composer-drafts";

export function createTakeDraftPhoto(input: {
  readonly draftKey: string | null;
  readonly locked?: boolean | undefined;
  readonly withDraftOperation: (
    key: string,
    work: (signal: AbortSignal) => Promise<void>,
  ) => Promise<void>;
  readonly append: (
    key: string,
    signal: AbortSignal,
    attachments: ReadonlyArray<DraftComposerAttachment>,
    insertion: ComposerDraftInsertion,
  ) => Promise<number>;
  readonly report: (title: string, error: string | null | undefined, rejected: number) => void;
}): () => Promise<void> {
  return async () => {
    const key = input.draftKey;
    if (!key || input.locked) return;
    const insertion = captureComposerDraftInsertion(key);
    await input.withDraftOperation(key, async (signal) => {
      const result = await takeComposerPhoto({
        existingCount: countComposerDraftAttachmentsAfterSelection(key, insertion),
        acceptSelection: () => !signal.aborted,
      });
      const rejected = await input.append(key, signal, result.attachments, insertion);
      if (signal.aborted) return;
      if (result.permissionDenied) {
        Dialog.alert(
          m(msg("Camera access needed")),
          m(msg("Camera access was denied for this app. Open Settings to enable it.")),
          [
            { text: m(msg("Cancel")), style: "cancel" },
            { text: m(msg("Open Settings")), onPress: () => void Linking.openSettings() },
          ],
        );
        return;
      }
      input.report(m(msg("Could not take photo")), result.error, rejected);
    });
  };
}
