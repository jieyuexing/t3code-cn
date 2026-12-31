import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import type { M } from "gt-react-native";

import { selectIncomingShareAttachments } from "../features/sharing/incoming-share-model";
import { composerDraftEnvironmentId } from "../lib/composerAttachmentUploadQueue";
import type { DraftComposerAttachment } from "../lib/composerImages";
import { appAtomRegistry } from "./atom-registry";
import { environmentServerConfigsAtom } from "./server";
import { getComposerDraftSnapshot } from "./use-composer-drafts";

/**
 * Keeps the attachments the draft's current server takes. Choosing another project changes that
 * server under the same key, so what a picker checked when it opened may no longer hold.
 */
export function selectDraftServerAttachments(
  draftKey: string,
  attachments: ReadonlyArray<DraftComposerAttachment>,
  m: M,
) {
  const configs = appAtomRegistry.get(environmentServerConfigsAtom);
  const environmentId = composerDraftEnvironmentId(
    draftKey,
    configs.keys(),
    [],
    getComposerDraftSnapshot(draftKey),
  );
  const config = environmentId === null ? null : configs.get(environmentId);
  return selectIncomingShareAttachments(
    {
      attachments,
      maxFileAttachmentBytes: config
        ? (config.environment.capabilities.fileAttachments?.maxUploadBytes ?? null)
        : PROVIDER_SEND_TURN_MAX_FILE_BYTES,
    },
    m,
  );
}
