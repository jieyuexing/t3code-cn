// fork：把录好的片段交给所属会话的输入框，原件等草稿写进磁盘才删。只看片段自己的会话，不管屏幕上是哪个。
import type { AttachmentAddition } from "@t3tools/client-runtime/state/attachments";

import { startComposerDraftOperation } from "../../state/composerDraftOperations";
import type { LiveCameraClip } from "./liveCameraSession.cn";

/** 和电脑上的抽帧录制留得一样久。 */
const ORPHAN_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

/** 录像原件，在 App 的持久目录里。 */
export interface LiveCameraRecordings {
  /** 已录完的；录到一半进程就没了的打不开，不在其中。 */
  list(): Promise<ReadonlyArray<LiveCameraClip>>;
  remove(id: string): Promise<void>;
}

/** 输入框草稿。附件的 id 就是片段的 id。 */
export interface LiveCameraDrafts<Attachment> {
  loaded(): Promise<void>;
  /** 片段在哪个草稿里都算；用户可能已把它移到别处。 */
  holds(clipId: string): boolean;
  /** 复制成附件；这个会话的附件已满时返回 null。 */
  copy(clip: LiveCameraClip): Promise<Attachment | null>;
  discardCopy(attachment: Attachment): Promise<void>;
  /** 放不下时返回 false，并自己清掉复制的那份。 */
  insert(draftKey: string, attachment: Attachment, addition: AttachmentAddition): boolean;
  /** 写进磁盘；写不进去时抛错。 */
  save(): Promise<void>;
}

export function createLiveCameraClips<Attachment>(dependencies: {
  readonly recordings: LiveCameraRecordings;
  readonly drafts: LiveCameraDrafts<Attachment>;
  /** 问不到时返回 null。 */
  threadExists(threadKey: string): Promise<boolean | null>;
  now(): number;
}) {
  const { recordings, drafts, threadExists } = dependencies;

  const addToDraft = async (clip: LiveCameraClip): Promise<boolean> => {
    const operation = startComposerDraftOperation(clip.threadKey);
    operation.startAttachmentImport();
    try {
      const attachment = await drafts.copy(clip);
      if (attachment === null) return false;
      // 复制期间会话可能在手机或别的设备上被删掉，不能再把草稿建回来。
      const exists = await threadExists(clip.threadKey);
      if (operation.signal.aborted || !exists) {
        await drafts.discardCopy(attachment);
        return false;
      }
      // 草稿会把同名同大小的文件当成重复的丢掉，看到它真在里面才算放好。
      return (
        drafts.insert(operation.draftKey(), attachment, operation.addition) && drafts.holds(clip.id)
      );
    } finally {
      operation.finish();
    }
  };

  /** 先存草稿再删原件，中途被杀时下次启动还找得到。 */
  const settle = async (clipId: string) => {
    await drafts.save();
    await recordings.remove(clipId);
  };

  const removeOrphan = async (clip: LiveCameraClip) => {
    if (dependencies.now() - clip.startedAt <= ORPHAN_RETENTION_MS) return;
    if ((await threadExists(clip.threadKey)) === false) await recordings.remove(clip.id);
  };

  return {
    /** 没放进去返回 false，草稿没存上则抛错；两种情况原件都留着，可以再试。 */
    attach: async (clip: LiveCameraClip): Promise<boolean> => {
      await drafts.loaded();
      if (!drafts.holds(clip.id) && !(await addToDraft(clip))) return false;
      await settle(clip.id);
      return true;
    },
    /** 上次运行留下、还没放进输入框或没传完的片段。 */
    leftover: async (): Promise<ReadonlyArray<LiveCameraClip>> => {
      const clips = await recordings.list();
      if (clips.length === 0) return clips;
      await drafts.loaded();
      const waiting = clips.filter((clip) => !drafts.holds(clip.id));
      for (const clip of clips) {
        // Agent 录的不进草稿，传到电脑后才删。
        if (clip.agentRecordingId !== undefined) continue;
        void (waiting.includes(clip) ? removeOrphan(clip) : settle(clip.id)).catch(() => {});
      }
      return waiting;
    },
  };
}
