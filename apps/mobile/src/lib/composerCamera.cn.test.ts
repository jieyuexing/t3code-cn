import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts";

const mocks = vi.hoisted(() => ({
  isDevice: true,
  osName: "Android",
  getPermission: vi.fn(),
  requestPermission: vi.fn(),
  launchCamera: vi.fn(),
  renderPhoto: vi.fn(),
  persist: vi.fn(),
  owned: vi.fn(),
  deleted: [] as string[],
}));

vi.mock("expo-device", () => ({
  get isDevice() {
    return mocks.isDevice;
  },
  get osName() {
    return mocks.osName;
  },
}));
vi.mock("expo-image-picker", () => ({
  getCameraPermissionsAsync: mocks.getPermission,
  requestCameraPermissionsAsync: mocks.requestPermission,
  launchCameraAsync: mocks.launchCamera,
}));
vi.mock("expo-file-system", () => ({
  File: class {
    constructor(readonly uri: string) {}
    get exists() {
      return true;
    }
    delete() {
      mocks.deleted.push(this.uri);
    }
  },
}));
vi.mock("./composerImageFit", () => ({ renderPhoto: mocks.renderPhoto }));
vi.mock("./composerImages", () => ({
  persistComposerAttachmentFile: mocks.persist,
  ownedComposerImageAttachment: mocks.owned,
}));

import { isForegroundHandoffActive } from "./foreground-handoff";
import { takeComposerPhoto } from "./composerCamera.cn";

const CAPTURE = "file:///cache/ImagePicker/capture.heic";
const RENDERED = "file:///cache/ImageManipulator/capture.jpg";

describe("拍照附件", () => {
  beforeEach(() => {
    mocks.isDevice = true;
    mocks.osName = "Android";
    mocks.getPermission.mockReset().mockResolvedValue({ granted: true, canAskAgain: true });
    mocks.requestPermission.mockReset();
    mocks.launchCamera.mockReset().mockResolvedValue({
      canceled: false,
      assets: [{ uri: CAPTURE, fileName: "capture.heic" }],
    });
    mocks.renderPhoto.mockReset().mockResolvedValue({ uri: RENDERED, base64: "/9j/2Q==" });
    mocks.persist.mockReset().mockResolvedValue("file:///documents/stored");
    mocks.owned.mockReset().mockImplementation(async (input) => ({ ...input, type: "image" }));
    mocks.deleted.length = 0;
  });

  it("拍到的照片转成 JPEG 附件，临时文件都删掉", async () => {
    const result = await takeComposerPhoto({ existingCount: 0 });

    expect(mocks.launchCamera).toHaveBeenCalledWith({
      mediaTypes: ["images"],
      base64: false,
      quality: 1,
    });
    expect(mocks.persist).toHaveBeenCalledWith(RENDERED, "capture.jpg", expect.any(Number));
    expect(result).toEqual({
      attachments: [
        {
          fileUri: "file:///documents/stored",
          name: "capture.jpg",
          mimeType: "image/jpeg",
          type: "image",
        },
      ],
      error: null,
    });
    expect(mocks.deleted).toEqual([CAPTURE, RENDERED]);
    expect(isForegroundHandoffActive()).toBe(false);
  });

  it("名额已满时不调起相机", async () => {
    const result = await takeComposerPhoto({ existingCount: PROVIDER_SEND_TURN_MAX_ATTACHMENTS });

    expect(result.attachments).toEqual([]);
    expect(result.error).toMatch(/attach up to/);
    expect(mocks.getPermission).not.toHaveBeenCalled();
    expect(mocks.launchCamera).not.toHaveBeenCalled();
  });

  it("首次申请被拒时也标记 permissionDenied，让调用方给提示", async () => {
    mocks.getPermission.mockResolvedValue({ granted: false, canAskAgain: true });
    mocks.requestPermission.mockResolvedValue({ granted: false, canAskAgain: true });

    const result = await takeComposerPhoto({ existingCount: 0 });

    expect(result).toEqual({ attachments: [], error: null, permissionDenied: true });
    expect(mocks.launchCamera).not.toHaveBeenCalled();
  });

  it("首次申请同意后直接拍照", async () => {
    mocks.getPermission.mockResolvedValue({ granted: false, canAskAgain: true });
    mocks.requestPermission.mockResolvedValue({ granted: true, canAskAgain: true });

    const result = await takeComposerPhoto({ existingCount: 0 });

    expect(result.attachments).toHaveLength(1);
  });

  it("系统不再询问时标记 permissionDenied，交给调用方引导去设置", async () => {
    mocks.getPermission.mockResolvedValue({ granted: false, canAskAgain: false });

    const result = await takeComposerPhoto({ existingCount: 0 });

    expect(result).toEqual({ attachments: [], error: null, permissionDenied: true });
    expect(mocks.requestPermission).not.toHaveBeenCalled();
    expect(mocks.launchCamera).not.toHaveBeenCalled();
  });

  it("取消拍照不报错", async () => {
    mocks.launchCamera.mockResolvedValue({ canceled: true, assets: null });

    expect(await takeComposerPhoto({ existingCount: 0 })).toEqual({ attachments: [], error: null });
    expect(mocks.renderPhoto).not.toHaveBeenCalled();
  });

  it("相机抛错时给出提示，不崩溃", async () => {
    mocks.launchCamera.mockRejectedValueOnce(new Error("No Activity found to handle Intent"));
    expect((await takeComposerPhoto({ existingCount: 0 })).error).toBe(
      "Could not open the camera.",
    );

    mocks.launchCamera.mockRejectedValueOnce(new Error("Camera not available on simulator"));
    expect((await takeComposerPhoto({ existingCount: 0 })).error).toBe(
      "Camera is unavailable on this device.",
    );
    expect(isForegroundHandoffActive()).toBe(false);
  });

  it("iOS 模拟器直接报相机不可用，不调用相机", async () => {
    mocks.isDevice = false;
    mocks.osName = "iOS";

    const result = await takeComposerPhoto({ existingCount: 0 });

    expect(result.error).toBe("Camera is unavailable on this device.");
    expect(mocks.launchCamera).not.toHaveBeenCalled();
  });

  it("拍完草稿已失效时丢弃照片并清理临时文件", async () => {
    const result = await takeComposerPhoto({ existingCount: 0, acceptSelection: () => false });

    expect(result).toEqual({ attachments: [], error: null });
    expect(mocks.persist).not.toHaveBeenCalled();
    expect(mocks.deleted).toEqual([CAPTURE]);
  });

  it("压缩后超过 10 MB 时拒收", async () => {
    mocks.renderPhoto.mockResolvedValue({ uri: RENDERED, base64: "A".repeat(14 * 1024 * 1024) });

    const result = await takeComposerPhoto({ existingCount: 0 });

    expect(result.attachments).toEqual([]);
    expect(result.error).toBe("'capture.jpg' exceeds the 10 MB attachment limit.");
    expect(mocks.deleted).toEqual([CAPTURE, RENDERED]);
  });
});
