import type { AssetResource } from "@t3tools/contracts/assets";
import { htmlRenderFileName } from "@t3tools/shared/htmlRender";
import { isNetworkPath, resolveWorkspaceFilePath } from "@t3tools/shared/path";

import { workspaceAssetResource } from "~/components/files/filePreviewMode";

import type { MediaItem } from "./mediaSource.cn";

export function mediaAssetResource(item: MediaItem): AssetResource | null {
  if (item.htmlRender) {
    return {
      _tag: "attachment",
      attachmentId: item.htmlRender.attachmentId,
      fileName: htmlRenderFileName(item.htmlRender.title),
      mimeType: "text/html",
      disposition: "inline",
    };
  }
  if (item.attachment) {
    if (item.attachment.type === "file" && item.attachment.downloadable === false) return null;
    return {
      _tag: "attachment",
      attachmentId: item.attachment.id,
      fileName: item.attachment.name,
      mimeType: item.attachment.mimeType,
      disposition: "inline",
    };
  }
  const path = item.path;
  // 本机盘符不是 URL 协议。其他协议和 // 开头的地址不交给文件预览接口。
  if (
    !path ||
    isNetworkPath(path) ||
    (/^[a-z][a-z0-9+.-]*:/i.test(path) && !/^[a-z]:[/\\]/i.test(path))
  ) {
    return null;
  }
  const resource = workspaceAssetResource({
    kind: item.kind === "html" ? "workspace-file" : "media-file",
    threadRef: item.threadRef,
    draft: false,
    workspaceRoot: item.cwd,
    absolutePath: resolveWorkspaceFilePath(path, item.cwd),
  });
  // 远程文件缺失时，禁止签名接口改读客户端同名文件。
  return resource._tag === "media-file" ? { ...resource, hostOnly: true } : resource;
}
