// 长按图片「分享图片」与脚本 GM_download：库的系统下载只接网页自己触发的下载，JS 调不到，
// 所以由 RN 下到缓存目录再拉起系统分享（可存到文件、相册或发给别的应用）。不带网页 cookie。

const MAX_NAME_CHARS = 120;

/** 取脚本给的名字，没有就取网址最后一段；去掉路径分隔与系统不认的字符。 */
export function downloadFileName(url: string, name: string): string {
  let fallback = "download";
  try {
    fallback = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "") || fallback;
  } catch {}
  const cleaned = (name.trim() || fallback)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/^\.+/, "")
    .slice(0, MAX_NAME_CHARS);
  return cleaned || "download";
}

// 每次下载先清空缓存目录、分享面板也只能开一个，所以排队一个个来。
let queue: Promise<unknown> = Promise.resolve();

export function shareRemoteFile(url: string, name: string): Promise<boolean> {
  const next = queue.then(() => downloadAndShare(url, name));
  queue = next;
  return next;
}

async function downloadAndShare(url: string, name: string): Promise<boolean> {
  try {
    const [{ Directory, File, Paths }, Sharing] = await Promise.all([
      import("expo-file-system"),
      import("expo-sharing"),
    ]);
    if (!(await Sharing.isAvailableAsync())) return false;
    const directory = new Directory(Paths.cache, "t3cn-browser-downloads");
    if (directory.exists) directory.delete();
    directory.create({ intermediates: true });
    const file = new File(directory, downloadFileName(url, name));
    await File.downloadFileAsync(url, file, { idempotent: true });
    await Sharing.shareAsync(file.uri, { dialogTitle: file.name });
    return true;
  } catch {
    return false;
  }
}
