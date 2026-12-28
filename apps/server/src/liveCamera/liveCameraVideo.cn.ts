// oxlint-disable effecttsgo/node-builtin-import -- 分块续写要按现有长度追加并落盘，Effect FileSystem 没有对应接口。
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

/** Agent 发起的录像在这一段录制目录里的三个文件：说明、收到一半的、收完的。 */
const NOTE_FILE = "agent-video.json";
const PART_FILE = "recording.mp4.part";
const VIDEO_FILE = "recording.mp4";

/** 手机说明这段录像和预期不一样的地方；`recording-failed` 表示没有文件。 */
export const VIDEO_PROBLEMS = [
  "recording-failed",
  "recording-storage-full",
  "recording-size-limit",
  "recording-silent",
] as const;
export type VideoProblem = (typeof VIDEO_PROBLEMS)[number];

export interface AgentVideo {
  readonly status: "uploading" | "ready" | "failed";
  /** 收完才有。 */
  readonly path: string | null;
  readonly receivedBytes: number;
  readonly problem: VideoProblem | null;
}

export interface VideoChunk {
  readonly offset: number;
  readonly totalBytes: number;
  readonly problem: VideoProblem | null;
  readonly bytes: Uint8Array;
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

const sizeOf = async (file: string): Promise<number | null> => {
  try {
    return (await NodeFSP.stat(file)).size;
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
};

/** 写完整了才换上，中途断电或磁盘写满时旧的说明还在。 */
export const markAgentVideo = async (directory: string, problem: VideoProblem | null) => {
  const file = NodePath.join(directory, NOTE_FILE);
  await NodeFSP.writeFile(`${file}.part`, JSON.stringify({ problem }), { flush: true });
  await NodeFSP.rename(`${file}.part`, file);
};

/** 没有说明返回 undefined；说明坏了返回 `unreadable`，重传时按手机说的重写。 */
const readProblem = async (
  directory: string,
): Promise<VideoProblem | "unreadable" | null | undefined> => {
  let text: string;
  try {
    text = await NodeFSP.readFile(NodePath.join(directory, NOTE_FILE), "utf8");
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
  try {
    const note = JSON.parse(text);
    return VIDEO_PROBLEMS.find((problem) => problem === note.problem) ?? null;
  } catch {
    return "unreadable";
  }
};

/** 这一段不是 Agent 录的返回 null：用户自己录的视频走输入框附件，不在这里。 */
export const readAgentVideo = async (directory: string): Promise<AgentVideo | null> => {
  const noted = await readProblem(directory);
  if (noted === undefined) return null;
  const problem = noted === "unreadable" ? null : noted;
  if (problem === "recording-failed") {
    return { status: "failed", path: null, receivedBytes: 0, problem };
  }
  const video = NodePath.join(directory, VIDEO_FILE);
  const size = await sizeOf(video);
  if (size !== null) return { status: "ready", path: video, receivedBytes: size, problem };
  const receivedBytes = (await sizeOf(NodePath.join(directory, PART_FILE))) ?? 0;
  return { status: "uploading", path: null, receivedBytes, problem };
};

/**
 * 接着已收到的部分往下写，收全了才改成正式文件名。`offset` 对不上时什么都不写，
 * 手机按返回的 `receivedBytes` 从断开处接着传；重复送来的旧块因此不会写两遍。
 */
export const saveVideoChunk = async (
  directory: string,
  chunk: VideoChunk,
): Promise<{ readonly receivedBytes: number; readonly complete: boolean }> => {
  await NodeFSP.mkdir(directory, { recursive: true });
  if ((await readProblem(directory)) !== chunk.problem) {
    await markAgentVideo(directory, chunk.problem);
  }
  if (chunk.problem === "recording-failed") return { receivedBytes: 0, complete: true };
  const { offset, totalBytes, bytes } = chunk;
  const video = NodePath.join(directory, VIDEO_FILE);
  if ((await sizeOf(video)) === totalBytes) return { receivedBytes: totalBytes, complete: true };
  const part = NodePath.join(directory, PART_FILE);
  const received = (await sizeOf(part)) ?? 0;
  if (received !== offset) return { receivedBytes: received, complete: false };
  const file = await NodeFSP.open(part, "a");
  try {
    await file.appendFile(bytes);
    if (offset + bytes.byteLength === totalBytes) await file.sync();
  } finally {
    await file.close();
  }
  if (offset + bytes.byteLength < totalBytes) {
    return { receivedBytes: offset + bytes.byteLength, complete: false };
  }
  await NodeFSP.rename(part, video);
  return { receivedBytes: totalBytes, complete: true };
};
