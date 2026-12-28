// fork：把录好的片段放进所属会话的输入框，走现有的视频附件流程。只看片段自己的会话，不管屏幕上是哪个。
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts/chatAttachment";

import { getMessages, msg } from "gt-react-native";

import { createComposerFileAttachment, removeTemporaryCapture } from "../../lib/composerImages";
import { startComposerDraftOperation } from "../../state/composerDraftOperations";
import {
  appendComposerDraftAttachments,
  captureComposerDraftInsertion,
  getComposerDraftSnapshot,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { recordingStamp } from "./liveCameraMetrics.cn";
import type { LiveCameraClip } from "./liveCameraSession.cn";

/** 附件已满时返回 false，片段文件留着；放好后删掉缓存里的原件。 */
export async function attachLiveCameraClip(clip: LiveCameraClip): Promise<boolean> {
  const m = await getMessages();
  await waitForComposerDraftsLoaded();
  const operation = startComposerDraftOperation(clip.threadKey);
  operation.startAttachmentImport();
  try {
    const { attachments } = getComposerDraftSnapshot(clip.threadKey);
    if (attachments.length >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS) return false;
    const attachment = await createComposerFileAttachment({
      uri: clip.uri,
      name: `${m(msg({ context: "start of the file name of a live camera recording" })`Live`)}-${recordingStamp(clip.startedAt)}.mp4`,
      mimeType: "video/mp4",
      sizeBytes: clip.sizeBytes,
      // 录制时已按这台电脑的附件上限封顶。
      maxBytes: clip.sizeBytes,
    });
    const draftKey = operation.draftKey();
    const { text, end } = captureComposerDraftInsertion(draftKey);
    const rejected = appendComposerDraftAttachments(draftKey, [attachment], {
      appendReference: true,
      addition: operation.addition,
      // 片段自己跑进来，不能替换用户正选中的文字。
      insertion: { text, start: end, end },
    });
    if (rejected > 0) return false;
    await removeTemporaryCapture(clip.uri);
    return true;
  } finally {
    operation.finish();
  }
}
