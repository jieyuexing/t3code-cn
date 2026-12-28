// fork：录像片段进输入框，走 App 现有的视频附件和草稿。
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts/chatAttachment";
import { getMessages, msg } from "gt-react-native";

import {
  createComposerFileAttachment,
  type DraftComposerFileAttachment,
  removePersistedComposerAttachmentFile,
} from "../../lib/composerImages";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  appendComposerDraftAttachments,
  captureComposerDraftInsertion,
  composerDraftsAtom,
  flushComposerDrafts,
  getComposerDraftSnapshot,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import type { LiveCameraDrafts } from "./liveCameraClips.cn";
import { recordingStamp } from "./liveCameraMetrics.cn";

export const liveCameraDrafts: LiveCameraDrafts<DraftComposerFileAttachment> = {
  loaded: waitForComposerDraftsLoaded,
  holds: (clipId) =>
    Object.values(appAtomRegistry.get(composerDraftsAtom)).some((draft) =>
      draft.attachments.some((attachment) => attachment.id === clipId),
    ),
  copy: async (clip) => {
    const { attachments } = getComposerDraftSnapshot(clip.threadKey);
    if (attachments.length >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS) return null;
    const m = await getMessages();
    const attachment = await createComposerFileAttachment({
      uri: clip.uri,
      name: `${m(msg({ context: "start of the file name of a live camera recording" })`Live`)}-${recordingStamp(clip.startedAt)}.mp4`,
      mimeType: "video/mp4",
      sizeBytes: clip.sizeBytes,
      // 录制时已按这台电脑的附件上限封顶。
      maxBytes: clip.sizeBytes,
    });
    return { ...attachment, id: clip.id };
  },
  discardCopy: ({ fileUri }) => removePersistedComposerAttachmentFile(fileUri),
  insert: (draftKey, attachment, addition) => {
    const { text, end } = captureComposerDraftInsertion(draftKey);
    const rejected = appendComposerDraftAttachments(draftKey, [attachment], {
      appendReference: true,
      addition,
      // 片段自己跑进来，不能替换用户正选中的文字。
      insertion: { text, start: end, end },
    });
    return rejected === 0;
  },
  save: flushComposerDrafts,
};
