import { describe, expect, it } from "vite-plus/test";

import {
  type ApkIntegrity,
  apkJobTag,
  type ApkManifest,
  apkPackageName,
  type ApkTarget,
  parseReadyApk,
  RELEASE_MANIFEST_URL,
} from "./apkUpdate.cn";
import {
  type ApkProgress,
  type ApkUpdatePlatform,
  createApkUpdateController,
} from "./apkUpdateController.cn";

const COMPUTER = "https://host.example.ts.net/apk/latest.json";
const LAPTOP = "https://laptop.example.ts.net/apk/latest.json";
const STARTED = { bytes: 0, total: -1, waiting: null } as const;
/** 有网却连不上，系统在等重试。 */
const STUCK = { bytes: 0, total: -1, waiting: "retry" } as const;

const integrity = (letter = "a", size = 3): ApkIntegrity => ({ size, sha256: letter.repeat(64) });
const release = (versionCode: number, content: ApkIntegrity | null = integrity()): ApkManifest => ({
  file: `yuezhan-${versionCode}.apk`,
  versionCode,
  integrity: content,
});
const target = (versionCode: number, fields: Partial<ApkTarget> = {}): ApkTarget => ({
  versionCode,
  integrity: integrity(),
  source: "github",
  url: RELEASE_MANIFEST_URL.replace("latest.json", `yuezhan-${versionCode}.apk`),
  ...fields,
});
const fromComputer = (versionCode: number, content: ApkIntegrity | null = integrity()) =>
  target(versionCode, {
    integrity: content,
    source: "computer",
    url: COMPUTER.replace("latest.json", `yuezhan-${versionCode}.apk`),
  });

/** 26122907 写在系统任务上的身份，照抄它的字段和顺序；自动下的 `manual` 为假。 */
const legacyTag = ({ versionCode, integrity: content, source, url }: ApkTarget, manual: boolean) =>
  `t3-apk-update/1 ${JSON.stringify({ versionCode, integrity: content, source, url, manual })}`;
/** 26122907 的设置文件。 */
const legacyDisk = (autoUpdate: boolean, ready: ApkTarget | null = null) =>
  JSON.stringify({
    autoUpdate,
    ready: ready && { ...ready, manual: false },
    attempted: 0,
    dismissed: 0,
  });

// oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- 不是等时间：假手机的步骤全是微任务，到下一个宏任务就全部落定
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

type Step = "read" | "digest" | "save";

/** `local` 是系统记下的本机错误；`Error` 是下完之后挪包出错，系统记录还在。 */
type Ending = "done" | "failed" | "local" | Error;

interface Job {
  readonly target: ApkTarget;
  progress: ApkProgress;
  /** 系统记下的结局，没人来收就一直留着。 */
  ended: { readonly result: Ending; readonly content: ApkIntegrity } | null;
  watcher: {
    readonly end: (result: "done" | "failed" | "cancelled" | Error) => void;
    readonly progress: (progress: ApkProgress) => void;
  } | null;
}

/**
 * 假手机：系统下载任务、缓存、设置文件和装好的版本都在进程外，`boot` 换一个新进程。
 * `hold` 让某一步停在半路，用来插进别的事件。
 */
function createPhone(disk: string | null = null) {
  const world = {
    releases: true,
    installed: 100,
    github: release(101) as ApkManifest | null,
    computers: new Map<string, ApkManifest | null>(),
    saves: true,
    disk,
    jobs: new Map<string, Job>(),
    files: new Map<string, ApkIntegrity>(),
    asked: [] as string[],
    enqueued: [] as ApkTarget[],
    onAsk: (_url: string) => {},
    onRead: (_url: string, _manifest: ApkManifest | null) => {},
    onEnqueue: (_target: ApkTarget) => {},
  };
  const held = new Map<Step, { readonly wait: Promise<void>; readonly release: () => void }>();
  let process = { alive: false };

  function kill() {
    process.alive = false;
    for (const job of world.jobs.values()) job.watcher = null;
  }

  /** 有人盯着的任务结束时收尾：挪包、移除系统记录、报结果。 */
  function collect(tag: string, job: Job) {
    if (!job.ended || !job.watcher) return;
    const { result, content } = job.ended;
    if (result instanceof Error) {
      job.ended = { result: "done", content };
      job.watcher.end(result);
      return;
    }
    if (result === "done") world.files.set(apkPackageName(job.target), content);
    world.jobs.delete(tag);
    job.watcher.end(result === "local" ? new Error("no space left") : result);
  }

  function boot() {
    kill();
    const mine: typeof process = { alive: true };
    process = mine;
    /** 进程没了，路上的步骤就停在原地。 */
    const alive = <T>(work: Promise<T>) =>
      new Promise<T>((resolve, reject) => {
        work.then(
          (value) => void (mine.alive && resolve(value)),
          (error) => void (mine.alive && reject(error)),
        );
      });
    const step = (name: Step) => held.get(name)?.wait ?? Promise.resolve();
    let queue: Promise<unknown> = Promise.resolve();
    /** 原生调用按先后顺序执行。 */
    const native = <T>(work: () => T): Promise<T> => {
      const next = queue.then(() => (mine.alive ? work() : new Promise<never>(() => {})));
      queue = next.catch(() => {});
      return next;
    };

    const platform: ApkUpdatePlatform = {
      releases: world.releases,
      computerUrls: () => [...world.computers.keys()],
      installedBuild: () => String(world.installed),
      loadManifest: (url, signal) => {
        const manifest = url === RELEASE_MANIFEST_URL ? world.github : world.computers.get(url);
        world.asked.push(url);
        world.onAsk(url);
        return alive(
          step("read").then(() => {
            if (signal.aborted || !mine.alive) return null;
            world.onRead(url, manifest ?? null);
            return manifest ?? null;
          }),
        );
      },
      packageFile: (name) => ({
        uri: name,
        get exists() {
          return world.files.has(name);
        },
        get size() {
          return world.files.get(name)?.size ?? 0;
        },
        digest: () => {
          const content = world.files.get(name);
          return alive(step("digest").then(() => content?.sha256 ?? ""));
        },
        delete: () => void world.files.delete(name),
      }),
      jobs: () => [...world.jobs.keys()],
      prune: (keep, file) =>
        alive(
          native(() => {
            for (const [tag, job] of world.jobs) {
              if (keep && tag === apkJobTag(keep)) continue;
              world.jobs.delete(tag);
              job.watcher?.end("cancelled");
            }
            for (const name of world.files.keys()) {
              if (!file || name !== apkPackageName(file)) world.files.delete(name);
            }
          }),
        ),
      download: (wanted, progress) =>
        alive(
          native(() => {
            const tag = apkJobTag(wanted);
            if (!world.jobs.has(tag)) {
              world.onEnqueue(wanted);
              world.enqueued.push(wanted);
              world.jobs.set(tag, {
                target: wanted,
                progress: STARTED,
                ended: null,
                watcher: null,
              });
            }
            const job = world.jobs.get(tag)!;
            // 包一层，免得排队的下一个调用等到下载结束。
            const ended = new Promise<"done" | "failed" | "cancelled">((resolve, reject) => {
              job.watcher = {
                end: (result) => (result instanceof Error ? reject(result) : resolve(result)),
                progress,
              };
            });
            // 和原生一致：接上时还没结束的先报一次进度，早已结束的直接给结局。
            if (job.ended) collect(tag, job);
            else progress(job.progress);
            return { ended };
          }).then(({ ended }) => ended),
        ),
      loadReady: () => (world.disk === null ? null : parseReadyApk(world.disk)),
      saveReady: (ready) =>
        alive(
          step("save").then(() => {
            if (!world.saves) throw new Error("disk full");
            world.disk = JSON.stringify({ ready });
          }),
        ),
    };
    return createApkUpdateController(platform);
  }

  return {
    world,
    boot,
    kill,
    ready: () => (world.disk === null ? null : parseReadyApk(world.disk)),
    job: () => [...world.jobs.values()].map((job) => job.target),
    /** 往系统里放一个别的版本或上个进程留下的任务。 */
    leaveJob(tag: string, item: ApkTarget, progress: ApkProgress = STARTED) {
      world.jobs.set(tag, { target: item, progress, ended: null, watcher: null });
    },
    hold(name: Step) {
      let release = () => {};
      const wait = new Promise<void>((resolve) => (release = resolve));
      held.set(name, { wait, release });
    },
    async release(name: Step) {
      const gate = held.get(name);
      held.delete(name);
      gate?.release();
      await settle();
    },
    holding: () => [...held.keys()],
    /** 唯一的系统任务结束；进程不在时，等下一个进程来收。 */
    async finish(result: Ending = "done", content?: ApkIntegrity) {
      const [entry] = world.jobs;
      if (!entry) throw new Error("没有系统任务");
      const [tag, job] = entry;
      job.ended = { result, content: content ?? job.target.integrity ?? integrity("z") };
      collect(tag, job);
      await settle();
    },
    async progress(progress: ApkProgress) {
      for (const job of world.jobs.values()) {
        job.progress = progress;
        job.watcher?.progress(progress);
      }
      await settle();
    },
  };
}

type Phone = ReturnType<typeof createPhone>;

/** 重启应用，等启动时的对账落定。 */
async function restart(phone: Phone) {
  const controller = phone.boot();
  controller.getState();
  await settle();
  return controller;
}

/** 用户点了检查，读到新版，正在下。 */
async function downloading(phone: Phone) {
  const controller = phone.boot();
  const checked = controller.check();
  checked.catch(() => {});
  await settle();
  return { controller, checked };
}

/** 已经下好、待装。 */
async function downloaded(phone: Phone) {
  const { controller, checked } = await downloading(phone);
  await phone.finish();
  await expect(checked).resolves.toEqual({ kind: "ready" });
  return controller;
}

/** 核对这段时间没有联网，也没有新建下载。 */
async function quiet(phone: Phone, work: () => Promise<unknown>) {
  const before = [phone.world.asked.length, phone.world.enqueued.length];
  await work();
  await settle();
  expect([phone.world.asked.length, phone.world.enqueued.length]).toEqual(before);
}

describe("只有用户点了才检查和下载", () => {
  it("冷启动、离开、回来、重启都不读清单、不下载，点了才读", async () => {
    for (const disk of [null, "{", legacyDisk(true), legacyDisk(false)]) {
      const phone = createPhone(disk);
      phone.world.computers.set(COMPUTER, release(102));
      let controller = await restart(phone);
      await quiet(phone, async () => {
        controller.leave();
        controller = await restart(phone);
      });
      expect(phone.world.asked).toEqual([]);
      expect(controller.getState()).toMatchObject({ phase: "idle", target: null });
      void controller.check();
      await settle();
      expect(phone.world.asked).toEqual([RELEASE_MANIFEST_URL]);
      expect(phone.job()).toEqual([target(101)]);
    }
  });

  it("下好以后发布了新版：离开、重启都不换，用户再查一次才换", async () => {
    const phone = createPhone();
    await downloaded(phone);
    phone.world.github = release(102);
    let controller = await restart(phone);
    await quiet(phone, async () => {
      controller.leave();
      controller = await restart(phone);
    });
    expect(controller.getState()).toMatchObject({ phase: "ready", target: target(101) });
    const checked = controller.check();
    await settle();
    expect(phone.job()).toEqual([target(102)]);
    expect(phone.world.files.size).toBe(0);
    await phone.finish();
    await expect(checked).resolves.toEqual({ kind: "ready" });
  });

  it("下载途中发布了新版：接着下原来的包，忽略重复点击", async () => {
    const phone = createPhone();
    await downloading(phone);
    phone.world.github = release(102);
    const controller = await restart(phone);
    await quiet(phone, async () => void controller.check());
    await phone.finish();
    expect(controller.getState()).toMatchObject({ phase: "ready", target: target(101) });
  });

  it("没有新版时报当前版本；读不到清单时报连不上", async () => {
    const phone = createPhone();
    phone.world.github = release(100);
    const controller = phone.boot();
    await expect(controller.check()).resolves.toEqual({ kind: "current" });
    expect(controller.getState()).toMatchObject({ phase: "idle", current: 100 });
    phone.world.github = null;
    await expect(controller.check()).resolves.toEqual({ kind: "unreachable" });
    expect(phone.world.enqueued).toEqual([]);
  });

  it("下好后再查：没变、读不到或取消都留着包；GitHub 撤回就清掉", async () => {
    const phone = createPhone();
    const controller = await downloaded(phone);
    await expect(controller.check()).resolves.toEqual({ kind: "ready-later" });
    phone.world.github = null;
    await expect(controller.check()).resolves.toEqual({ kind: "unreachable" });
    phone.world.github = release(102);
    phone.hold("read");
    const cancelled = controller.check();
    await controller.cancel();
    await phone.release("read");
    await expect(cancelled).resolves.toEqual({ kind: "cancelled" });
    expect(controller.getState()).toMatchObject({ phase: "ready", target: target(101) });
    expect(phone.world.files.size).toBe(1);

    phone.world.github = release(100);
    await expect(controller.check()).resolves.toEqual({ kind: "current" });
    expect(controller.getState()).toMatchObject({ phase: "idle", target: null });
    expect(phone.world.files.size + phone.world.enqueued.length).toBe(1);
  });
});

describe("从 26122907 升级", () => {
  it("遗留的自动任务不论开关都移除，不联网；用户点过的接着原进度下", async () => {
    for (const autoUpdate of [true, false]) {
      const auto = createPhone(legacyDisk(autoUpdate));
      auto.leaveJob(legacyTag(target(101), false), target(101));
      const cleaned = await restart(auto);
      expect(cleaned.getState()).toMatchObject({ phase: "idle", target: null });
      expect(auto.world.jobs.size).toBe(0);

      const manual = createPhone(legacyDisk(autoUpdate));
      const progress = { bytes: 2, total: 3, waiting: null };
      manual.leaveJob(legacyTag(target(101), true), target(101), progress);
      manual.world.github = release(102);
      const resumed = await restart(manual);
      expect(resumed.getState()).toMatchObject({ phase: "downloading", progress });
      await manual.finish();
      expect(resumed.getState()).toMatchObject({ phase: "ready", target: target(101) });
      expect([...auto.world.asked, ...manual.world.asked]).toEqual([]);
      expect([...auto.world.enqueued, ...manual.world.enqueued]).toEqual([]);
    }
  });

  it("自动和手动任务都在时只留手动的", async () => {
    const phone = createPhone(legacyDisk(true));
    phone.leaveJob(legacyTag(target(102), false), target(102));
    phone.leaveJob(legacyTag(target(101), true), target(101));
    await restart(phone);
    expect(phone.job()).toEqual([target(101)]);
  });

  it("它已经下好的包留着等用户点，设置文件之后不再带开关", async () => {
    for (const autoUpdate of [true, false]) {
      const phone = createPhone(legacyDisk(autoUpdate, target(101)));
      phone.world.files.set(apkPackageName(target(101)), integrity());
      phone.leaveJob(legacyTag(target(102), false), target(102));
      const controller = await restart(phone);
      expect(controller.getState()).toMatchObject({ phase: "ready", target: target(101) });
      expect(phone.world.jobs.size + phone.world.asked.length).toBe(0);
      expect(phone.world.files.size).toBe(1);
      await expect(controller.check()).resolves.toEqual({ kind: "ready-later" });
      phone.world.github = null;
      phone.world.computers.set(COMPUTER, release(100));
      await expect(controller.check()).resolves.toEqual({ kind: "ready-later" });
      await expect(controller.redownload(controller.getState().target!)).resolves.toEqual({
        kind: "ready",
      });
      expect(phone.world.enqueued).toEqual([]);
      expect(JSON.parse(phone.world.disk!)).toEqual({ ready: target(101) });
    }
  });

  it("包已不在、版本已经装上的记录不当成待装，残留的包一并清掉", async () => {
    const missing = createPhone(legacyDisk(true, target(101)));
    const installed = createPhone(legacyDisk(true, target(101)));
    installed.world.installed = 101;
    installed.world.files.set(apkPackageName(target(101)), integrity());
    for (const phone of [missing, installed]) {
      expect((await restart(phone)).getState()).toMatchObject({ phase: "idle", target: null });
      expect(phone.world.files.size).toBe(0);
    }
  });

  it("认不出的系统任务移除", async () => {
    const phone = createPhone();
    for (const tag of ["t3-apk-update:wifi", "t3-apk-update/1 {"]) {
      phone.leaveJob(tag, target(101));
    }
    await restart(phone);
    expect(phone.world.jobs.size).toBe(0);
  });
});

describe("下载和续传", () => {
  it("页面离开不影响下载，回来读到真实进度；期间离开过就只等用户点安装", async () => {
    for (const leaves of [false, true]) {
      const phone = createPhone();
      const { controller, checked } = await downloading(phone);
      controller.subscribe(() => {})();
      if (leaves) controller.leave();
      await phone.progress({ bytes: 57, total: 100, waiting: null });
      expect(controller.getState()).toMatchObject({
        phase: "downloading",
        progress: { bytes: 57 },
      });
      await phone.finish();
      await expect(checked).resolves.toEqual({ kind: leaves ? "ready-later" : "ready" });
      expect(phone.ready()).toEqual(target(101));
    }
  });

  it("断网时留着原任务和进度，恢复后接着下", async () => {
    const phone = createPhone();
    const { controller, checked } = await downloading(phone);
    for (const waiting of ["network", "retry", null] as const) {
      await phone.progress({ bytes: 2, total: 3, waiting });
      expect(controller.getState()).toMatchObject({ progress: { bytes: 2, waiting } });
    }
    await phone.finish();
    await expect(checked).resolves.toEqual({ kind: "ready" });
    expect(phone.world.enqueued).toHaveLength(1);
  });

  it("进程重启后接着同一个任务下，下好的包重启后直接可装，都不联网检查", async () => {
    const phone = createPhone();
    await downloading(phone);
    await phone.progress({ bytes: 2, total: 3, waiting: null });
    await quiet(phone, async () => {
      expect((await restart(phone)).getState()).toMatchObject({ progress: { bytes: 2 } });
      await phone.finish();
      expect((await restart(phone)).getState()).toMatchObject({
        phase: "ready",
        target: target(101),
      });
    });
  });

  it("进程不在时下完，重启后直接收下；挪完包没来得及清的记录也清掉", async () => {
    for (const moved of [false, true]) {
      const phone = createPhone();
      await downloading(phone);
      phone.kill();
      await phone.finish();
      if (moved) phone.world.files.set(apkPackageName(target(101)), integrity());
      await quiet(phone, async () => {
        expect((await restart(phone)).getState().phase).toBe("ready");
      });
      expect(phone.world.jobs.size).toBe(0);
      expect(phone.world.files.size).toBe(1);
    }
  });

  it("核对上次的包途中取消又重新检查，不误删新的任务", async () => {
    const phone = createPhone();
    await downloading(phone);
    phone.kill();
    await phone.finish();
    phone.world.files.set(apkPackageName(target(101)), integrity());
    phone.hold("digest");
    const controller = await restart(phone);
    await controller.cancel();
    phone.world.github = release(102);
    void controller.check();
    await settle();
    await phone.release("digest");
    expect(phone.job()).toEqual([target(102)]);
  });

  it("进程不在时就失败了：重启后回到空闲，不重下也不找电脑，等用户再点", async () => {
    for (const result of ["failed", "local"] as const) {
      const phone = createPhone();
      phone.world.computers.set(COMPUTER, release(101));
      await downloading(phone);
      phone.kill();
      await phone.finish(result);
      const controller = phone.boot();
      await quiet(phone, async () => controller.getState());
      expect(controller.getState()).toMatchObject({ phase: "idle", target: null });
      expect(phone.world.jobs.size).toBe(0);
      void controller.check();
      await settle();
      expect(phone.job()).toEqual([target(101)]);
    }
  });

  it("什么都没存下，手动任务重启后也接得回来、能取消", async () => {
    const phone = createPhone();
    phone.world.saves = false;
    await downloading(phone);
    const controller = await restart(phone);
    expect(controller.getState().phase).toBe("downloading");
    await controller.cancel();
    expect(phone.world.jobs.size).toBe(0);
    expect(phone.world.enqueued).toHaveLength(1);
  });

  it("下完正在核对时进程被杀，重启后仍记得这个包", async () => {
    const phone = createPhone();
    await downloading(phone);
    phone.hold("digest");
    await phone.finish();
    expect(phone.boot().getState()).toMatchObject({ phase: "ready", target: target(101) });
  });

  it("内容核对不过不进待装状态，也不留下包和任务", async () => {
    for (const content of [integrity("b"), integrity("a", 2)]) {
      const phone = createPhone();
      const { controller, checked } = await downloading(phone);
      await phone.finish("done", content);
      await expect(checked).resolves.toEqual({ kind: "corrupt" });
      expect(controller.getState()).toMatchObject({ phase: "idle", target: null });
      expect(phone.world.files.size + phone.world.jobs.size).toBe(0);
    }
  });

  it("本机写盘失败直接报错，不换来源，系统任务也移除", async () => {
    const phone = createPhone();
    phone.world.computers.set(COMPUTER, release(101));
    const { controller, checked } = await downloading(phone);
    await phone.finish(new Error("no space left"));
    await expect(checked).rejects.toThrow("no space left");
    expect(phone.world.asked).toEqual([RELEASE_MANIFEST_URL]);
    expect(phone.world.jobs.size).toBe(0);
    expect(controller.getState()).toMatchObject({ phase: "idle", target: null });
  });

  it("用户点安装时缓存包坏了就重新下，没坏直接用", async () => {
    const phone = createPhone();
    const controller = await downloaded(phone);
    const again = () => controller.redownload(controller.getState().target!);
    await expect(again()).resolves.toEqual({ kind: "ready" });
    expect(phone.world.enqueued).toHaveLength(1);
    phone.world.files.set(apkPackageName(target(101)), integrity("b"));
    void again();
    await settle();
    expect(phone.job()).toEqual([target(101)]);
    expect(phone.world.enqueued).toHaveLength(2);
    await expect(controller.redownload(target(100))).resolves.toEqual({ kind: "cancelled" });
  });
});

describe("取消", () => {
  it("下载、等网络时取消，任务和进度都删掉，重启也不回来；再点可以重下", async () => {
    for (const waiting of ["network", null] as const) {
      const phone = createPhone();
      const { controller, checked } = await downloading(phone);
      await phone.progress({ bytes: 1, total: 3, waiting });
      await controller.cancel();
      await expect(checked).resolves.toEqual({ kind: "cancelled" });
      expect(phone.world.jobs.size).toBe(0);
      const again = await restart(phone);
      expect(again.getState()).toMatchObject({ phase: "idle", target: null });
      void again.check();
      await settle();
      expect(phone.job()).toEqual([target(101)]);
    }
  });

  it("读清单、核对坏缓存途中取消，不再开始下载", async () => {
    for (const moment of ["read", "digest"] as const) {
      const phone = createPhone();
      phone.hold("read");
      const { controller, checked } = await downloading(phone);
      // 启动时的对账已经清过缓存，这时放进去的坏包才会留到核对那一步。
      phone.world.files.set(apkPackageName(target(101)), integrity("b"));
      if (moment === "digest") {
        phone.hold("digest");
        await phone.release("read");
        expect(controller.getState().phase).toBe("verifying");
      }
      await controller.cancel();
      await phone.release(moment);
      await expect(checked).resolves.toEqual({ kind: "cancelled" });
      expect(phone.world.enqueued).toEqual([]);
      expect(controller.getState()).toMatchObject({ phase: "idle", checking: false });
    }
  });
});

describe("电脑来源", () => {
  it("GitHub 用得了就不问电脑，用不了才从电脑下", async () => {
    const phone = createPhone();
    phone.world.computers.set(COMPUTER, release(102));
    await downloading(phone);
    expect(phone.world.asked).toEqual([RELEASE_MANIFEST_URL]);

    const offline = createPhone();
    offline.world.github = null;
    offline.world.computers.set(COMPUTER, release(101));
    await downloading(offline);
    expect(offline.job()).toEqual([fromComputer(101)]);
  });

  it("等 GitHub 超时期间电脑才连上，这次点击也用得上", async () => {
    const phone = createPhone();
    phone.world.github = null;
    phone.hold("read");
    void phone.boot().check();
    phone.world.computers.set(COMPUTER, release(101));
    await phone.release("read");
    expect(phone.job()).toEqual([fromComputer(101)]);
  });

  it("没有摘要的旧包不复用：再点一次重新下", async () => {
    const phone = createPhone();
    phone.world.github = null;
    phone.world.computers.set(COMPUTER, release(101, null));
    const controller = await downloaded(phone);
    void controller.redownload(controller.getState().target!);
    await settle();
    expect(phone.world.enqueued).toHaveLength(2);
  });

  it("非品牌构建从不请求 GitHub，手动下载同样续传；认不得的 GitHub 任务移除", async () => {
    const phone = createPhone();
    phone.world.releases = false;
    phone.world.computers.set(COMPUTER, release(101));
    phone.leaveJob(legacyTag(target(101), true), target(101));
    const controller = await restart(phone);
    expect(phone.world.jobs.size).toBe(0);
    void controller.check();
    await settle();
    const second = await restart(phone);
    await phone.finish();
    expect(second.getState()).toMatchObject({ phase: "ready", target: fromComputer(101) });
    expect(phone.world.enqueued).toHaveLength(1);
    expect(phone.world.asked).toEqual([COMPUTER]);
  });
});

describe("GitHub 的包下不来时改从电脑下", () => {
  const backup = (manifestUrl = COMPUTER, tried = [COMPUTER]) =>
    target(101, {
      url: manifestUrl.replace("latest.json", "yuezhan-101.apk"),
      tried,
    });
  const STOPS = ["下载失败", "等重试"] as const;

  /** 点了检查，GitHub 清单读得到、包下不来。 */
  async function blocked(
    stop: (typeof STOPS)[number],
    computers: Record<string, ApkManifest | null>,
  ) {
    const phone = createPhone();
    for (const [url, manifest] of Object.entries(computers)) {
      phone.world.computers.set(url, manifest);
    }
    const started = await downloading(phone);
    await (stop === "等重试" ? phone.progress(STUCK) : phone.finish("failed"));
    return { phone, ...started };
  }

  it("下载失败或 0 字节等重试都改从电脑下，仍记 GitHub 来源，这次点击等到的是新地址的结果", async () => {
    for (const stop of STOPS) {
      for (const content of [integrity(), null]) {
        const { phone, controller, checked } = await blocked(stop, {
          [COMPUTER]: release(101, content),
        });
        expect(phone.job()).toEqual([backup()]);
        expect(controller.getState()).toMatchObject({ phase: "downloading", target: backup() });
        await phone.finish();
        await expect(checked).resolves.toEqual({ kind: "ready" });
      }
    }
  });

  it("电脑清单没写摘要时，下到的内容仍按 GitHub 的核对", async () => {
    const { phone, checked } = await blocked("下载失败", { [COMPUTER]: release(101, null) });
    await phone.finish("done", integrity("b"));
    await expect(checked).resolves.toEqual({ kind: "corrupt" });
    expect(phone.world.files.size + phone.world.jobs.size).toBe(0);
  });

  it("电脑版本不同、摘要不同、读不到或没有电脑：失败照报，等重试的接着等、可以取消", async () => {
    for (const manifest of [
      release(102),
      release(100),
      release(101, integrity("b")),
      release(101, integrity("a", 4)),
      null,
      undefined,
    ]) {
      const computers: Record<string, ApkManifest | null> =
        manifest === undefined ? {} : { [COMPUTER]: manifest };
      const failed = await blocked("下载失败", computers);
      await expect(failed.checked).resolves.toEqual({ kind: "download-failed" });
      expect(failed.phone.world.jobs.size).toBe(0);

      const waiting = await blocked("等重试", computers);
      await waiting.phone.progress(STUCK);
      expect(waiting.phone.job()).toEqual([target(101)]);
      await waiting.controller.cancel();
      await expect(waiting.checked).resolves.toEqual({ kind: "cancelled" });
      expect(waiting.phone.world.jobs.size).toBe(0);
      for (const { phone } of [failed, waiting]) {
        expect(phone.world.enqueued).toHaveLength(1);
        expect(phone.world.asked.filter((url) => url === COMPUTER).length).toBeLessThanOrEqual(1);
      }
    }
  });

  it("等重试期间电脑才连上，也用得上", async () => {
    const { phone } = await blocked("等重试", {});
    phone.world.computers.set(COMPUTER, release(101));
    await phone.progress(STUCK);
    expect(phone.job()).toEqual([backup()]);
  });

  it("换源途中取消：迟到的电脑清单不再开始下载", async () => {
    for (const stop of STOPS) {
      const phone = createPhone();
      phone.world.computers.set(COMPUTER, release(101));
      const { controller, checked } = await downloading(phone);
      phone.hold("read");
      await (stop === "等重试" ? phone.progress(STUCK) : phone.finish("failed"));
      await controller.cancel();
      await phone.release("read");
      await expect(checked).resolves.toEqual({ kind: "cancelled" });
      expect(controller.getState()).toMatchObject({ phase: "idle", target: null });
      expect(phone.world.enqueued).toHaveLength(1);
      expect(phone.world.jobs.size).toBe(0);
    }
  });

  it("问电脑期间 GitHub 那边开始下了就不换，之后断网也接着续传；真失败了再用上问到的地址", async () => {
    const phone = createPhone();
    phone.world.computers.set(COMPUTER, release(101));
    await downloading(phone);
    phone.hold("read");
    await phone.progress(STUCK);
    await phone.progress({ bytes: 1, total: 3, waiting: null });
    await phone.release("read");
    for (const waiting of ["retry", "network"] as const) {
      await phone.progress({ bytes: 1, total: 3, waiting });
      expect(phone.job()).toEqual([target(101)]);
    }
    await phone.finish("failed");
    expect(phone.job()).toEqual([backup()]);
    expect(phone.world.asked.filter((url) => url === COMPUTER)).toHaveLength(1);
  });

  it("只是没有网络时不问电脑", async () => {
    const phone = createPhone();
    phone.world.computers.set(COMPUTER, release(101));
    await downloading(phone);
    await phone.progress({ bytes: 0, total: -1, waiting: "network" });
    expect(phone.world.asked).toEqual([RELEASE_MANIFEST_URL]);
  });

  it("换源后杀进程，重启接回同一个任务；每台电脑最多试一次，都失败就不留任务", async () => {
    for (const stop of STOPS) {
      const { phone } = await blocked(stop, {
        [COMPUTER]: release(101),
        [LAPTOP]: release(101),
      });
      expect(phone.job()).toEqual([backup()]);
      const again = async (fails: () => Promise<void>) => {
        const controller = await restart(phone);
        await fails();
        return controller;
      };
      await again(() => (stop === "等重试" ? phone.progress(STUCK) : phone.finish("failed")));
      expect(phone.job()).toEqual([backup(LAPTOP, [COMPUTER, LAPTOP])]);
      const last = await again(() => phone.finish("failed"));
      expect(last.getState()).toMatchObject({ phase: "idle", target: null });
      expect(phone.world.jobs.size).toBe(0);
      expect(phone.world.enqueued.map((item) => item.url)).toEqual([
        target(101).url,
        backup().url,
        backup(LAPTOP).url,
      ]);
    }
  });
});

/** 固定种子的伪随机数（mulberry32），同一个种子永远走出同一串事件。 */
function createRandom(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return {
    chance: (odds: number) => next() < odds,
    pick: <T>(items: ReadonlyArray<T>): T => items[Math.floor(next() * items.length)]!,
  };
}

const GITHUB = RELEASE_MANIFEST_URL.replace("latest.json", "");
const RUNS = 3000;
const STEPS = 60;

/** 同一份内容：版本、大小、摘要都一样。 */
const contentOf = (item: { versionCode: number; integrity: ApkIntegrity | null }) =>
  `${item.versionCode}/${item.integrity?.size}/${item.integrity?.sha256[0]}`;

/** 跑一串随机事件，每步都核对不变量；返回这一轮走到过哪些情形。 */
async function replay(seed: number): Promise<Set<string>> {
  const random = createRandom(seed);
  const phone = createPhone();
  const { world } = phone;
  const reached = new Set<string>();
  const trace: string[] = [];
  /** 回调里抛的错会被控制器当成下载失败接住，所以先记下，每步结束再抛。 */
  const broken: string[] = [];
  const fail = (rule: string) => void broken.push(rule);
  const verify = () => {
    if (broken.length === 0) return;
    throw new Error(
      `种子 ${seed}，第 ${trace.length} 步：${broken.join("；")}\n${trace.join(" → ")}`,
    );
  };

  /** 旁观者自己记的账，不看控制器怎么想。 */
  let known: ApkManifest | null = null;
  /** 还没有结果的点击，值是点了之后有没有离开过。 */
  const clicks = new Map<symbol, { left: boolean }>();
  /** 下载过、之后没有任何理由作废的包。 */
  const valid = new Set<string>();
  /** 这一步有没有允许目标消失或换掉的理由。 */
  let excused = false;
  /** 当前目标已经注定下不成，可能要再等几步才被丢掉。 */
  let doomed = false;
  let unsaved = false;
  let previous: ApkTarget | null = null;
  /** GitHub 的任务一个字节都没下到、在等重试。 */
  let stuck = false;
  /** 进程不在时已经失败；用户再点之前什么都不能下。 */
  let dead = false;
  /** 同一次点击里已经下载过的电脑地址；目标换了就是新的一次。 */
  const used = new Set<string>();
  let usedFor: string | null = null;

  world.onAsk = (url) => {
    if (clicks.size > 0) return;
    if (url === RELEASE_MANIFEST_URL) fail("用户没点就读 GitHub 清单");
    else if (dead || !previous || previous.source !== "github") fail("用户没点就问电脑");
  };
  world.onRead = (url, manifest) => {
    if (manifest === null) return;
    const { target: current, phase } = controller.getState();
    // 替 GitHub 的包找备用地址，不改变该追哪个包。
    if (current && phase !== "ready") return;
    if (current && contentOf(manifest) !== contentOf(current)) excused = true;
    if (!valid.has(contentOf(manifest))) valid.clear();
    if (url === RELEASE_MANIFEST_URL) known = manifest;
  };
  world.onEnqueue = (wanted) => {
    const content = contentOf(wanted);
    const backup = wanted.source === "github" && !wanted.url.startsWith(GITHUB);
    if (dead) fail("进程不在时已经失败，重启后又下");
    if (clicks.size === 0 && !backup) fail("用户没点就新建下载");
    if (valid.has(content) && !(backup && stuck)) fail(`${content} 没有失效却重复下载`);
    if (wanted.source === "github" && known && content !== contentOf(known)) {
      fail("下的不是最近一次读到的 GitHub 包");
    }
    if (backup) {
      if (used.has(wanted.url)) fail(`同一次点击里 ${wanted.url} 下了两次`);
      used.add(wanted.url);
      reached.add(stuck ? "等重试时改从电脑下" : "失败后改从电脑下");
    }
    if (world.jobs.size > 0) fail("旧任务还在就新建任务");
    stuck = false;
    valid.add(content);
  };

  let controller = phone.boot();
  const click = (start: () => ReturnType<typeof controller.check>) => {
    const id = Symbol("click");
    const mine = { left: false };
    clicks.set(id, mine);
    dead = false;
    start().then(
      ({ kind }) => {
        if (kind === "ready" && mine.left) fail("离开过还自动打开安装器");
        if (kind.startsWith("ready")) reached.add(kind);
        clicks.delete(id);
      },
      () => clicks.delete(id),
    );
  };
  const start = () => {
    controller = phone.boot();
    clicks.clear();
    if (unsaved) {
      valid.clear();
      // 设置文件里可能还是更早的一条记录。
      known = null;
      excused = true;
    }
    unsaved = false;
    controller.getState();
  };
  const manifests = [100, 101, 102, 103].flatMap((versionCode) => [
    release(versionCode),
    release(versionCode, integrity("b")),
    release(versionCode, integrity("a", 4)),
  ]);

  const events: Record<string, () => unknown> = {
    换清单: () => {
      world.github = random.pick(manifests);
    },
    GitHub断: () => {
      world.github = null;
    },
    换电脑清单: () => {
      world.computers.clear();
      for (const url of [COMPUTER, LAPTOP]) {
        // 一半情况和 GitHub 发布的一样，才走得到备用下载。
        const manifest = (random.chance(0.5) && world.github) || random.pick(manifests);
        if (random.chance(0.3)) continue;
        world.computers.set(url, random.chance(0.2) ? { ...manifest, integrity: null } : manifest);
      }
    },
    点检查: () => click(controller.check),
    点取消: () => {
      if (controller.getState().phase !== "ready") {
        excused = true;
        valid.clear();
      }
      clicks.clear();
      void controller.cancel().catch(() => {});
    },
    点安装: () => {
      const { target: current, phase, checking } = controller.getState();
      // 正在检查时点这一行是取消。
      if (!current || phase !== "ready" || checking) return;
      const cached = world.files.get(apkPackageName(current));
      if (cached && (!current.integrity || contentOf(current).endsWith(cached.sha256[0]!))) {
        // 系统安装器里也可能点了取消。
        if (random.chance(0.5)) return;
        world.installed = current.versionCode;
        excused = true;
        reached.add("装上");
        start();
        return;
      }
      used.clear();
      click(() => controller.redownload(current));
    },
    离开: () => {
      for (const item of clicks.values()) item.left = true;
      controller.leave();
    },
    下载进度: () => {
      stuck = false;
      return phone.progress({
        bytes: 1,
        total: 3,
        waiting: random.pick([null, "network", "retry"]),
      });
    },
    连不上: () => {
      stuck = true;
      return phone.progress(STUCK);
    },
    下完: async () => {
      if (![...world.jobs.values()][0]?.watcher) return;
      if (random.chance(0.75)) return phone.finish();
      excused = true;
      doomed = true;
      valid.clear();
      stuck = false;
      const result = random.pick(["bad", "failed", "local"] as const);
      reached.add(`下载${result}`);
      if (result === "bad") return phone.finish("done", integrity("x"));
      return phone.finish(result === "failed" ? "failed" : new Error("no space left"));
    },
    缓存损坏: () => {
      // 核对和复制之间那一瞬的损坏由系统安装器的签名校验兜底，不在这里管。
      if (phone.holding().includes("digest")) return;
      for (const name of world.files.keys()) world.files.set(name, integrity("y"));
      doomed = true;
      valid.clear();
    },
    写盘好坏: () => {
      world.saves = random.chance(0.8);
    },
    卡住一步: () => phone.hold(random.pick(["read", "digest", "save"] as const)),
    放行: async () => {
      for (const step of phone.holding()) await phone.release(step);
    },
    设置损坏: () => {
      world.disk = "{";
      unsaved = true;
      start();
    },
    杀进程: start,
  };
  /** 杀进程，系统任务在没人盯着时结束，再打开。 */
  events.进程不在时结束 = () => {
    if (world.jobs.size === 0) return;
    phone.kill();
    const result = random.pick(["done", "bad", "failed", "local", "moved"] as const);
    reached.add(`不在时${result}`);
    stuck = false;
    const [job] = phone.job();
    if (result === "moved") {
      world.files.set(apkPackageName(job!), job!.integrity ?? integrity("z"));
    } else if (result !== "done") {
      excused = true;
      doomed = true;
      valid.clear();
      dead = true;
    }
    const ended = result === "bad" || result === "moved" ? "done" : result;
    // 先记下结局，再启动。
    void phone.finish(ended, result === "bad" ? integrity("x") : undefined);
    start();
  };
  /** 换成 26122907 留下的现场：自动任务在跑，也许还有自动下好的包。 */
  events.遗留现场 = () => {
    phone.kill();
    const cached = random.chance(0.5) ? target(world.installed + 1) : null;
    world.jobs.clear();
    world.files.clear();
    if (cached) world.files.set(apkPackageName(cached), integrity());
    world.disk = legacyDisk(random.chance(0.5), cached);
    const queued = target(world.installed + 2);
    phone.leaveJob(legacyTag(queued, false), queued);
    known = null;
    unsaved = false;
    doomed = false;
    stuck = false;
    dead = true;
    valid.clear();
    if (cached) valid.add(contentOf(cached));
    previous = cached;
    reached.add("遗留现场");
    start();
  };
  const often = { 换清单: 2, 点检查: 4, 下完: 4, 放行: 3 };
  const names = Object.keys(events).flatMap((name) =>
    Array.from({ length: often[name as keyof typeof often] ?? 1 }, () => name),
  );

  start();
  for (let step = 0; step < STEPS; step += 1) {
    const name = random.pick(names);
    trace.push(name);
    await events[name]!();
    await settle();
    if (!world.saves || phone.holding().includes("save")) unsaved = true;

    const { target: current, phase } = controller.getState();
    if ((current === null) !== (phase === "idle")) fail(`目标和阶段对不上：${phase}`);
    // 核对缓存期间，上次没来得及移除的系统记录还在。
    const chased = phase === "downloading" || phase === "verifying";
    const expected = chased && current ? [apkJobTag(current)] : [];
    const jobs = [...world.jobs.keys()];
    if (jobs.length > 1 || jobs.some((tag) => !expected.includes(tag))) {
      fail(`有没人管的系统任务：${jobs.join()}，阶段 ${phase}`);
    }
    const chasing = current && contentOf(current);
    if (chasing !== usedFor) used.clear();
    usedFor = chasing;
    if (current?.source === "github" && known && chasing !== contentOf(known)) {
      fail("目标和最近一次读到的 GitHub 清单不符");
    }
    const kept = chasing === (previous && contentOf(previous));
    if (previous && !kept && !excused && !doomed) fail("用户要的包没了或被换掉");
    if (!kept) doomed = false;
    previous = current;
    if (current?.source === "computer") reached.add("电脑目标");
    excused = false;
    verify();
  }

  // 收尾：一切恢复正常后，用户点一下就拿得到新版。
  trace.push("恢复正常");
  for (const step of phone.holding()) await phone.release(step);
  world.saves = true;
  world.github = release(999, integrity("c"));
  excused = true;
  doomed = true;
  start();
  await settle();
  if (phone.job().some((job) => job.versionCode === 999)) fail("没点就下载了新版");
  void controller.cancel();
  await settle();
  let outcome: string | null = null;
  click(() =>
    controller.check().then((result) => {
      outcome = result.kind;
      return result;
    }),
  );
  await settle();
  if (phone.job()[0]?.versionCode !== 999) fail("点了检查却没有下载新版");
  verify();
  await phone.finish();
  if (outcome !== "ready" || phone.ready()?.versionCode !== 999) fail("新版没有下好待装");
  verify();
  return reached;
}

describe("随机事件顺序", () => {
  it(`${RUNS} 轮、每轮 ${STEPS} 步，每步都守住不变量`, async () => {
    const reached = new Set<string>();
    for (let seed = 1; seed <= RUNS; seed += 1) {
      for (const item of await replay(seed)) reached.add(item);
    }
    // 走不到这些情形，上面的不变量就白查了。
    expect([...reached].toSorted()).toEqual(
      [
        "电脑目标",
        "失败后改从电脑下",
        "等重试时改从电脑下",
        "下载bad",
        "下载failed",
        "下载local",
        "不在时done",
        "不在时bad",
        "不在时failed",
        "不在时local",
        "不在时moved",
        "遗留现场",
        "ready",
        "ready-later",
        "装上",
      ].toSorted(),
    );
  });
});
