import { Directory, File, Paths } from "expo-file-system";

import { writeFileAtomically } from "../../lib/atomic-file";

// 浏览器面板的本机状态（标签、书签缓存、脚本库与脚本存值）放在 App 文档目录的自有子目录里。
const directory = () => new Directory(Paths.document, "t3cn-browser");
const file = (name: string) => new File(directory(), name);

/** 同步读，面板首帧就能拿到标签与脚本，不用等一轮 effect。 */
export function readStoredText(name: string): string | null {
  try {
    const target = file(name);
    return target.exists ? target.textSync() : null;
  } catch {
    return null;
  }
}

export function readStoredJson(name: string): unknown {
  const text = readStoredText(name);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** 写失败只影响下次启动的记忆，不打断浏览。 */
export function writeStoredText(name: string, contents: string): Promise<void> {
  return writeFileAtomically(file(name), contents).catch(() => undefined);
}

export function writeStoredJson(name: string, value: unknown): Promise<void> {
  return writeStoredText(name, JSON.stringify(value));
}

export function deleteStored(name: string): void {
  try {
    const target = file(name);
    if (target.exists) target.delete();
  } catch {}
}
