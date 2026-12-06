import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  takePhoto: vi.fn(),
  alert: vi.fn(),
  openSettings: vi.fn(),
}));

vi.mock("react-native", () => ({ Linking: { openSettings: mocks.openSettings } }));
vi.mock("../components/ui/Dialog", () => ({ alert: mocks.alert }));
vi.mock("../lib/composerCamera.cn", () => ({ takeComposerPhoto: mocks.takePhoto }));
vi.mock("./use-composer-drafts", () => ({
  captureComposerDraftInsertion: () => ({ text: "", start: 0, end: 0 }),
  countComposerDraftAttachmentsAfterSelection: () => 0,
}));

import { createTakeDraftPhoto } from "./composerCameraAction.cn";

const photo = { id: "a", type: "image" };

function setup(input: { draftKey?: string | null; locked?: boolean; aborted?: boolean } = {}) {
  const append = vi.fn(async () => 0);
  const report = vi.fn();
  const controller = new AbortController();
  if (input.aborted) controller.abort();
  const take = createTakeDraftPhoto({
    draftKey: input.draftKey === undefined ? "draft-1" : input.draftKey,
    locked: input.locked,
    withDraftOperation: (_key, work) => work(controller.signal),
    append,
    report,
  });
  return { take, append, report };
}

describe("拍照入草稿", () => {
  beforeEach(() => {
    mocks.takePhoto.mockReset();
    mocks.alert.mockReset();
    mocks.openSettings.mockReset();
  });

  it("拍到的照片追加进草稿，无错误时 report 收到 null", async () => {
    mocks.takePhoto.mockResolvedValue({ attachments: [photo], error: null });
    const { take, append, report } = setup();

    await take();

    expect(append).toHaveBeenCalledWith("draft-1", expect.any(AbortSignal), [photo], {
      text: "",
      start: 0,
      end: 0,
    });
    expect(report).toHaveBeenCalledWith("Could not take photo", null, 0);
    expect(mocks.alert).not.toHaveBeenCalled();
  });

  it("权限被拒时弹窗，第二个按钮打开系统设置", async () => {
    mocks.takePhoto.mockResolvedValue({ attachments: [], error: null, permissionDenied: true });
    const { take, report } = setup();

    await take();

    expect(report).not.toHaveBeenCalled();
    expect(mocks.alert).toHaveBeenCalledWith(
      "Camera access needed",
      "Camera access was denied for this app. Open Settings to enable it.",
      [
        expect.objectContaining({ text: "Cancel", style: "cancel" }),
        expect.objectContaining({ text: "Open Settings" }),
      ],
    );
    mocks.alert.mock.calls[0]![2][1].onPress();
    expect(mocks.openSettings).toHaveBeenCalledOnce();
  });

  it("相机出错时按「无法拍照」报告", async () => {
    mocks.takePhoto.mockResolvedValue({ attachments: [], error: "Could not open the camera." });
    const { take, report } = setup();

    await take();

    expect(report).toHaveBeenCalledWith("Could not take photo", "Could not open the camera.", 0);
  });

  it("草稿在拍照期间被丢弃时不弹窗也不报告", async () => {
    mocks.takePhoto.mockResolvedValue({ attachments: [], error: null, permissionDenied: true });
    const { take, report } = setup({ aborted: true });

    await take();

    expect(mocks.alert).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it("没有草稿或输入框锁定时不调相机", async () => {
    await setup({ draftKey: null }).take();
    await setup({ locked: true }).take();

    expect(mocks.takePhoto).not.toHaveBeenCalled();
  });
});
