import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  type ApkIntegrity,
  apkJobTag,
  type ApkManifest,
  apkPackageName,
  type ApkTarget,
  RELEASE_MANIFEST_URL,
} from "./apkUpdate.cn";
import {
  type ApkProgress,
  type ApkUpdatePlatform,
  type ApkUpdateSaved,
  createApkUpdateController,
  DEFAULT_SAVED,
  INSTALL_GRACE_MS,
  parseSaved,
} from "./apkUpdateController.cn";

const COMPUTER = "https://host.example.ts.net/apk/latest.json";
const LAPTOP = "https://laptop.example.ts.net/apk/latest.json";
/** 有网却连不上，系统在等重试。 */
const STUCK = { bytes: 0, total: -1, waiting: "retry" } as const;
const MINUTE = 60_000;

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
  manual: false,
  ...fields,
});

// oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- 不是等时间：假手机的步骤全是微任务，到下一个宏任务就全部落定
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

type Step = "read" | "digest" | "flush" | "prepare" | "save" | "commit";

/** `local` 是系统记下的本机错误；`Error` 是下完之后挪包出错，系统记录还在。 */
type Ending = "done" | "failed" | "local" | Error;

interface Job {
  readonly target: ApkTarget;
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
function createPhone(saved: Partial<ApkUpdateSaved> | string | null = null) {
  const world = {
    releases: true,
    installed: 100,
    github: release(101) as ApkManifest | null,
    computers: new Map<string, ApkManifest | null>(),
    visible: true,
    busy: false,
    permitted: true,
    saves: true,
    disk:
      typeof saved === "string" || saved === null
        ? saved
        : JSON.stringify({ ...DEFAULT_SAVED, ...saved }),
    jobs: new Map<string, Job>(),
    files: new Map<string, ApkIntegrity>(),
    commit: "needs-user" as "needs-user" | "failed" | "installed" | Error,
    asked: [] as string[],
    enqueued: [] as ApkTarget[],
    prepared: 0,
    submitted: [] as number[],
    abandoned: [] as number[],
    flush: async () => {},
    onRead: (_url: string, _manifest: ApkManifest | null) => {},
    onEnqueue: (_target: ApkTarget) => {},
    onPrepare: () => {},
    onSubmit: (_content: ApkIntegrity, _versionCode: number) => {},
  };
  const held = new Map<Step, { readonly wait: Promise<void>; readonly release: () => void }>();
  let graces: Array<() => void> = [];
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
    graces = [];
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
    /** 会话里装的是复制那一刻的内容。 */
    const prepared = new Map<number, { uri: string; content: ApkIntegrity }>();

    const platform: ApkUpdatePlatform = {
      releases: world.releases,
      computerUrls: () => [...world.computers.keys()],
      installedBuild: () => String(world.installed),
      loadManifest: (url, signal) => {
        const manifest = url === RELEASE_MANIFEST_URL ? world.github : world.computers.get(url);
        world.asked.push(url);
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
              world.jobs.set(tag, { target: wanted, ended: null, watcher: null });
            }
            const job = world.jobs.get(tag)!;
            // 包一层，免得排队的下一个调用等到下载结束。
            const ended = new Promise<"done" | "failed" | "cancelled">((resolve, reject) => {
              job.watcher = {
                end: (result) => (result instanceof Error ? reject(result) : resolve(result)),
                progress,
              };
            });
            collect(tag, job);
            return { ended };
          }).then(({ ended }) => ended),
        ),
      isVisible: () => world.visible,
      isBusy: () => world.busy,
      canAutoInstall: () => world.permitted,
      delay: (milliseconds) => {
        expect(milliseconds).toBe(INSTALL_GRACE_MS);
        return alive(new Promise<void>((resolve) => graces.push(resolve)));
      },
      flushPendingWrites: () => alive(step("flush").then(world.flush)),
      prepareInstall: (uri) => {
        world.onPrepare();
        const content = world.files.get(uri)!;
        return alive(
          step("prepare").then(() => {
            world.prepared += 1;
            prepared.set(world.prepared, { uri, content });
            return world.prepared;
          }),
        );
      },
      commitInstall: (session) =>
        alive(
          (async () => {
            if (world.visible) return "foreground" as const;
            const { uri, content } = prepared.get(session)!;
            const versionCode = Number(uri.split("-")[0]);
            world.onSubmit(content, versionCode);
            world.submitted.push(versionCode);
            await step("commit");
            if (world.commit instanceof Error) throw world.commit;
            if (world.commit !== "installed") return world.commit;
            world.installed = versionCode;
            mine.alive = false;
            return "failed" as const;
          })(),
        ),
      abandonInstall: (session) => alive(native(() => void world.abandoned.push(session))),
      load: () => (world.disk === null ? DEFAULT_SAVED : parseSaved(world.disk)),
      save: (next) =>
        alive(
          step("save").then(() => {
            if (!world.saves) throw new Error("disk full");
            world.disk = JSON.stringify(next);
          }),
        ),
    };
    return createApkUpdateController(platform);
  }

  return {
    world,
    boot,
    kill,
    isAlive: () => process.alive,
    saved: () => (world.disk === null ? DEFAULT_SAVED : parseSaved(world.disk)),
    job: () => [...world.jobs.values()].map((job) => job.target),
    hold(name: Step) {
      let release = () => {};
      const wait = new Promise<void>((resolve) => (release = resolve));
      held.set(name, { wait, release });
      return release;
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
      for (const job of world.jobs.values()) job.watcher?.progress(progress);
      await settle();
    },
    /** 宽限期满。 */
    async elapse() {
      graces.splice(0).forEach((resume) => resume());
      await settle();
    },
  };
}

type Phone = ReturnType<typeof createPhone>;
type Controller = ReturnType<Phone["boot"]>;

/** 离开应用；默认一直不回来，等宽限期满。 */
async function leave(phone: Phone, controller: Controller, elapse = true) {
  phone.world.visible = false;
  void controller.leave().catch(() => {});
  await settle();
  if (elapse) await phone.elapse();
}

async function comeBack(phone: Phone, controller: Controller) {
  phone.world.visible = true;
  void controller.enter().catch(() => {});
  await settle();
}

/** 自动检查到新版，正在下。 */
async function downloading(phone: Phone, clicked = false) {
  const controller = phone.boot();
  const checked = controller.check(clicked);
  checked.catch(() => {});
  await settle();
  return { controller, checked };
}

/** 已经下好、待装。 */
async function downloaded(phone: Phone, clicked = false) {
  const { controller, checked } = await downloading(phone, clicked);
  await phone.finish();
  await expect(checked).resolves.toEqual({ kind: "ready" });
  return controller;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-28T00:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

const pass = (milliseconds: number) => vi.setSystemTime(Date.now() + milliseconds);

describe("下载", () => {
  it("页面离开不影响下载，回来读到真实进度；自动只走不计费网络，手动不限", async () => {
    for (const clicked of [false, true]) {
      const phone = createPhone();
      const { controller, checked } = await downloading(phone, clicked);
      const leavePage = controller.subscribe(() => {});
      leavePage();
      await phone.progress({ bytes: 57, total: 100, waiting: null });
      expect(controller.getState()).toMatchObject({
        phase: "downloading",
        progress: { bytes: 57 },
      });
      expect(phone.job()).toEqual([target(101, { manual: clicked })]);
      await phone.finish();
      await expect(checked).resolves.toEqual({ kind: "ready" });
      expect(phone.saved().ready).toEqual(target(101, { manual: clicked }));
    }
  });

  it("进程重启后接着同一个任务下，下好的包重启后直接可装", async () => {
    const phone = createPhone();
    await downloading(phone);
    const second = phone.boot();
    void second.check(false);
    await settle();
    expect(phone.world.enqueued).toHaveLength(1);
    await phone.finish();
    const third = phone.boot();
    expect(third.getState()).toMatchObject({ phase: "ready", target: { versionCode: 101 } });
    await expect(third.check(false)).resolves.toEqual({ kind: "ready" });
    expect(phone.world.enqueued).toHaveLength(1);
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

  it("网络下不来报下载失败，系统任务不留下", async () => {
    const phone = createPhone();
    const { controller, checked } = await downloading(phone);
    await phone.finish("failed");
    await expect(checked).resolves.toEqual({ kind: "download-failed" });
    expect(controller.getState().target).toBeNull();
    expect(phone.world.jobs.size).toBe(0);
  });

  it("[H] 本机写盘失败直接报错，不换来源，系统任务也移除", async () => {
    const phone = createPhone();
    phone.world.computers.set(COMPUTER, release(101));
    const { controller, checked } = await downloading(phone, true);
    await phone.finish(new Error("no space left"));
    await expect(checked).rejects.toThrow("no space left");
    expect(phone.world.asked).toEqual([RELEASE_MANIFEST_URL]);
    expect(phone.world.jobs.size).toBe(0);
    expect(controller.getState()).toMatchObject({ phase: "idle", target: null });
  });

  it("[B] 一个字节没下到、系统在等重试时继续盯着，可以取消，关开关也清掉", async () => {
    for (const stop of ["cancel", "off"] as const) {
      const phone = createPhone();
      const { controller, checked } = await downloading(phone);
      await phone.progress({ bytes: 0, total: -1, waiting: "network" });
      expect(controller.getState().progress?.waiting).toBe("network");
      await (stop === "cancel" ? controller.cancel() : controller.setAutoUpdate(false));
      await expect(checked).resolves.toEqual({ kind: "cancelled" });
      expect(phone.world.jobs.size).toBe(0);
    }
  });

  it("等 Wi-Fi 时用户同意用流量，换成不限网络的任务；期间换了版或已等到 Wi-Fi 就不动", async () => {
    const phone = createPhone();
    const { controller } = await downloading(phone);
    const asked = controller.getState().target!;
    await phone.progress({ bytes: 1, total: 3, waiting: null });
    void controller.downloadNow(asked);
    await settle();
    expect(phone.job()).toEqual([target(101)]);

    await phone.progress({ bytes: 1, total: 3, waiting: "wifi" });
    void controller.downloadNow(asked);
    await settle();
    expect(phone.job()).toEqual([target(101, { manual: true })]);

    await expect(controller.downloadNow(asked)).resolves.toEqual({ kind: "cancelled" });
  });

  it("用户点安装时缓存包坏了就重新下，没坏直接用", async () => {
    const phone = createPhone();
    const controller = await downloaded(phone);
    const again = () => controller.downloadNow(controller.getState().target!);
    await expect(again()).resolves.toEqual({ kind: "ready" });
    expect(phone.world.enqueued).toHaveLength(1);
    phone.world.files.set(apkPackageName(target(101)), integrity("b"));
    void again();
    await settle();
    expect(phone.job()).toEqual([target(101, { manual: true })]);
  });

  it("下完正在核对时进程被杀，重启后仍记得用户点的目标", async () => {
    const phone = createPhone({ autoUpdate: false });
    await downloading(phone, true);
    phone.hold("digest");
    await phone.finish();
    expect(phone.boot().getState()).toMatchObject({ phase: "ready", target: { manual: true } });
  });

  it("自动任务在进程不在时最终失败：启动时不立刻重下，等下一次正常检查", async () => {
    for (const slowRead of [true, false]) {
      const phone = createPhone();
      await downloading(phone);
      phone.kill();
      await phone.finish("failed");
      if (slowRead) phone.hold("read");
      const controller = phone.boot();
      const checked = controller.check(false);
      await settle();
      await phone.release("read");
      expect(phone.world.enqueued).toHaveLength(1);
      await expect(checked).resolves.toEqual({ kind: "download-failed" });
      expect(controller.getState()).toMatchObject({ phase: "idle", target: null });
      expect(phone.world.jobs.size).toBe(0);

      pass(31 * MINUTE);
      await comeBack(phone, controller);
      expect(phone.world.enqueued).toHaveLength(2);
    }
  });

  it("启动时收到上次的失败，但读到了更新的版本或用户点了检查，就照常下", async () => {
    for (const clicked of [false, true]) {
      const phone = createPhone();
      await downloading(phone);
      phone.kill();
      await phone.finish("failed");
      if (!clicked) phone.world.github = release(102);
      phone.hold("read");
      const controller = phone.boot();
      void controller.check(false);
      await settle();
      if (clicked) void controller.check(true);
      await phone.release("read");
      expect(phone.job()).toEqual([clicked ? target(101, { manual: true }) : target(102)]);
    }
  });

  it("进程不在时因本机错误失败：启动后直接结束，不换来源也不重下", async () => {
    for (const clicked of [true, false]) {
      const phone = createPhone();
      phone.world.computers.set(COMPUTER, release(101));
      await downloading(phone, clicked);
      phone.kill();
      await phone.finish("local");
      const controller = phone.boot();
      await expect(controller.check(false)).rejects.toThrow("no space left");
      expect(controller.getState()).toMatchObject({ phase: "idle", target: null });
      expect(phone.world.asked).not.toContain(COMPUTER);
      expect(phone.world.enqueued).toHaveLength(1);
      expect(phone.world.jobs.size).toBe(0);
    }
  });

  it("进程不在时下完，重启后直接收下", async () => {
    const phone = createPhone();
    await downloading(phone);
    phone.kill();
    await phone.finish();
    await expect(phone.boot().check(false)).resolves.toEqual({ kind: "ready" });
    expect(phone.world.enqueued).toHaveLength(1);
    expect(phone.world.jobs.size).toBe(0);
  });

  it("挪完包、还没移除系统记录时进程被杀：重启后用缓存，并清掉记录", async () => {
    const phone = createPhone();
    await downloading(phone);
    phone.kill();
    await phone.finish();
    phone.world.files.set(apkPackageName(target(101)), integrity());
    await expect(phone.boot().check(false)).resolves.toEqual({ kind: "ready" });
    expect(phone.world.jobs.size).toBe(0);
    expect(phone.world.files.size).toBe(1);
  });

  it("清上次的系统记录前已经换了版，不误删新版的任务", async () => {
    const phone = createPhone();
    await downloading(phone);
    phone.kill();
    await phone.finish();
    phone.world.files.set(apkPackageName(target(101)), integrity());
    phone.world.github = release(102);
    phone.hold("digest");
    void phone.boot().check(false);
    await settle();
    expect(phone.job()).toEqual([target(102)]);
    await phone.release("digest");
    expect(phone.job()).toEqual([target(102)]);
  });

  it("[F] 核对坏缓存途中关开关，不再发起下载", async () => {
    const phone = createPhone();
    phone.world.files.set(apkPackageName(target(101)), integrity("b"));
    phone.hold("digest");
    const { controller } = await downloading(phone);
    expect(controller.getState().phase).toBe("verifying");
    await controller.setAutoUpdate(false);
    await phone.release("digest");
    expect(phone.world.enqueued).toEqual([]);
  });
});

describe("读到清单就直接改状态", () => {
  it("[A][M][P][AA] 等待时读到撤回，这一次就清掉，后面读失败也不影响", async () => {
    for (const clicked of [false, true]) {
      const phone = createPhone();
      const { controller, checked } = await downloading(phone, clicked);
      phone.world.github = release(100);
      await comeBack(phone, controller);
      phone.world.github = null;
      await comeBack(phone, controller);
      await expect(checked).resolves.toEqual({ kind: "cancelled" });
      expect(controller.getState()).toMatchObject({ phase: "idle", target: null, current: 100 });
      expect(phone.world.jobs.size).toBe(0);
      await leave(phone, controller);
      expect(phone.world.submitted).toEqual([]);
    }
  });

  it("[P] 撤回的清单在下完之后才读到，也作废", async () => {
    const phone = createPhone();
    const { controller } = await downloading(phone);
    phone.world.github = release(100);
    phone.hold("read");
    await comeBack(phone, controller);
    await phone.finish();
    await phone.release("read");
    expect(controller.getState().target).toBeNull();
    expect(phone.world.files.size).toBe(0);
  });

  it("[C] 重启后系统里挂着旧任务而清单已撤回，清掉", async () => {
    const phone = createPhone();
    await downloading(phone);
    phone.world.github = release(100);
    await expect(phone.boot().check(false)).resolves.toEqual({ kind: "current" });
    expect(phone.world.jobs.size).toBe(0);
  });

  it("[Z] 版本、大小、摘要任何一项变了都换目标；没变和读不到就照旧", async () => {
    for (const next of [
      release(102),
      release(101, integrity("b")),
      release(101, integrity("a", 4)),
    ]) {
      const phone = createPhone();
      const { controller } = await downloading(phone);
      await comeBack(phone, controller);
      phone.world.github = null;
      await comeBack(phone, controller);
      expect(phone.world.enqueued).toHaveLength(1);
      phone.world.github = next;
      await comeBack(phone, controller);
      phone.world.github = null;
      await comeBack(phone, controller);
      expect(phone.job()).toMatchObject([
        { versionCode: next.versionCode, integrity: next.integrity },
      ]);
    }
  });

  it("[N] 取消过 102 之后，再公布 102 或退回 101 都不自动下", async () => {
    const phone = createPhone();
    phone.world.github = release(102);
    const { controller } = await downloading(phone);
    await controller.cancel();
    for (const versionCode of [102, 101]) {
      phone.world.github = release(versionCode);
      await controller.check(false);
    }
    expect(phone.world.jobs.size).toBe(0);
    expect(phone.world.enqueued).toHaveLength(1);
  });

  it("[L][W] 手动目标换版：开关关着就停，开着只走不计费网络", async () => {
    for (const autoUpdate of [false, true]) {
      const phone = createPhone({ autoUpdate });
      const { controller } = await downloading(phone, true);
      phone.world.github = release(102);
      await leave(phone, controller);
      await comeBack(phone, controller);
      expect(phone.job()).toEqual(autoUpdate ? [target(102)] : []);
    }
  });
});

describe("取消和开关", () => {
  it("取消后自动更新不再下这个版本，手动点可以", async () => {
    const phone = createPhone();
    const { controller, checked } = await downloading(phone);
    await controller.cancel();
    await expect(checked).resolves.toEqual({ kind: "cancelled" });
    await controller.check(false);
    expect(phone.world.enqueued).toHaveLength(1);
    void controller.check(true);
    await settle();
    expect(phone.job()).toEqual([target(101, { manual: true })]);
    expect(phone.saved().dismissed).toBe(0);
  });

  it("[G] 复查清单途中取消已下好的版本：包留着等用户点，不自动装", async () => {
    const phone = createPhone();
    const controller = await downloaded(phone);
    phone.hold("read");
    void controller.check(false);
    await controller.cancel();
    await phone.release("read");
    await leave(phone, controller);
    expect(phone.world.prepared).toBe(0);
    expect(controller.getState()).toMatchObject({ phase: "ready", dismissed: 101 });
  });

  it("读清单途中取消，迟到的新版本不再开始下载", async () => {
    const phone = createPhone();
    const { controller } = await downloading(phone);
    phone.world.github = release(102);
    phone.hold("read");
    await comeBack(phone, controller);
    await controller.cancel();
    await phone.release("read");
    expect(phone.world.jobs.size).toBe(0);
  });

  it("关掉开关停掉自动任务、留下手动任务，之后不再自动检查和安装", async () => {
    const auto = createPhone();
    const { controller } = await downloading(auto);
    await controller.setAutoUpdate(false);
    expect(auto.world.jobs.size).toBe(0);
    auto.world.asked = [];
    await comeBack(auto, controller);
    expect(auto.world.asked).toEqual([]);

    const manual = createPhone();
    const clicked = (await downloading(manual, true)).controller;
    await clicked.setAutoUpdate(false);
    expect(manual.job()).toEqual([target(101, { manual: true })]);
    await manual.finish();
    await leave(manual, clicked);
    expect(manual.world.prepared).toBe(0);
    expect(clicked.getState().phase).toBe("ready");
  });

  it("[X] 存下关开关后、删任务前进程被杀，重启时删掉", async () => {
    const phone = createPhone();
    await downloading(phone);
    phone.world.disk = JSON.stringify({ ...DEFAULT_SAVED, autoUpdate: false });
    void phone.boot().check(false);
    await settle();
    expect(phone.world.jobs.size).toBe(0);
  });

  it("[Q] 手动任务的身份在系统任务上：什么都没存下，重启也接得回来、能取消", async () => {
    const phone = createPhone({ autoUpdate: false });
    phone.world.saves = false;
    await downloading(phone, true);
    const restarted = phone.boot();
    void restarted.check(false);
    await settle();
    await phone.progress({ bytes: 1, total: 3, waiting: null });
    expect(restarted.getState()).toMatchObject({ phase: "downloading", progress: { bytes: 1 } });
    expect(phone.world.enqueued).toHaveLength(1);
    await restarted.cancel();
    expect(phone.world.jobs.size).toBe(0);
  });

  it("重启时移除认不出的系统任务", async () => {
    const phone = createPhone();
    phone.world.github = null;
    for (const tag of ["t3-apk-update:wifi", "t3-apk-update/1 {"]) {
      phone.world.jobs.set(tag, { target: target(101), ended: null, watcher: null });
    }
    void phone.boot().check(false);
    await settle();
    expect(phone.world.jobs.size).toBe(0);
  });

  it("设置读不出来时不自动下载，等用户再打开；首次安装没有设置则默认开", async () => {
    const phone = createPhone("{");
    phone.world.jobs.set(apkJobTag(target(101)), {
      target: target(101),
      ended: null,
      watcher: null,
    });
    const { controller } = await downloading(phone);
    expect(controller.getState().autoUpdate).toBe(false);
    expect(phone.world.jobs.size).toBe(0);
    void controller.setAutoUpdate(true);
    await settle();
    expect(phone.job()).toEqual([target(101)]);
    expect((await downloading(createPhone())).controller.getState().autoUpdate).toBe(true);
  });
});

describe("电脑来源", () => {
  const fromComputer = (versionCode: number, content: ApkIntegrity | null = integrity()) =>
    target(versionCode, {
      integrity: content,
      source: "computer",
      url: COMPUTER.replace("latest.json", `yuezhan-${versionCode}.apk`),
      manual: true,
    });

  /** GitHub 用不了，用户点了检查，从电脑下。 */
  async function clickedComputer(content: ApkIntegrity | null = integrity(), saved = {}) {
    const phone = createPhone(saved);
    phone.world.github = null;
    phone.world.computers.set(COMPUTER, release(101, content));
    return { phone, ...(await downloading(phone, true)) };
  }

  it("只在用户点了且 GitHub 用不了时才问，下好后不静默安装", async () => {
    const quiet = createPhone();
    quiet.world.github = null;
    quiet.world.computers.set(COMPUTER, release(101));
    await expect(quiet.boot().check(false)).resolves.toEqual({ kind: "unreachable" });
    expect(quiet.world.asked).toEqual([RELEASE_MANIFEST_URL]);

    const { phone, controller } = await clickedComputer();
    expect(phone.job()).toEqual([fromComputer(101)]);
    await phone.finish();
    expect(controller.willAutoInstall()).toBe(false);
    await leave(phone, controller);
    expect(phone.world.prepared).toBe(0);
  });

  it("[I] 等 GitHub 超时期间电脑才连上，这次点击也用得上", async () => {
    const phone = createPhone();
    phone.world.github = null;
    phone.hold("read");
    const controller = phone.boot();
    void controller.check(false);
    void controller.check(true);
    phone.world.computers.set(COMPUTER, release(101));
    await phone.release("read");
    expect(phone.job()).toEqual([fromComputer(101)]);
  });

  it("[D][J] 手上有 GitHub 的包时不问电脑，旧格式清单冲不掉摘要；坏缓存装前丢掉", async () => {
    const phone = createPhone();
    const controller = await downloaded(phone);
    phone.world.github = null;
    phone.world.computers.set(COMPUTER, release(101, null));
    await expect(controller.check(true)).resolves.toEqual({ kind: "ready" });
    expect(phone.world.asked).not.toContain(COMPUTER);
    expect(controller.getState().target?.integrity).toEqual(integrity());

    phone.world.files.set(apkPackageName(target(101)), integrity("b"));
    await leave(phone, controller);
    expect(phone.world.prepared).toBe(0);
    expect(controller.getState().target).toBeNull();
  });

  it("[V] GitHub 的新版下不来时，电脑上的旧版不拿来顶替，离开也不反复重下", async () => {
    const phone = createPhone();
    phone.world.github = release(102);
    phone.world.computers.set(COMPUTER, release(101));
    const { controller, checked } = await downloading(phone, true);
    await phone.finish("failed");
    await expect(checked).resolves.toEqual({ kind: "download-failed" });
    for (let i = 0; i < 3; i += 1) await leave(phone, controller);
    expect(phone.world.enqueued.map((item) => item.versionCode)).toEqual([102]);
  });

  it("GitHub 没有新版或版本更旧时，留着用户从电脑拿的包", async () => {
    const { phone, controller } = await clickedComputer();
    for (const versionCode of [99, 100]) {
      phone.world.github = release(versionCode);
      await comeBack(phone, controller);
      expect(phone.job()).toEqual([fromComputer(101)]);
    }
    await phone.finish();
    await comeBack(phone, controller);
    expect(controller.getState()).toMatchObject({ phase: "ready", target: fromComputer(101) });
  });

  it("GitHub 有一模一样的包时改记为 GitHub 来源，不重下，之后可以静默安装", async () => {
    const { phone, controller } = await clickedComputer();
    phone.world.github = release(101);
    await comeBack(phone, controller);
    await phone.finish();
    expect(phone.world.enqueued).toHaveLength(1);
    expect(phone.saved().ready).toMatchObject({ source: "github", manual: true });
    await leave(phone, controller);
    expect(phone.world.submitted).toEqual([101]);
  });

  it("[T][U] GitHub 同版本摘要不同或版本更高：作废，按自动规则换；开关关着就停", async () => {
    for (const content of [integrity("b"), null]) {
      for (const autoUpdate of [true, false]) {
        for (const versionCode of [101, 102]) {
          const { phone, controller, checked } = await clickedComputer(content, { autoUpdate });
          phone.world.github = release(versionCode);
          await comeBack(phone, controller);
          await expect(checked).resolves.toEqual({ kind: "cancelled" });
          expect(phone.job()).toEqual(autoUpdate ? [target(versionCode)] : []);
        }
      }
    }
  });

  it("没有摘要的旧包不复用：再点一次重新下", async () => {
    const { phone } = await clickedComputer(null);
    await phone.finish();
    phone.world.disk = null;
    const again = phone.boot();
    void again.check(true);
    await settle();
    expect(phone.world.enqueued).toHaveLength(2);
  });

  it("非品牌构建从不请求 GitHub，手动下载同样续传，不自动更新", async () => {
    const phone = createPhone();
    phone.world.releases = false;
    phone.world.computers.set(COMPUTER, release(101));
    phone.world.jobs.set(apkJobTag(target(101)), {
      target: target(101),
      ended: null,
      watcher: null,
    });
    const first = phone.boot();
    await first.check(false);
    expect(phone.world.jobs.size).toBe(0);
    void first.check(true);
    await settle();
    const second = phone.boot();
    await comeBack(phone, second);
    await leave(phone, second);
    await phone.finish();
    expect(second.getState()).toMatchObject({ phase: "ready", target: fromComputer(101) });
    expect(phone.world.enqueued).toHaveLength(1);
    expect(phone.world.asked).toEqual([COMPUTER]);
    expect(phone.world.prepared).toBe(0);
  });
});

describe("用户点的 GitHub 包下不来时改从电脑下", () => {
  const backup = (manifestUrl = COMPUTER, tried = [COMPUTER]) =>
    target(101, {
      url: manifestUrl.replace("latest.json", "yuezhan-101.apk"),
      manual: true,
      tried,
    });
  const STOPS = ["下载失败", "等重试"] as const;

  /** 点了检查，GitHub 清单读得到、包下不来。 */
  async function blocked(
    stop: (typeof STOPS)[number],
    computers: Record<string, ApkManifest | null>,
    clicked = true,
  ) {
    const phone = createPhone();
    for (const [url, manifest] of Object.entries(computers)) {
      phone.world.computers.set(url, manifest);
    }
    const started = await downloading(phone, clicked);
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
        await leave(phone, controller);
        expect(phone.world.submitted).toEqual([101]);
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
      expect(waiting.phone.job()).toEqual([target(101, { manual: true })]);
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
      const { controller, checked } = await downloading(phone, true);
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
    await downloading(phone, true);
    phone.hold("read");
    await phone.progress(STUCK);
    await phone.progress({ bytes: 1, total: 3, waiting: null });
    await phone.release("read");
    for (const waiting of ["retry", "network"] as const) {
      await phone.progress({ bytes: 1, total: 3, waiting });
      expect(phone.job()).toEqual([target(101, { manual: true })]);
    }
    await phone.finish("failed");
    expect(phone.job()).toEqual([backup()]);
    expect(phone.world.asked.filter((url) => url === COMPUTER)).toHaveLength(1);
  });

  it("只是没有网络时不问电脑", async () => {
    const phone = createPhone();
    phone.world.computers.set(COMPUTER, release(101));
    await downloading(phone, true);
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
        const controller = phone.boot();
        const checked = controller.check(false);
        await settle();
        await fails();
        return { controller, checked };
      };
      await again(() => (stop === "等重试" ? phone.progress(STUCK) : phone.finish("failed")));
      expect(phone.job()).toEqual([backup(LAPTOP, [COMPUTER, LAPTOP])]);
      const last = await again(() => phone.finish("failed"));
      await expect(last.checked).resolves.toEqual({ kind: "download-failed" });
      expect(last.controller.getState()).toMatchObject({ phase: "idle", target: null });
      expect(phone.world.jobs.size).toBe(0);
      expect(phone.world.enqueued.map((item) => item.url)).toEqual([
        target(101).url,
        backup().url,
        backup(LAPTOP).url,
      ]);
    }
  });

  it("进程不在时最终失败，重启后不重下同一地址：手动的换没试过的电脑，没有就回到空闲", async () => {
    for (const autoUpdate of [true, false]) {
      for (const computers of [[], [COMPUTER], [COMPUTER, LAPTOP]]) {
        const phone = createPhone({ autoUpdate });
        for (const url of computers) phone.world.computers.set(url, release(101));
        await downloading(phone, true);
        const expected = [target(101).url];
        let last = Promise.resolve<unknown>(null);
        for (const url of [...computers, null]) {
          phone.kill();
          await phone.finish("failed");
          last = phone.boot().check(false);
          await settle();
          if (url) expected.push(backup(url).url);
          expect(phone.world.enqueued.map((item) => item.url)).toEqual(expected);
          expect(phone.world.jobs.size).toBe(url ? 1 : 0);
        }
        await expect(last).resolves.toEqual({ kind: "download-failed" });
        expect(phone.boot().getState()).toMatchObject({ phase: "idle", target: null });
      }
    }
  });

  it("自动下载不改用电脑", async () => {
    for (const stop of STOPS) {
      const { phone } = await blocked(stop, { [COMPUTER]: release(101) }, false);
      expect(phone.world.asked).toEqual([RELEASE_MANIFEST_URL]);
      expect(phone.world.enqueued).toEqual([target(101)]);
    }
  });
});

describe("静默安装", () => {
  it("离开满 30 秒、空闲才装；中途回来不装，写会话时变忙就放弃", async () => {
    const phone = createPhone();
    const controller = await downloaded(phone);
    await leave(phone, controller, false);
    await comeBack(phone, controller);
    await phone.elapse();
    expect(phone.world.prepared).toBe(0);

    phone.hold("prepare");
    await leave(phone, controller);
    phone.world.busy = true;
    await phone.release("prepare");
    expect(phone.world.abandoned).toEqual([1]);
    phone.world.busy = false;
    expect(phone.world.submitted).toEqual([]);

    await comeBack(phone, controller);
    await leave(phone, controller);
    expect(phone.world.submitted).toEqual([101]);
  });

  it("分屏时界面还看得见，焦点在另一侧再久也不装", async () => {
    const phone = createPhone();
    const controller = await downloaded(phone);
    void controller.leave();
    await settle();
    await phone.elapse();
    expect(phone.world.prepared).toBe(0);
  });

  it("没给安装权限时不写会话、不记试过；补开后同一版本照样装", async () => {
    const phone = createPhone();
    phone.world.permitted = false;
    const controller = await downloaded(phone);
    expect(controller.willAutoInstall()).toBe(false);
    await leave(phone, controller);
    expect(phone.world.prepared).toBe(0);
    expect(controller.getState().attempted).toBe(0);
    await comeBack(phone, controller);
    phone.world.permitted = true;
    expect(controller.willAutoInstall()).toBe(true);
    await leave(phone, controller);
    expect(phone.world.submitted).toEqual([101]);
  });

  it("下载在离开后完成，接着走安装", async () => {
    const phone = createPhone();
    const { controller } = await downloading(phone);
    await leave(phone, controller);
    await phone.finish();
    await phone.elapse();
    expect(phone.world.submitted).toEqual([101]);
  });

  it("5 分钟内读过清单就不再读，断网也能装；更久以前读的要重读，读不到就下次", async () => {
    const phone = createPhone();
    const controller = await downloaded(phone);
    phone.world.github = null;
    pass(6 * MINUTE);
    await leave(phone, controller);
    expect(phone.world.prepared).toBe(0);
    phone.world.github = release(101);
    await comeBack(phone, controller);
    phone.world.github = null;
    phone.world.asked = [];
    pass(4 * MINUTE);
    await leave(phone, controller);
    expect(phone.world.asked).toEqual([]);
    expect(phone.world.submitted).toEqual([101]);
  });

  it("手上有包时每次回到前台都读清单；没有时隔 30 分钟", async () => {
    const phone = createPhone();
    phone.world.github = release(100);
    const controller = phone.boot();
    await controller.check(false);
    await comeBack(phone, controller);
    expect(phone.world.asked).toHaveLength(1);
    pass(31 * MINUTE);
    phone.world.github = release(101);
    await comeBack(phone, controller);
    await phone.finish();
    await comeBack(phone, controller);
    await comeBack(phone, controller);
    expect(phone.world.asked).toHaveLength(4);
  });

  it("[O][S] 离开时读到不同的清单不装；宽限期里得到新清单也作废，没读到就照装", async () => {
    for (const next of [release(100), release(101, integrity("a", 4)), release(102)]) {
      const before = createPhone();
      const left = await downloaded(before);
      pass(6 * MINUTE);
      before.world.github = next;
      await leave(before, left);
      expect(before.world.submitted).toEqual([]);

      const during = createPhone();
      const waiting = await downloaded(during);
      await leave(during, waiting, false);
      during.world.github = next;
      void waiting.check(false);
      await settle();
      await during.elapse();
      expect(during.world.submitted).toEqual([]);
    }
    const unread = createPhone();
    const controller = await downloaded(unread);
    await leave(unread, controller, false);
    unread.world.github = release(100);
    await unread.elapse();
    expect(unread.world.submitted).toEqual([101]);
  });

  it("[E] 核对缓存途中读到撤回，不提交", async () => {
    const phone = createPhone();
    const controller = await downloaded(phone);
    phone.hold("digest");
    await leave(phone, controller);
    phone.world.github = release(100);
    await controller.check(false);
    await phone.release("digest");
    expect(phone.world.prepared).toBe(0);
    expect(controller.getState().target).toBeNull();
  });

  it("宽限期里、写会话时关开关或取消，都不提交", async () => {
    for (const stop of ["off", "cancel"] as const) {
      for (const moment of ["grace", "prepare", "save"] as const) {
        const phone = createPhone();
        const controller = await downloaded(phone);
        if (moment !== "grace") phone.hold(moment);
        await leave(phone, controller, moment !== "grace");
        void (stop === "off" ? controller.setAutoUpdate(false) : controller.cancel());
        if (moment === "grace") await phone.elapse();
        else await phone.release(moment);
        expect(phone.world.submitted).toEqual([]);
      }
    }
  });

  it("[K] 落盘途中回来又离开，以后一次起算，只装一次", async () => {
    const phone = createPhone();
    const controller = await downloaded(phone);
    phone.hold("flush");
    await leave(phone, controller);
    await leave(phone, controller, false);
    await phone.release("flush");
    expect(phone.world.prepared).toBe(0);
    await phone.elapse();
    expect(phone.world.submitted).toEqual([101]);
  });

  it("前一次离开卡在写会话，后一次已经提交过：前一次醒来不抹掉「试过」", async () => {
    const phone = createPhone();
    const controller = await downloaded(phone);
    const wake = phone.hold("prepare");
    await leave(phone, controller);
    phone.hold("prepare");
    await phone.release("prepare");
    await leave(phone, controller);
    expect(phone.world.submitted).toEqual([101]);
    wake();
    await settle();
    expect(phone.saved().attempted).toBe(101);
  });

  it("草稿或发件箱写不下就不装", async () => {
    const phone = createPhone();
    phone.world.flush = async () => Promise.reject(new Error("disk full"));
    const controller = await downloaded(phone);
    await leave(phone, controller);
    expect(phone.world.prepared).toBe(0);
    expect(controller.getState().attempted).toBe(0);
  });

  it("[Y] 没装成只试一次，之后等用户点，重启也一样；提交时又看得见则不算试过", async () => {
    for (const result of ["needs-user", "failed", new Error("commit throws")] as const) {
      const phone = createPhone();
      phone.world.commit = result;
      const controller = await downloaded(phone);
      await leave(phone, controller);
      await leave(phone, controller);
      expect(controller.getState()).toMatchObject({ phase: "ready", attempted: 101 });
      expect(controller.willAutoInstall()).toBe(false);
      await leave(phone, phone.boot());
      expect(phone.world.submitted).toEqual([101]);
    }
  });

  it("试过 102 之后 GitHub 退回 101，试过的 101 不会再静默提交", async () => {
    const phone = createPhone();
    const controller = await downloaded(phone);
    await leave(phone, controller);
    for (const versionCode of [102, 101]) {
      phone.world.github = release(versionCode);
      await comeBack(phone, controller);
      await phone.finish();
      await leave(phone, controller);
    }
    expect(phone.world.submitted).toEqual([101, 102]);
    expect(controller.getState()).toMatchObject({ phase: "ready", target: { versionCode: 101 } });
  });

  it("[R] 「试过」存不下就不提交，重启后也不会反复装", async () => {
    const phone = createPhone();
    const controller = await downloaded(phone);
    phone.world.saves = false;
    await leave(phone, controller);
    await leave(phone, phone.boot());
    expect(phone.world.submitted).toEqual([]);
    expect(phone.world.abandoned).toEqual([1, 2]);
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
  /** 还没有结果的点击。 */
  const clicks = new Set<symbol>();
  let on = true;
  /** 取消过的最高版本。 */
  let cancelled = 0;
  const clicked = new Set<string>();
  const submitted = new Set<number>();
  /** 下载过、之后没有任何理由作废的包。 */
  const valid = new Set<string>();
  /** 这一步有没有允许电脑目标消失的理由。 */
  let excused = false;
  /** 这个进程里读到过 GitHub 清单。 */
  let informed = false;
  /** 最近一次离开之后，宽限期满过。 */
  let waited = false;
  /** 下到的内容或缓存已经坏了，迟早会在核对时被丢掉。 */
  let spoiled = false;
  let unsaved = false;
  let fromComputer: ApkTarget | null = null;
  /** GitHub 的任务一个字节都没下到、在等重试。 */
  let stuck = false;
  /** 同一次点击里已经下载过的电脑地址；目标换了就是新的一次。 */
  const used = new Set<string>();
  let usedFor: string | null = null;

  /** 进程不在时最终失败的那个包和地址；用户再点或下一次检查之前不能重下。 */
  let burnt: string | null = null;
  const placeOf = (item: ApkTarget) => `${contentOf(item)} ${item.url}`;

  world.onRead = (url, manifest) => {
    if (manifest === null) return;
    // 替 GitHub 的包找备用地址，不改变该追哪个包。
    if (url !== RELEASE_MANIFEST_URL && controller.getState().target) return;
    if (clicks.size > 0) {
      clicked.add(contentOf(manifest));
      if (manifest.versionCode <= cancelled) cancelled = 0;
    }
    if (!valid.has(contentOf(manifest))) valid.clear();
    if (url !== RELEASE_MANIFEST_URL) return;
    known = manifest;
    informed = true;
    if (fromComputer && manifest.versionCode >= fromComputer.versionCode) {
      excused ||= contentOf(manifest) !== contentOf(fromComputer);
    }
  };
  world.onEnqueue = (wanted) => {
    const content = contentOf(wanted);
    if (wanted.manual && !clicked.has(content)) fail(`没点过的 ${content} 用了流量`);
    if (!wanted.manual && !on) fail("开关关着时自动下载");
    if (!wanted.manual && wanted.versionCode <= cancelled) fail("自动下载取消过的版本");
    if (!wanted.manual && wanted.source !== "github") fail("自动下载电脑来源的包");
    const backup = wanted.source === "github" && !wanted.url.startsWith(GITHUB);
    if (valid.has(content) && !(backup && stuck)) fail(`${content} 没有失效却重复下载`);
    if (backup) {
      if (!wanted.manual) fail("自动下载改用了电脑");
      if (known && content !== contentOf(known)) fail("从电脑下的不是 GitHub 的那个包");
      if (used.has(wanted.url)) fail(`同一次点击里 ${wanted.url} 下了两次`);
      used.add(wanted.url);
      reached.add(stuck ? "等重试时改从电脑下" : "失败后改从电脑下");
    }
    if (world.jobs.size > 0) fail("旧任务还在就新建任务");
    if (placeOf(wanted) === burnt) fail(`${burnt} 已经最终失败，重启后又重下`);
    stuck = false;
    valid.add(content);
    reached.add(wanted.manual ? "手动下载" : "自动下载");
  };
  world.onPrepare = () => {
    if (world.visible || world.busy || !world.permitted) fail("看得见、忙着或没权限时写安装会话");
  };
  world.onSubmit = (content, versionCode) => {
    if (!waited) fail("最近一次离开还没满 30 秒就安装");
    if (controller.getState().target?.source !== "github") fail("静默安装纯电脑来源的包");
    if (!known || contentOf({ versionCode, integrity: content }) !== contentOf(known)) {
      fail("装了和最新已知 GitHub 清单不符的包");
    }
    if (!on) fail("开关关着时静默安装");
    if (versionCode <= cancelled) fail("静默安装取消过的版本");
    if (world.busy || !world.permitted) fail("忙着或没权限时安装");
    if (submitted.has(versionCode)) fail(`${versionCode} 静默提交了两次`);
    submitted.add(versionCode);
    reached.add("静默提交");
  };

  let controller = phone.boot();
  const background = (work: Promise<unknown>) =>
    void work.then(
      () => {},
      () => {},
    );
  const start = () => {
    controller = phone.boot();
    informed = false;
    clicks.clear();
    on = phone.saved().autoUpdate;
    cancelled = phone.saved().dismissed;
    if (unsaved) {
      valid.clear();
      excused = true;
    }
    unsaved = false;
    background(controller.check(false));
  };
  const manifests = [100, 101, 102, 103].flatMap((versionCode) => [
    release(world.installed + versionCode - 100),
    release(world.installed + versionCode - 100, integrity("b")),
    release(world.installed + versionCode - 100, integrity("a", 4)),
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
    点检查: () => {
      const click = Symbol("click");
      clicks.add(click);
      background(controller.check(true).finally(() => clicks.delete(click)));
    },
    点取消: () => {
      const { target: current, phase } = controller.getState();
      clicks.clear();
      if (current) cancelled = Math.max(cancelled, current.versionCode);
      if (phase !== "ready") {
        excused = true;
        valid.clear();
      }
      background(controller.cancel());
    },
    用流量下: () => {
      const { target: current, progress, phase } = controller.getState();
      if (!current) return;
      // 用户又点了一次。
      used.clear();
      if (phase === "ready") {
        // 界面只在缓存包核对不过时才这样做；没有摘要的包只要还在就算过。
        if (current.integrity === null) return;
        clicked.add(contentOf(current));
      }
      if (progress?.waiting === "wifi") {
        valid.clear();
        clicked.add(contentOf(current));
        reached.add("改用流量");
      }
      background(controller.downloadNow(current));
    },
    拨开关: () => {
      on = !on;
      if (!on && !controller.getState().target?.manual) valid.clear();
      background(controller.setAutoUpdate(on));
    },
    离开: () => {
      world.visible = false;
      waited = false;
      background(controller.leave());
    },
    分屏失焦: () => {
      waited = false;
      background(controller.leave());
    },
    回来: () => {
      world.visible = true;
      waited = false;
      background(controller.enter());
    },
    宽限期满: () => {
      waited = true;
      return phone.elapse();
    },
    过几分钟: () => pass(random.pick([1, 4, 31]) * MINUTE),
    忙闲: () => {
      world.busy = random.chance(0.2);
    },
    安装权限: () => {
      world.permitted = random.chance(0.8);
    },
    下载进度: () => {
      stuck = false;
      return phone.progress({
        bytes: 1,
        total: 3,
        waiting: random.pick([null, "wifi", "network", "retry"]),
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
      valid.clear();
      stuck = false;
      const result = random.pick(["bad", "failed", "local"] as const);
      reached.add(`下载${result}`);
      spoiled ||= result === "bad";
      if (result === "bad") return phone.finish("done", integrity("x"));
      return phone.finish(result === "failed" ? "failed" : new Error("no space left"));
    },
    缓存损坏: () => {
      // 核对和复制之间那一瞬的损坏由系统安装器的签名校验兜底，不在这里管。
      if (phone.holding().includes("digest")) return;
      for (const name of world.files.keys()) world.files.set(name, integrity("y"));
      spoiled = true;
      valid.clear();
    },
    写盘好坏: () => {
      world.saves = random.chance(0.8);
    },
    卡住一步: () =>
      phone.hold(random.pick(["read", "digest", "flush", "prepare", "save", "commit"] as const)),
    放行: async () => {
      for (const step of phone.holding()) await phone.release(step);
    },
    安装结果: () => {
      world.commit = random.pick(["needs-user", "failed", "installed", new Error("commit")]);
    },
    设置损坏: () => {
      world.disk = "{";
      unsaved = true;
      // 「试过」也跟着没了；用户重新打开开关后可以再试一次。
      submitted.clear();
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
      valid.clear();
      spoiled ||= result === "bad";
      if (result !== "bad") burnt = placeOf(job!);
    }
    const ended = result === "bad" || result === "moved" ? "done" : result;
    // 先记下结局，再启动。
    void phone.finish(ended, result === "bad" ? integrity("x") : undefined);
    start();
  };
  // 多走「下完、离开、满 30 秒」这条主线，否则很少真的走到安装。
  const often = { 换清单: 2, 下完: 4, 离开: 4, 宽限期满: 5, 回来: 3, 放行: 3 };
  const names = Object.keys(events).flatMap((name) =>
    Array.from({ length: often[name as keyof typeof often] ?? 1 }, () => name),
  );

  start();
  for (let step = 0; step < STEPS; step += 1) {
    const name = random.pick(names);
    trace.push(name);
    // 这些都会引出新的点击或检查。
    if (["点检查", "用流量下", "拨开关", "回来", "离开", "杀进程", "设置损坏"].includes(name)) {
      burnt = null;
    }
    await events[name]!();
    await settle();
    if (!phone.isAlive()) {
      // 装上了，系统结束了进程；用户再打开是新版本。
      reached.add("装上");
      trace.push("装上后重开");
      excused = true;
      world.visible = true;
      start();
      await settle();
    }
    if (!world.saves || phone.holding().includes("save")) unsaved = true;

    const { target: current, phase } = controller.getState();
    if ((current === null) !== (phase === "idle")) fail(`目标和阶段对不上：${phase}`);
    // 核对缓存期间，上次没来得及移除的系统记录还在。
    const chased = phase === "downloading" || phase === "verifying";
    const expected = chased && current ? [contentOf(current)] : [];
    const jobs = phone.job();
    if (jobs.length > 1 || jobs.some((job) => !expected.includes(contentOf(job)))) {
      fail(`有没人管的系统任务：${jobs.map(contentOf).join()}，阶段 ${phase}`);
    }
    if (jobs.some((job) => job.manual !== current?.manual)) fail("系统任务的手动标记和目标不符");
    const chasing = current && contentOf(current);
    if (chasing !== usedFor) used.clear();
    usedFor = chasing;
    if (jobs.some((job) => !job.manual) && !on) fail("开关关着还留着自动任务");
    if (informed && current?.source === "github" && contentOf(current) !== contentOf(known!)) {
      fail("目标和最新已知 GitHub 清单不符");
    }
    const kept = current && fromComputer && contentOf(current) === contentOf(fromComputer);
    if (fromComputer && !kept && !excused && !spoiled) fail("用户从电脑拿的包没了");
    if (!kept) spoiled = false;
    fromComputer = current?.source === "computer" ? current : null;
    if (fromComputer) reached.add("电脑目标");
    excused = false;
    verify();
  }

  // 收尾：一切恢复正常后，新版一定装得上。
  trace.push("恢复正常");
  for (const step of phone.holding()) await phone.release(step);
  Object.assign(world, { saves: true, busy: false, permitted: true, visible: true });
  world.commit = "installed";
  world.github = release(999, integrity("c"));
  start();
  await settle();
  if (!on) {
    on = true;
    background(controller.setAutoUpdate(true));
  }
  background(controller.enter());
  await settle();
  if (phone.job()[0]?.versionCode !== 999) fail("恢复正常后没有下载新版");
  verify();
  await phone.finish();
  waited = true;
  await leave(phone, controller);
  if (world.installed !== 999) fail("恢复正常后没有装上新版");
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
        "自动下载",
        "手动下载",
        "改用流量",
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
        "静默提交",
        "装上",
      ].toSorted(),
    );
  });
});
