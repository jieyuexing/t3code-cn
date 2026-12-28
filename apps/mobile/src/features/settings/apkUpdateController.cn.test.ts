import { describe, expect, it, vi } from "vite-plus/test";

import type { ApkManifest } from "./apkUpdate.cn";
import {
  type ApkUpdatePlatform,
  type ApkUpdateSaved,
  createApkUpdateController,
  DEFAULT_SAVED,
  INSTALL_GRACE_MS,
} from "./apkUpdateController.cn";

const SHA256 = "a".repeat(64);
const URL = "https://host.example.ts.net/apk/latest.json";
const integrity = { size: 3, sha256: SHA256 };

/** 假手机：缓存目录、系统下载器、安装器和落盘设置；`restart` 模拟进程重启。 */
function phone(saved: Partial<ApkUpdateSaved> = {}) {
  const files = new Map<string, string>();
  const world = {
    installed: "100",
    published: 101,
    foreground: true,
    busy: false,
    saved: { ...DEFAULT_SAVED, ...saved } as ApkUpdateSaved,
    files,
    /** 下载器下次写进缓存的内容摘要。 */
    payload: SHA256,
  };
  const finishers: Array<(result: "done" | "failed" | "cancelled") => void> = [];
  const waits: Array<() => void> = [];
  const platform = {
    installedBuild: () => world.installed,
    urls: () => [URL],
    loadManifest: vi.fn(async (): Promise<ApkManifest> => ({
      file: `yuezhan-${world.published}.apk`,
      versionCode: world.published,
      integrity,
    })),
    packageFile: (name: string) => ({
      uri: `file:///cache/${name}`,
      size: 3,
      get exists() {
        return files.has(name);
      },
      digest: async () => files.get(name) ?? "",
      delete: () => void files.delete(name),
    }),
    download: vi.fn<ApkUpdatePlatform["download"]>(
      (_url, name) =>
        new Promise((resolve) => {
          finishers.push((result) => {
            if (result === "done") files.set(name, world.payload);
            resolve(result);
          });
        }),
    ),
    cancelDownload: vi.fn(async () => finishers.splice(0).forEach((finish) => finish("cancelled"))),
    discardPackages: vi.fn(async () => files.clear()),
    isForeground: () => world.foreground,
    isBusy: () => world.busy,
    delay: vi.fn((_milliseconds: number) => new Promise<void>((resolve) => waits.push(resolve))),
    beforeInstall: vi.fn(async () => {}),
    installSilently: vi.fn(
      async (_uri: string): Promise<"needs-user" | "foreground" | "failed"> => "needs-user",
    ),
    load: () => world.saved,
    save: (next: ApkUpdateSaved) => {
      world.saved = next;
    },
  } satisfies ApkUpdatePlatform;

  return {
    world,
    platform,
    restart: () => createApkUpdateController(platform),
    /** 等下载器收到任务后让它结束。 */
    async finish(result: "done" | "failed" | "cancelled" = "done") {
      await vi.waitFor(() => expect(finishers.length).toBeGreaterThan(0));
      finishers.shift()!(result);
    },
    async leaveFor(controller: ReturnType<typeof createApkUpdateController>) {
      world.foreground = false;
      const installing = controller.installWhenAway();
      waits.splice(0).forEach((wake) => wake());
      await installing;
    },
    wake: () => waits.splice(0).forEach((wake) => wake()),
  };
}

/** 下好一个待装的版本。 */
async function downloaded(device: ReturnType<typeof phone>) {
  const controller = device.restart();
  const check = controller.check(false);
  await device.finish();
  await check;
  return controller;
}

describe("自动更新", () => {
  it("页面离开（退订）不取消下载，回来读到真实进度，只有取消才停", async () => {
    const device = phone();
    const controller = device.restart();
    const leave = controller.subscribe(() => {});
    void controller.check(true);
    await vi.waitFor(() => expect(device.platform.download).toHaveBeenCalled());
    const report = device.platform.download.mock.calls[0]![3];
    report({ bytes: 20, total: 100, waiting: null });
    leave();
    report({ bytes: 57, total: 100, waiting: null });
    expect(device.platform.cancelDownload).not.toHaveBeenCalled();
    expect(controller.getState()).toMatchObject({
      activity: "downloading",
      progress: { bytes: 57 },
    });
    await controller.cancel();
    expect(device.platform.cancelDownload).toHaveBeenCalledTimes(1);
  });

  it("自动下载只走不计费网络，手动点不限", async () => {
    for (const manual of [false, true]) {
      const device = phone();
      const check = device.restart().check(manual);
      await device.finish();
      await check;
      expect(device.platform.download.mock.calls[0]?.[2]).toBe(manual);
    }
  });

  it("进程重启后用同一个任务名接着下，不清掉已下的部分", async () => {
    const device = phone();
    void device.restart().check(false);
    await vi.waitFor(() => expect(device.platform.download).toHaveBeenCalledTimes(1));
    void device.restart().check(false);
    await vi.waitFor(() => expect(device.platform.download).toHaveBeenCalledTimes(2));
    const names = device.platform.download.mock.calls.map((call) => call[1]);
    expect(names).toEqual(["101.apk", "101.apk"]);
    expect(device.platform.cancelDownload).not.toHaveBeenCalled();
    expect(device.platform.discardPackages).not.toHaveBeenCalled();
  });

  it("下好的包重启后直接可装，再查一次也不重复下载", async () => {
    const device = phone();
    await downloaded(device);
    const restarted = device.restart();
    await restarted.restore();
    expect(restarted.getState().ready?.versionCode).toBe(101);
    await expect(restarted.check(false)).resolves.toMatchObject({ kind: "ready" });
    expect(device.platform.download).toHaveBeenCalledTimes(1);
  });

  it("清单换了新版本时丢掉旧包，下新的", async () => {
    const device = phone();
    const controller = await downloaded(device);
    device.world.published = 102;
    const check = controller.check(false);
    await vi.waitFor(() => expect(controller.getState().activity).toBe("downloading"));
    expect(controller.getState().ready).toBeNull();
    await device.finish();
    await check;
    expect(controller.getState().ready?.versionCode).toBe(102);
    expect(device.platform.download.mock.calls[1]?.[1]).toBe("102.apk");
  });

  it("发布方撤回已下好的版本后不再装它", async () => {
    const device = phone();
    const controller = await downloaded(device);
    device.world.published = 100;
    await expect(controller.check(false)).resolves.toMatchObject({ kind: "current" });
    expect(controller.getState().ready).toBeNull();
    expect(device.platform.discardPackages).toHaveBeenCalled();
  });

  it("已经装到这个版本时丢掉缓存的包", async () => {
    const device = phone();
    await downloaded(device);
    device.world.installed = "101";
    const restarted = device.restart();
    await restarted.restore();
    expect(restarted.getState().ready).toBeNull();
    expect(device.platform.discardPackages).toHaveBeenCalled();
  });

  it("大小或摘要不符不进待装状态，也不安装", async () => {
    const device = phone();
    device.world.payload = "b".repeat(64);
    const controller = device.restart();
    const check = controller.check(false);
    await device.finish();
    await expect(check).resolves.toEqual({ kind: "corrupt" });
    expect(controller.getState().ready).toBeNull();
    await device.leaveFor(controller);
    expect(device.platform.installSilently).not.toHaveBeenCalled();
  });

  it("下好后缓存的包被改过，安装前核对不过就丢掉", async () => {
    const device = phone();
    const controller = await downloaded(device);
    device.world.files.set("101.apk", "b".repeat(64));
    await device.leaveFor(controller);
    expect(device.platform.installSilently).not.toHaveBeenCalled();
    expect(controller.getState().ready).toBeNull();
  });

  it("在前台或有进行中的工作时不装，离开且空闲才装", async () => {
    const device = phone();
    const controller = await downloaded(device);
    const installing = controller.installWhenAway();
    device.wake();
    await installing;
    expect(device.platform.installSilently).not.toHaveBeenCalled();

    device.world.busy = true;
    await device.leaveFor(controller);
    expect(device.platform.installSilently).not.toHaveBeenCalled();

    device.world.busy = false;
    await device.leaveFor(controller);
    expect(device.platform.beforeInstall).toHaveBeenCalledTimes(1);
    expect(device.platform.installSilently).toHaveBeenCalledWith("file:///cache/101.apk");
  });

  it("宽限期里回来就不装；又离开一次以后一次起算", async () => {
    const device = phone();
    const controller = await downloaded(device);
    device.world.foreground = false;
    const first = controller.installWhenAway();
    const second = controller.installWhenAway();
    expect(device.platform.delay).toHaveBeenCalledWith(INSTALL_GRACE_MS);
    device.wake();
    await Promise.all([first, second]);
    expect(device.platform.installSilently).toHaveBeenCalledTimes(1);

    const other = phone();
    const returned = await downloaded(other);
    other.world.foreground = false;
    const pending = returned.installWhenAway();
    other.world.foreground = true;
    other.wake();
    await pending;
    expect(other.platform.installSilently).not.toHaveBeenCalled();
  });

  it("下载在离开应用时完成，接着走安装", async () => {
    const device = phone();
    const controller = device.restart();
    const check = controller.check(false);
    await vi.waitFor(() => expect(device.platform.download).toHaveBeenCalled());
    device.world.foreground = false;
    await device.finish();
    await check;
    await vi.waitFor(() => expect(device.platform.delay).toHaveBeenCalled());
    device.wake();
    await vi.waitFor(() => expect(device.platform.installSilently).toHaveBeenCalled());
  });

  it("系统要求确认时只试一次，之后等用户点，重启也一样", async () => {
    const device = phone();
    const controller = await downloaded(device);
    await device.leaveFor(controller);
    await device.leaveFor(controller);
    const restarted = device.restart();
    await restarted.restore();
    await device.leaveFor(restarted);
    expect(device.platform.installSilently).toHaveBeenCalledTimes(1);
    expect(restarted.getState()).toMatchObject({ attempted: 101, ready: { versionCode: 101 } });
  });

  it("提交前回到前台不算试过，下次离开再装", async () => {
    const device = phone();
    device.platform.installSilently.mockResolvedValueOnce("foreground");
    const controller = await downloaded(device);
    await device.leaveFor(controller);
    await device.leaveFor(controller);
    expect(device.platform.installSilently).toHaveBeenCalledTimes(2);
  });

  it("取消丢掉下载任务，自动更新不再下这个版本，手动点可以", async () => {
    const device = phone();
    const controller = device.restart();
    const check = controller.check(false);
    await vi.waitFor(() => expect(device.platform.download).toHaveBeenCalled());
    await controller.cancel();
    await expect(check).resolves.toEqual({ kind: "cancelled" });
    expect(device.platform.cancelDownload).toHaveBeenCalled();
    expect(controller.getState()).toMatchObject({ activity: "idle", dismissed: 101 });
    await expect(controller.check(false)).resolves.toEqual({ kind: "cancelled" });
    expect(device.platform.download).toHaveBeenCalledTimes(1);

    const manual = controller.check(true);
    await device.finish();
    await expect(manual).resolves.toMatchObject({ kind: "ready" });
  });

  it("等 Wi-Fi 时要求现在下，换成不限网络且不丢任务", async () => {
    const device = phone();
    const controller = device.restart();
    void controller.check(false);
    await vi.waitFor(() => expect(device.platform.download).toHaveBeenCalled());
    void controller.downloadNow();
    await vi.waitFor(() => expect(device.platform.download).toHaveBeenCalledTimes(2));
    expect(device.platform.download.mock.calls[1]?.[2]).toBe(true);
    expect(device.platform.cancelDownload).not.toHaveBeenCalled();
  });

  it("开关关掉后不自动检查、下载和安装，手动仍可用", async () => {
    const device = phone();
    const controller = await downloaded(device);
    await controller.setAutoUpdate(false);
    device.platform.loadManifest.mockClear();
    await controller.check(false);
    expect(device.platform.loadManifest).not.toHaveBeenCalled();
    await device.leaveFor(controller);
    expect(device.platform.installSilently).not.toHaveBeenCalled();
    device.world.foreground = true;
    await expect(controller.check(true)).resolves.toMatchObject({ kind: "ready" });
    expect(device.world.saved.autoUpdate).toBe(false);
  });

  it("下载途中关掉开关，停掉自动任务", async () => {
    const device = phone();
    const controller = device.restart();
    void controller.check(false);
    await vi.waitFor(() => expect(device.platform.download).toHaveBeenCalled());
    await controller.setAutoUpdate(false);
    expect(device.platform.cancelDownload).toHaveBeenCalled();
    expect(controller.getState().activity).toBe("idle");
  });
});
