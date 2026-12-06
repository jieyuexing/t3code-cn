import { describe, expect, it } from "vite-plus/test";
import { composerAttachmentMenuActions } from "./composerAttachmentMenu.cn";

const BASE = [
  { id: "photos", title: "Photo Library" },
  { id: "files", title: "Choose Files" },
];
const ids = (input: { supportsFiles: boolean; canTakePhoto: boolean }) =>
  composerAttachmentMenuActions(BASE, input).map((action) => action.id);

describe("附件菜单", () => {
  it("拍照排在相册后面", () => {
    expect(ids({ supportsFiles: true, canTakePhoto: true })).toEqual(["photos", "camera", "files"]);
  });

  it("服务端不支持文件时去掉选文件，相册与拍照仍成菜单", () => {
    expect(ids({ supportsFiles: false, canTakePhoto: true })).toEqual(["photos", "camera"]);
  });

  it("没接拍照的入口与上游一致", () => {
    expect(ids({ supportsFiles: true, canTakePhoto: false })).toEqual(["photos", "files"]);
    expect(ids({ supportsFiles: false, canTakePhoto: false })).toEqual(["photos"]);
  });
});
