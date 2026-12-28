import {
  type ApkFile,
  type ApkFound,
  type ApkManifest,
  type ApkSource,
  type ApkTarget,
  apkDownloadUrl,
  apkPackageName,
  isApkNewer,
  isSameApk,
  parseApkJobTag,
  planApkUpdate,
  RELEASE_MANIFEST_URL,
  verifiedApk,
} from "./apkUpdate.cn";

/** 离开应用后等这么久还没回来才装：切出去复制一句话不该让应用重启。 */
export const INSTALL_GRACE_MS = 30_000;
const RECHECK_MS = 30 * 60_000;
/** 离开后系统很快断网，所以这么久以内读过的清单直接作数。 */
const FRESH_MS = 5 * 60_000;

export interface ApkProgress {
  readonly bytes: number;
  readonly total: number;
  /** 暂停原因：等不计费网络、等网络恢复，或有网但连不上、等系统重试。 */
  readonly waiting: "wifi" | "network" | "retry" | null;
}

export interface ApkUpdateOutcome {
  readonly kind: "ready" | "current" | "unreachable" | "download-failed" | "corrupt" | "cancelled";
}

/** 落盘的部分。下载中的目标不在这里：它的身份写在系统任务上。 */
export interface ApkUpdateSaved {
  readonly autoUpdate: boolean;
  /** 已经下完的目标，装之前都会再核对一遍内容。 */
  readonly ready: ApkTarget | null;
  /** 试过免确认安装的最高版本：它和更低的都只等用户点。 */
  readonly attempted: number;
  /** 用户取消过的最高版本：自动更新不再下、不再装它和更低的。 */
  readonly dismissed: number;
}

export const DEFAULT_SAVED: ApkUpdateSaved = {
  autoUpdate: true,
  ready: null,
  attempted: 0,
  dismissed: 0,
};

/** 设置读不出来时不自动下载和安装，等用户再打开开关。 */
export function parseSaved(text: string): ApkUpdateSaved {
  try {
    const value = JSON.parse(text);
    if (typeof value?.autoUpdate === "boolean") return { ...DEFAULT_SAVED, ...value };
  } catch {
    // 和内容不对一样处理。
  }
  return { ...DEFAULT_SAVED, autoUpdate: false };
}

export interface ApkUpdateState extends Omit<ApkUpdateSaved, "ready"> {
  readonly target: ApkTarget | null;
  /** 没有目标时才是 `idle`。 */
  readonly phase: "idle" | "downloading" | "verifying" | "ready" | "installing";
  readonly progress: ApkProgress | null;
  /** 正在读清单，且值得让用户看见。 */
  readonly checking: boolean;
  /** 上次读到的清单没有新版时，本机的版本号。 */
  readonly current: number | null;
}

export interface ApkUpdatePlatform {
  /** 只有自建品牌版查 GitHub；不查就没有自动更新。 */
  readonly releases: boolean;
  readonly computerUrls: () => ReadonlyArray<string>;
  readonly installedBuild: () => string | null;
  readonly loadManifest: (url: string, signal: AbortSignal) => Promise<ApkManifest | null>;
  readonly packageFile: (name: string) => ApkFile;
  /** 系统里属于本功能的下载任务，逐个给出身份标记。 */
  readonly jobs: () => ReadonlyArray<string>;
  /** 只留 `job` 的系统任务和 `file` 的缓存包，其余全部移除。 */
  readonly prune: (job: ApkTarget | null, file: ApkTarget | null) => Promise<void>;
  /** 接上同身份的任务（可能早已结束），没有才新建；连不上时一直等。`failed` 是网络下不来，本机错误抛出。 */
  readonly download: (
    target: ApkTarget,
    onProgress: (progress: ApkProgress) => void,
  ) => Promise<"done" | "failed" | "cancelled">;
  /** 界面还看得见，包括分屏时焦点在另一侧。 */
  readonly isVisible: () => boolean;
  /** 安装会结束进程，有会被打断的工作时不装。 */
  readonly isBusy: () => boolean;
  /** 系统支持免确认安装，且已允许本应用安装未知应用。 */
  readonly canAutoInstall: () => boolean;
  readonly delay: (milliseconds: number) => Promise<void>;
  /** 草稿和发件箱落盘；写不下就抛错。 */
  readonly flushPendingWrites: () => Promise<void>;
  /** 把包写进安装会话。 */
  readonly prepareInstall: (uri: string) => Promise<number>;
  /** 装上时进程直接结束，返回的都是没装成；`foreground` 是还没提交。 */
  readonly commitInstall: (session: number) => Promise<"needs-user" | "foreground" | "failed">;
  readonly abandonInstall: (session: number) => Promise<void>;
  readonly load: () => ApkUpdateSaved;
  /** 按调用顺序落盘；写不下就抛错。 */
  readonly save: (saved: ApkUpdateSaved) => Promise<void>;
}

interface Reading {
  clicked: boolean;
  /** 读的途中没下成的目标：自动流程不拿这一次读到的清单马上重下它。 */
  failed: ApkTarget | null;
  readonly request: AbortController;
  done: Promise<"read" | "unreachable" | "cancelled">;
}

const CANCELLED: ApkUpdateOutcome = { kind: "cancelled" };

/** 更新的唯一状态源，不随任何页面卸载。 */
export function createApkUpdateController(platform: ApkUpdatePlatform) {
  let state: ApkUpdateState = {
    autoUpdate: true,
    attempted: 0,
    dismissed: 0,
    target: null,
    phase: "idle",
    progress: null,
    checking: false,
    current: null,
  };
  const listeners = new Set<() => void>();
  let restored = false;
  let reading: Reading | null = null;
  /** 当前目标的下载结果。 */
  let transfer: Promise<ApkUpdateOutcome> = Promise.resolve(CANCELLED);
  /** 换一次目标加一，还在路上的步骤据此知道自己作废了。 */
  let epoch = 0;
  let departures = 0;
  /** 上次读到 GitHub 清单的时间。 */
  let checkedAt = 0;

  function change(next: Partial<ApkUpdateState>) {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  }

  function commit(next: Partial<ApkUpdateState>): Promise<void> {
    change(next);
    const { autoUpdate, target, phase, attempted, dismissed } = state;
    const ready = phase === "downloading" ? null : target;
    const saved = platform.save({ autoUpdate, ready, attempted, dismissed });
    // 存不下只影响重启后的记忆；要靠它的只有安装前那一次。
    saved.catch(() => {});
    return saved;
  }

  const unfinished = () => state.phase === "downloading" || state.phase === "verifying";
  const checkedWithin = (milliseconds: number) => Math.abs(Date.now() - checkedAt) < milliseconds;

  /** 换目标：旧目标的任务、缓存和还在路上的步骤一起作废。 */
  function aim(target: ApkTarget | null, otherwise: ApkUpdateOutcome = CANCELLED) {
    epoch += 1;
    void commit({ target, phase: target ? "downloading" : "idle", progress: null });
    const pruned = platform.prune(target, target);
    track(target ? fetchPackage(target, pruned) : pruned.then(() => otherwise));
  }

  function track(next: Promise<ApkUpdateOutcome>) {
    transfer = next;
    // 自动流程没人等结果；手动的错误由 `check` 交给界面。
    next.catch(() => {});
  }

  async function readManifest(
    url: string,
    source: ApkSource,
    signal: AbortSignal,
  ): Promise<ApkFound | null> {
    const manifest = await platform.loadManifest(url, signal).catch(() => null);
    if (manifest === null) return null;
    const { file, versionCode, integrity } = manifest;
    return { versionCode, integrity, source, url: apkDownloadUrl(url, file) };
  }

  /** 用户点的 GitHub 包下不来时，在没问过的电脑上找同一个包；身份和摘要仍是 GitHub 的。 */
  async function findBackup(target: ApkTarget, tried: string[]): Promise<ApkTarget | null> {
    if (!target.manual || target.source !== "github") return null;
    for (const url of platform.computerUrls()) {
      if (tried.includes(url)) continue;
      tried.push(url);
      const found = await readManifest(url, "computer", new AbortController().signal);
      if (found && isSameApk(found, target)) return { ...target, url: found.url, tried };
    }
    return null;
  }

  async function fetchPackage(target: ApkTarget, pruned: Promise<void>): Promise<ApkUpdateOutcome> {
    const mine = epoch;
    const stale = () => epoch !== mine;
    /** 作废后交出去的结果；换了地址就是新地址的结果。 */
    let moved: Promise<ApkUpdateOutcome> = Promise.resolve(CANCELLED);
    const moveTo = (backup: ApkTarget) => {
      aim(backup);
      moved = transfer;
      return moved;
    };
    const tried = [...(target.tried ?? [])];
    let seeking: Promise<ApkTarget | null> = Promise.resolve(null);
    /** 一次只问一台；找到过就不再问。 */
    const seek = () => {
      seeking = seeking.then((backup) => backup ?? (stale() ? null : findBackup(target, tried)));
      return seeking;
    };
    /** 有网却一个字节都没下到。已经下到一部分的留着续传。 */
    const stuck = () => state.progress?.waiting === "retry" && state.progress.bytes === 0;
    /** 没下成就什么都不留，尤其是系统任务。 */
    const giveUp = async (outcome: ApkUpdateOutcome) => {
      if (stale()) return moved;
      if (reading) reading.failed = target;
      void commit({ target: null, phase: "idle", progress: null });
      await platform.prune(null, null);
      return outcome;
    };
    try {
      await pruned;
      if (stale()) return moved;
      const file = platform.packageFile(apkPackageName(target));
      if (file.exists) void commit({ phase: "verifying" });
      // 没有摘要的旧包认不出是不是同一个，不复用。
      if (target.integrity !== null && (await verifiedApk(file, target.integrity))) {
        // 上次挪完包、还没移除系统任务时进程没了。
        if (!stale()) await platform.prune(null, target);
      } else {
        if (stale()) return moved;
        void commit({ phase: "downloading" });
        const result = await platform.download(target, (progress) => {
          if (stale()) return;
          change({ progress });
          if (!stuck()) return;
          void seek().then((backup) => {
            if (backup && !stale() && stuck()) void moveTo(backup);
          });
        });
        if (result === "failed") {
          const backup = await seek();
          return backup && !stale() ? moveTo(backup) : giveUp({ kind: "download-failed" });
        }
        if (result === "cancelled") return giveUp(CANCELLED);
        if (stale()) return moved;
        // 系统任务已经移走，核对期间进程没了也要记得这个目标。
        void commit({ phase: "verifying", progress: null });
        if (!(await verifiedApk(file, target.integrity))) return giveUp({ kind: "corrupt" });
      }
      if (stale()) return moved;
      void commit({ phase: "ready" });
      if (!platform.isVisible()) void leave().catch(() => {});
      return { kind: "ready" };
    } catch (error) {
      if (stale()) return moved;
      await giveUp(CANCELLED).catch(() => {});
      throw error;
    }
  }

  /** 进程启动后第一次用到时对账：以系统任务为准，认不出或不该有的移除。 */
  function restore() {
    if (restored) return;
    restored = true;
    const { ready, ...saved } = platform.load();
    change(saved);
    const usable = (target: ApkTarget | null): target is ApkTarget =>
      target !== null &&
      (platform.releases || target.source !== "github") &&
      isApkNewer(target.versionCode, platform.installedBuild());
    const tags = platform.jobs();
    const job = tags
      .map(parseApkJobTag)
      .filter(usable)
      .find((t) => t.manual || (saved.autoUpdate && t.versionCode > saved.dismissed));
    if (job) {
      aim(job);
    } else if (usable(ready) && platform.packageFile(apkPackageName(ready)).exists) {
      change({ target: ready, phase: "ready" });
      track(platform.prune(ready, ready).then(() => ({ kind: "ready" })));
    } else if (ready || tags.length > 0) {
      aim(null);
    }
  }

  /** 静默安装的状态条件，不含「试过没有」：发起安装的那一步会先把自己记成试过。 */
  function mayAutoInstall() {
    const { autoUpdate, target, phase, dismissed } = state;
    return (
      autoUpdate &&
      phase === "ready" &&
      target?.source === "github" &&
      target.versionCode > dismissed &&
      platform.canAutoInstall()
    );
  }

  /** 离开应用后会不会自己装；界面文案也用它。 */
  const willAutoInstall = () => mayAutoInstall() && state.target!.versionCode > state.attempted;

  /** 读一次清单，读到就用这一次的内容改状态。同时只有一次在读，点击会并进来。 */
  function read(clicked: boolean): Reading["done"] {
    const mine: Reading = reading ?? {
      clicked,
      failed: null,
      request: new AbortController(),
      done: Promise.resolve("cancelled"),
    };
    mine.clicked ||= clicked;
    change({ checking: mine.clicked || state.target === null });
    if (mine !== reading) {
      reading = mine;
      mine.done = settle(mine);
    }
    return mine.done;
  }

  async function settle(mine: Reading) {
    const { signal } = mine.request;
    let found = platform.releases
      ? await readManifest(RELEASE_MANIFEST_URL, "github", signal)
      : null;
    // 清单只在用户点了、GitHub 读不到、手上也没有目标时才改问电脑。
    if (found === null && mine.clicked && state.target === null) {
      for (const url of platform.computerUrls()) {
        if (signal.aborted || found !== null) break;
        found = await readManifest(url, "computer", signal);
      }
    }
    if (signal.aborted) return "cancelled";
    reading = null;
    if (found) apply(found, mine);
    change({ checking: false });
    return found ? "read" : "unreachable";
  }

  function apply(found: ApkFound, { clicked, failed }: Reading) {
    const installedBuild = platform.installedBuild();
    const { target, autoUpdate, dismissed } = state;
    const newer = isApkNewer(found.versionCode, installedBuild);
    if (found.source === "github") checkedAt = Date.now();
    change({ current: newer ? null : Number(installedBuild) });
    // 用户又点了一次，就当没取消过。
    if (clicked && found.versionCode <= dismissed) void commit({ dismissed: 0 });
    const plan = planApkUpdate({
      found,
      installedBuild,
      current: target,
      clicked,
      autoUpdate,
      dismissed,
    });
    if (plan.kind === "aim") {
      if (clicked || !failed || !isSameApk(found, failed)) aim(plan.target);
    } else if (plan.kind === "drop") aim(null, newer ? CANCELLED : { kind: "current" });
    else if (plan.kind === "confirm") void commit({ target: { ...target!, source: "github" } });
  }

  /** `clicked` 由用户点击发起：不限网络，也重试取消过的版本。 */
  async function check(clicked: boolean): Promise<ApkUpdateOutcome> {
    restore();
    if (!clicked && !(platform.releases && (state.autoUpdate || unfinished()))) return CANCELLED;
    const result = await read(clicked);
    if (result === "cancelled") return CANCELLED;
    if (result === "unreachable" && state.target === null) return { kind: "unreachable" };
    return transfer;
  }

  /** 回到前台：手上有目标，或距上次读到清单够久，才重读。 */
  async function enter() {
    if (state.target !== null || !checkedWithin(RECHECK_MS)) await check(false);
  }

  /** 用户点取消：没下完的丢掉，下好的留着等用户点；自动流程都不再碰这个版本。 */
  async function cancel() {
    restore();
    reading?.request.abort();
    reading = null;
    void commit({
      checking: false,
      dismissed: Math.max(state.dismissed, state.target?.versionCode ?? 0),
    });
    if (!unfinished()) return;
    aim(null);
    await transfer;
  }

  /**
   * 用户要现在就拿到 `target`：不等 Wi-Fi 改用流量，或待装的包坏了重新下（没坏就直接用）。
   * 期间已换目标或已经在下就不动。
   */
  async function downloadNow(target: ApkTarget): Promise<ApkUpdateOutcome> {
    if (state.target !== target) return CANCELLED;
    if (state.progress?.waiting === "wifi" || state.phase === "ready")
      aim({ ...target, manual: true });
    return transfer;
  }

  async function setAutoUpdate(autoUpdate: boolean) {
    restore();
    void commit({ autoUpdate });
    if (autoUpdate) {
      await check(false);
    } else if (unfinished() && !state.target?.manual) {
      aim(null);
      await transfer;
    }
  }

  /** 应用离开前台时调用。 */
  async function leave() {
    restore();
    const departure = ++departures;
    const { target } = state;
    if (target === null || !willAutoInstall()) return;
    /** 每个异步步骤之后都问一遍。换了目标要么不再是已下好，要么下好时算又一次离开，都会变假。 */
    const valid = () =>
      departure === departures && mayAutoInstall() && !platform.isVisible() && !platform.isBusy();

    if (!checkedWithin(FRESH_MS) && (await read(false)) !== "read") return;
    await platform.delay(INSTALL_GRACE_MS);
    if (!valid()) return;
    try {
      await platform.flushPendingWrites();
    } catch {
      return;
    }
    if (!valid()) return;
    const file = platform.packageFile(apkPackageName(target));
    if (!(await verifiedApk(file, target.integrity))) {
      if (state.target === target) aim(null);
      return;
    }
    if (!valid()) return;
    const session = await platform.prepareInstall(file.uri).catch(() => null);
    const before = state.attempted;
    const attempted = target.versionCode;
    // 先确认记住了再提交：记不住的话，没装成时每次离开都会重试。写不成会话也算试过。
    const remembered = await commit({ attempted }).then(
      () => platform.load().attempted === attempted,
      () => false,
    );
    if (!valid()) {
      void commit({ attempted: before });
    } else if (session !== null && remembered) {
      if ((await install(session)) === "foreground") void commit({ attempted: before });
      return;
    }
    if (session !== null) await platform.abandonInstall(session);
  }

  async function install(session: number) {
    const mine = epoch;
    change({ phase: "installing" });
    try {
      return await platform.commitInstall(session);
    } finally {
      if (epoch === mine) change({ phase: "ready" });
    }
  }

  return {
    getState: (): ApkUpdateState => {
      restore();
      return state;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    willAutoInstall,
    check,
    enter,
    leave,
    cancel,
    downloadNow,
    setAutoUpdate,
  };
}
