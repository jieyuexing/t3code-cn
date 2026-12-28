import { describe, expect, it, vi } from "vite-plus/test";

import { type ApkManifest, RELEASE_MANIFEST_URL } from "./apkUpdate.cn";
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
    urls: [URL] as string[],
    /** 清单带的大小和摘要；旧格式清单是 null。 */
    integrity: integrity as ApkManifest["integrity"],
    /** 系统下载器里还挂着的任务。 */
    job: null as string | null,
    /** Android 15 起应用离开几秒后系统就断它的网；回到前台恢复。 */
    offline: false,
  };
  const finishers: Array<(result: "done" | "failed" | "cancelled") => void> = [];
  const waits: Array<() => void> = [];
  /** 原生侧任务被删掉时，盯着它的轮询都返回 `cancelled`。 */
  const removeJob = () => {
    world.job = null;
    finishers.splice(0).forEach((finish) => finish("cancelled"));
  };
  const platform = {
    installedBuild: () => world.installed,
    urls: () => world.urls,
    loadManifest: vi.fn<ApkUpdatePlatform["loadManifest"]>(async () =>
      world.offline && !world.foreground
        ? null
        : {
            file: `yuezhan-${world.published}.apk`,
            versionCode: world.published,
            integrity: world.integrity,
          },
    ),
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
          if (world.job !== name) removeJob();
          world.job = name;
          finishers.push((result) => {
            if (result !== "failed") world.job = null;
            if (result === "done") files.set(name, world.payload);
            resolve(result);
          });
        }),
    ),
    cancelDownload: vi.fn(async () => removeJob()),
    discardPackages: vi.fn(async () => {
      removeJob();
      files.clear();
    }),
    isForeground: () => world.foreground,
    isBusy: () => world.busy,
    delay: vi.fn((_milliseconds: number) => new Promise<void>((resolve) => waits.push(resolve))),
    flushPendingWrites: vi.fn(async () => {}),
    prepareInstall: vi.fn(async (_uri: string): Promise<number | null> => 7),
    commitInstall: vi.fn(
      async (_session: number): Promise<"needs-user" | "foreground" | "failed"> => "needs-user",
    ),
    abandonInstall: vi.fn(async (_session: number) => {}),
    load: () => world.saved,
    save: (next: ApkUpdateSaved) => {
      world.saved = next;
    },
  } satisfies ApkUpdatePlatform;

  /** 宽限期满：计时器挂上后放行，这时早已断网。 */
  const wake = async () => {
    await vi.waitFor(() => expect(waits.length).toBeGreaterThan(0));
    world.offline = true;
    waits.splice(0).forEach((resume) => resume());
  };
  /** 离开应用：刚离开时还联得上网。 */
  const leave = (controller: ReturnType<typeof createApkUpdateController>) => {
    world.foreground = false;
    world.offline = false;
    return controller.installWhenAway();
  };

  return {
    world,
    platform,
    wake,
    leave,
    restart: () => createApkUpdateController(platform),
    /** 等下载器收到任务后让它结束。 */
    async finish(result: "done" | "failed" | "cancelled" = "done") {
      await vi.waitFor(() => expect(finishers.length).toBeGreaterThan(0));
      finishers.shift()!(result);
    },
    async leaveFor(controller: ReturnType<typeof createApkUpdateController>) {
      let settled = false;
      const installing = leave(controller).finally(() => {
        settled = true;
      });
      // 有的离开在读完清单后就结束，不会进宽限期。
      await vi.waitFor(() => expect(settled || waits.length > 0).toBe(true));
      if (!settled) await wake();
      await installing;
    },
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
      expect(device.platform.download.mock.calls[0]?.[2]).toEqual({
        allowMetered: manual,
        replaceMetered: false,
      });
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
    expect(device.platform.commitInstall).not.toHaveBeenCalled();
  });

  it("下好后缓存的包被改过，安装前核对不过就丢掉", async () => {
    const device = phone();
    const controller = await downloaded(device);
    device.world.files.set("101.apk", "b".repeat(64));
    await device.leaveFor(controller);
    expect(device.platform.commitInstall).not.toHaveBeenCalled();
    expect(controller.getState().ready).toBeNull();
  });

  it("在前台或有进行中的工作时不装，离开且空闲才装", async () => {
    const device = phone();
    const controller = await downloaded(device);
    const installing = controller.installWhenAway();
    await device.wake();
    await installing;
    expect(device.platform.commitInstall).not.toHaveBeenCalled();

    device.world.busy = true;
    await device.leaveFor(controller);
    expect(device.platform.commitInstall).not.toHaveBeenCalled();

    device.world.busy = false;
    await device.leaveFor(controller);
    expect(device.platform.flushPendingWrites).toHaveBeenCalledTimes(1);
    expect(device.platform.prepareInstall).toHaveBeenCalledWith("file:///cache/101.apk");
  });

  it("宽限期里回来就不装；又离开一次以后一次起算", async () => {
    const device = phone();
    const controller = await downloaded(device);
    device.world.foreground = false;
    const first = device.leave(controller);
    const second = device.leave(controller);
    await device.wake();
    expect(device.platform.delay).toHaveBeenCalledWith(INSTALL_GRACE_MS);
    await Promise.all([first, second]);
    expect(device.platform.commitInstall).toHaveBeenCalledTimes(1);

    const other = phone();
    const returned = await downloaded(other);
    other.world.foreground = false;
    const pending = other.leave(returned);
    other.world.foreground = true;
    await other.wake();
    await pending;
    expect(other.platform.commitInstall).not.toHaveBeenCalled();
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
    await device.wake();
    await vi.waitFor(() => expect(device.platform.commitInstall).toHaveBeenCalled());
  });

  it("离开几秒后就断网：清单一离开就读，宽限期满照样装", async () => {
    const device = phone();
    const controller = await downloaded(device);
    await device.leaveFor(controller);
    expect(device.platform.commitInstall).toHaveBeenCalledTimes(1);
  });

  it("下载在断网以后才完成：这次不装，下次离开再装", async () => {
    const device = phone();
    const controller = device.restart();
    const check = controller.check(false);
    await vi.waitFor(() => expect(device.platform.download).toHaveBeenCalled());
    device.world.foreground = false;
    device.world.offline = true;
    await device.finish();
    await check;
    await reached(device.platform.loadManifest, 2);
    expect(device.platform.delay).not.toHaveBeenCalled();
    expect(controller.getState()).toMatchObject({ attempted: null, ready: { versionCode: 101 } });
    device.world.foreground = true;
    await device.leaveFor(controller);
    expect(device.platform.commitInstall).toHaveBeenCalledTimes(1);
  });

  it("系统要求确认时只试一次，之后等用户点，重启也一样", async () => {
    const device = phone();
    const controller = await downloaded(device);
    await device.leaveFor(controller);
    await device.leaveFor(controller);
    const restarted = device.restart();
    await restarted.restore();
    await device.leaveFor(restarted);
    expect(device.platform.commitInstall).toHaveBeenCalledTimes(1);
    expect(restarted.getState()).toMatchObject({ attempted: 101, ready: { versionCode: 101 } });
  });

  it("提交前回到前台不算试过，下次离开再装", async () => {
    const device = phone();
    device.platform.commitInstall.mockResolvedValueOnce("foreground");
    const controller = await downloaded(device);
    await device.leaveFor(controller);
    await device.leaveFor(controller);
    expect(device.platform.commitInstall).toHaveBeenCalledTimes(2);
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
    expect(device.platform.download.mock.calls[1]?.[2]).toEqual({
      allowMetered: true,
      replaceMetered: true,
    });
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
    expect(device.platform.commitInstall).not.toHaveBeenCalled();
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

/** 让某个模拟函数下一次停住，返回放行函数。 */
function hold<T>(
  mock: { mockImplementationOnce: (fn: () => Promise<T>) => unknown },
  value: T,
): () => void {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  mock.mockImplementationOnce(() => gate.then(() => value));
  return release;
}

/** 等到控制器走到这一步。 */
const reached = (mock: ReturnType<typeof vi.fn>, times = 1) =>
  vi.waitFor(() => expect(mock).toHaveBeenCalledTimes(times));

/** 缓存文件的摘要算得慢。 */
function slowDigest(device: ReturnType<typeof phone>): () => void {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const real = device.platform.packageFile;
  const digest = vi.fn();
  Object.assign(device.platform, {
    packageFile: (name: string) => {
      const file = real(name);
      return Object.assign(file, {
        digest: () => {
          digest();
          // 已经打开的文件删掉后照样读得完。
          const content = device.world.files.get(name) ?? "";
          return gate.then(() => content);
        },
      });
    },
  });
  return Object.assign(release, { digest });
}

describe("可信摘要", () => {
  it("同版本的旧格式清单冲不掉已知摘要，重启后也一样", async () => {
    const device = phone();
    await downloaded(device);
    device.world.integrity = null;
    const restarted = device.restart();
    await restarted.restore();
    await expect(restarted.check(false)).resolves.toMatchObject({ kind: "ready" });
    expect(restarted.getState().ready?.integrity).toEqual(integrity);
  });

  it("缓存包和已知摘要不符时，旧格式清单放不过它", async () => {
    const device = phone();
    const controller = await downloaded(device);
    device.world.integrity = null;
    device.world.files.set("101.apk", "b".repeat(64));
    const check = controller.check(false);
    await device.finish();
    await check;
    expect(device.platform.download).toHaveBeenCalledTimes(2);
    expect(controller.getState().ready?.integrity).toEqual(integrity);
  });

  it("GitHub 的摘要盖过以前从电脑记下的", async () => {
    const device = phone({
      trusted: { versionCode: 101, integrity: { size: 3, sha256: "c".repeat(64) } },
    });
    device.world.urls = [RELEASE_MANIFEST_URL];
    await downloaded(device);
    expect(device.world.saved.trusted?.integrity).toEqual(integrity);
    expect(device.world.saved.ready?.integrity).toEqual(integrity);
  });

  it("没有任何可信摘要的包不自动安装", async () => {
    const device = phone();
    device.world.integrity = null;
    const controller = await downloaded(device);
    expect(controller.getState().ready).toMatchObject({ versionCode: 101, integrity: null });
    await device.leaveFor(controller);
    expect(device.platform.prepareInstall).not.toHaveBeenCalled();
  });
});

describe("等待期间换版和撤回", () => {
  it("旧任务还在等时回到前台，撤回后连系统任务一起丢掉", async () => {
    const device = phone();
    const controller = device.restart();
    const waiting = controller.check(false);
    await reached(device.platform.download);
    device.world.published = 100;
    await expect(controller.check(false)).resolves.toMatchObject({ kind: "current" });
    await expect(waiting).resolves.toEqual({ kind: "cancelled" });
    expect(device.world.job).toBeNull();
    expect(controller.getState()).toMatchObject({ activity: "idle", ready: null });
  });

  it("旧任务还在等时换了版本，改下新版；没换就接着原任务", async () => {
    const device = phone();
    const controller = device.restart();
    const waiting = controller.check(false);
    await reached(device.platform.download);
    void controller.check(false);
    await reached(device.platform.loadManifest, 2);
    expect(device.platform.download).toHaveBeenCalledTimes(1);

    device.world.published = 102;
    void controller.check(false);
    await reached(device.platform.download, 2);
    expect(device.platform.download.mock.calls[1]?.[1]).toBe("102.apk");
    expect(device.platform.cancelDownload).not.toHaveBeenCalled();
    await expect(waiting).resolves.toEqual({ kind: "cancelled" });
  });

  it("重启后系统里挂着旧任务而清单已撤回，没有待装记录也清掉", async () => {
    const device = phone();
    device.world.published = 100;
    device.world.job = "101.apk";
    await device.restart().check(false);
    expect(device.world.job).toBeNull();
  });
});

describe("取消和开关", () => {
  it("下载器让出等待后关开关，脱手的自动任务也清掉", async () => {
    const device = phone();
    const controller = device.restart();
    const check = controller.check(false);
    await device.finish("failed");
    await check;
    expect(device.world.job).toBe("101.apk");
    await controller.setAutoUpdate(false);
    expect(device.world.job).toBeNull();
  });

  it("关开关不删用户手动发起的下载", async () => {
    const device = phone();
    const controller = device.restart();
    void controller.check(true);
    await reached(device.platform.download);
    await controller.setAutoUpdate(false);
    expect(device.platform.cancelDownload).not.toHaveBeenCalled();
    expect(controller.getState().activity).toBe("downloading");
  });

  it("开关关着时进程被杀，重开后接回手动下载，能看进度也能取消", async () => {
    const device = phone({ autoUpdate: false });
    void device.restart().check(true);
    await reached(device.platform.download);
    const restarted = device.restart();
    void restarted.check(false);
    await reached(device.platform.download, 2);
    expect(device.platform.download.mock.calls[1]?.[2]).toEqual({
      allowMetered: false,
      replaceMetered: false,
    });
    expect(restarted.getState().activity).toBe("downloading");
    await restarted.cancel();
    expect(device.world.job).toBeNull();
    expect(device.world.saved.requested).toBeNull();
  });

  it("开关关着时手动下过的版本被换掉，不替用户下新版", async () => {
    const device = phone({ autoUpdate: false, requested: 101 });
    device.world.published = 102;
    device.world.job = "101.apk";
    await expect(device.restart().check(false)).resolves.toEqual({ kind: "cancelled" });
    expect(device.platform.download).not.toHaveBeenCalled();
    expect(device.world.job).toBeNull();
  });

  it("核对旧缓存途中关开关，不再发起下载", async () => {
    const device = phone();
    device.world.files.set("101.apk", "b".repeat(64));
    const release = slowDigest(device) as (() => void) & { digest: ReturnType<typeof vi.fn> };
    const controller = device.restart();
    const check = controller.check(false);
    await reached(release.digest);
    await controller.setAutoUpdate(false);
    release();
    await check;
    expect(device.platform.download).not.toHaveBeenCalled();
  });

  it("复查缓存途中取消，这个版本不自动装", async () => {
    const device = phone();
    await downloaded(device);
    const controller = device.restart();
    const release = slowDigest(device) as (() => void) & { digest: ReturnType<typeof vi.fn> };
    const check = controller.check(false);
    await reached(release.digest);
    await controller.cancel();
    release();
    await check;
    await device.leaveFor(controller);
    expect(device.platform.prepareInstall).not.toHaveBeenCalled();
  });
});

describe("安装前的最后核对", () => {
  it("安装前清单已撤回就不装，并丢掉缓存", async () => {
    const device = phone();
    const controller = await downloaded(device);
    device.world.published = 100;
    await device.leaveFor(controller);
    expect(device.platform.prepareInstall).not.toHaveBeenCalled();
    expect(controller.getState().ready).toBeNull();
    expect(device.world.files.size).toBe(0);
  });

  it("安装前读不到清单就这次不装，下次离开再装", async () => {
    const device = phone();
    const controller = await downloaded(device);
    device.platform.loadManifest.mockResolvedValueOnce(null);
    await device.leaveFor(controller);
    expect(device.platform.commitInstall).not.toHaveBeenCalled();
    expect(controller.getState().attempted).toBeNull();
    await device.leaveFor(controller);
    expect(device.platform.commitInstall).toHaveBeenCalledTimes(1);
  });

  it("核对缓存途中撤回，不提交安装", async () => {
    const device = phone();
    const controller = await downloaded(device);
    const release = slowDigest(device) as (() => void) & { digest: ReturnType<typeof vi.fn> };
    device.world.foreground = false;
    const installing = device.leave(controller);
    await device.wake();
    await reached(release.digest);
    device.world.published = 100;
    device.world.offline = false;
    await controller.check(true);
    release();
    await installing;
    expect(device.platform.prepareInstall).not.toHaveBeenCalled();
    expect(controller.getState().ready).toBeNull();
  });

  it("落盘途中回来又离开，新的宽限期没满不装，之后只装一次", async () => {
    const device = phone();
    const controller = await downloaded(device);
    const release = hold(device.platform.flushPendingWrites, undefined);
    device.world.foreground = false;
    const first = device.leave(controller);
    await device.wake();
    await reached(device.platform.flushPendingWrites);
    const second = device.leave(controller);
    release();
    await first;
    expect(device.platform.prepareInstall).not.toHaveBeenCalled();
    await device.wake();
    await second;
    expect(device.platform.commitInstall).toHaveBeenCalledTimes(1);
  });

  it("草稿或发件箱写不下就不装", async () => {
    const device = phone();
    const controller = await downloaded(device);
    device.platform.flushPendingWrites.mockRejectedValueOnce(new Error("disk full"));
    await device.leaveFor(controller);
    expect(device.platform.prepareInstall).not.toHaveBeenCalled();
    expect(controller.getState().attempted).toBeNull();
  });

  it("写安装会话途中开始忙就放弃这次会话，空下来再装", async () => {
    const device = phone();
    const controller = await downloaded(device);
    const release = hold<number | null>(device.platform.prepareInstall, 7);
    device.world.foreground = false;
    const installing = device.leave(controller);
    await device.wake();
    await reached(device.platform.prepareInstall);
    device.world.busy = true;
    release();
    await installing;
    expect(device.platform.commitInstall).not.toHaveBeenCalled();
    expect(device.platform.abandonInstall).toHaveBeenCalledWith(7);
    expect(controller.getState().attempted).toBeNull();
  });

  it("装前发现换了取消过的版本，不装也不自己反复重试", async () => {
    const device = phone({ dismissed: 102 });
    const controller = await downloaded(device);
    device.world.published = 102;
    await device.leaveFor(controller);
    await vi.waitFor(() => expect(controller.getState().activity).toBe("idle"));
    expect(device.platform.delay).not.toHaveBeenCalled();
    expect(device.platform.prepareInstall).not.toHaveBeenCalled();
  });

  it("旧的会话被新一次离开顶掉而出错，不挡住新的安装", async () => {
    const device = phone();
    const controller = await downloaded(device);
    let fail!: (error: Error) => void;
    device.platform.prepareInstall.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );
    let release!: () => void;
    const flushed = new Promise<void>((resolve) => {
      release = resolve;
    });
    device.world.foreground = false;
    const first = device.leave(controller);
    await device.wake();
    await reached(device.platform.prepareInstall);
    device.platform.flushPendingWrites.mockImplementationOnce(() => flushed);
    const second = device.leave(controller);
    await device.wake();
    await reached(device.platform.flushPendingWrites, 2);
    fail(new Error("session abandoned"));
    await first;
    release();
    await second;
    expect(device.platform.commitInstall).toHaveBeenCalledTimes(1);
  });

  it("系统不给免确认时记为试过，不反复写会话", async () => {
    const device = phone();
    const controller = await downloaded(device);
    device.platform.prepareInstall.mockResolvedValue(null);
    await device.leaveFor(controller);
    await device.leaveFor(controller);
    expect(device.platform.prepareInstall).toHaveBeenCalledTimes(1);
    expect(device.platform.commitInstall).not.toHaveBeenCalled();
    expect(controller.getState().attempted).toBe(101);
  });
});

describe("换来源", () => {
  const backup = "https://backup.example.ts.net/apk/latest.json";

  it("本机写盘失败直接报错，不换来源", async () => {
    const device = phone();
    device.world.urls = [URL, backup];
    device.platform.download.mockRejectedValueOnce(new Error("no space left"));
    await expect(device.restart().check(true)).rejects.toThrow("no space left");
    expect(device.platform.loadManifest).toHaveBeenCalledTimes(1);
  });

  it("查的途中电脑连上，为它补查一次且只一次", async () => {
    const device = phone();
    device.platform.loadManifest.mockImplementation(async () => {
      device.world.urls = [URL, backup];
      return null;
    });
    await expect(device.restart().check(false)).resolves.toEqual({ kind: "unreachable" });
    expect(device.platform.loadManifest.mock.calls.map((call) => call[0])).toEqual([
      URL,
      URL,
      backup,
    ]);
  });
});
