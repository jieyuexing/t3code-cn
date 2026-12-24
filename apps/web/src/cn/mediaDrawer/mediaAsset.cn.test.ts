import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { mediaAssetResource } from "./mediaAsset.cn";
import type { MediaItem } from "./mediaSource.cn";

const threadRef = scopeThreadRef(EnvironmentId.make("remote"), ThreadId.make("source"));
const item = {
  id: "source",
  threadRef,
  threadTitle: "来源会话",
  createdAt: "2026-12-24T08:00:00.000Z",
  cwd: "/workspace/source",
  kind: "image",
  name: "scene.png",
} satisfies MediaItem;

it("从来源会话的工作目录解析本地文件，禁止回落到客户端同名文件", () => {
  expect(mediaAssetResource({ ...item, path: "art/scene.png" })).toEqual({
    _tag: "media-file",
    threadId: threadRef.threadId,
    path: "/workspace/source/art/scene.png",
    hostOnly: true,
  });
  expect(mediaAssetResource({ ...item, kind: "html", path: "/other/summary.html" })).toEqual({
    _tag: "media-file",
    threadId: threadRef.threadId,
    path: "/other/summary.html",
    hostOnly: true,
  });
  expect(mediaAssetResource({ ...item, kind: "html", path: "summary.html" })).toEqual({
    _tag: "workspace-file",
    threadId: threadRef.threadId,
    path: "/workspace/source/summary.html",
  });
});

it.each([
  "https://example.invalid/scene.png",
  "//example.invalid/scene.png",
  "\\\\example.invalid\\scene.png",
])("外部地址不会签名或预览", (path) => {
  expect(mediaAssetResource({ ...item, path })).toBeNull();
});
