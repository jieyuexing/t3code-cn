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

export interface ApkProgress {
  readonly bytes: number;
  readonly total: number;
  /** 暂停原因：等网络恢复，或有网但连不上、等系统重试。 */
  readonly waiting: "network" | "retry" | null;
}

export interface ApkUpdateOutcome {
  /** `ready` 可以直接打开安装器；`ready-later` 也下好了，但用户中途离开过，等用户点。 */
  readonly kind:
    | "ready"
    | "ready-later"
    | "current"
    | "unreachable"
    | "download-failed"
    | "corrupt"
    | "cancelled";
}

export interface ApkUpdateState {
  readonly target: ApkTarget | null;
  /** 没有目标时才是 `idle`。 */
  readonly phase: "idle" | "downloading" | "verifying" | "ready";
  readonly progress: ApkProgress | null;
  /** 正在读清单。 */
  readonly checking: boolean;
  /** 上次读到的清单没有新版时，本机的版本号。 */
  readonly current: number | null;
}

export interface ApkUpdatePlatform {
  /** 只有自建品牌版查 GitHub。 */
  readonly releases: boolean;
  readonly computerUrls: () => ReadonlyArray<string>;
  readonly installedBuild: () => string | null;
  readonly loadManifest: (url: string, signal: AbortSignal) => Promise<ApkManifest | null>;
  readonly packageFile: (name: string) => ApkFile;
  /** 系统里属于本功能的下载任务，逐个给出身份标记。 */
  readonly jobs: () => ReadonlyArray<string>;
  /** 只留 `job` 的系统任务和 `file` 的缓存包，其余全部移除。 */
  readonly prune: (job: ApkTarget | null, file: ApkTarget | null) => Promise<void>;
  /**
   * 接上同身份的任务，没有才新建；连不上时一直等。`failed` 是网络下不来，本机错误抛出。
   * 接上时已经结束的任务不报进度。
   */
  readonly download: (
    target: ApkTarget,
    onProgress: (progress: ApkProgress) => void,
  ) => Promise<"done" | "failed" | "cancelled">;
  /** 已下完、待装的目标。下载中的不在这里：它的身份写在系统任务上。 */
  readonly loadReady: () => ApkTarget | null;
  /** 按调用顺序落盘；写不下就抛错。 */
  readonly saveReady: (ready: ApkTarget | null) => Promise<void>;
}

interface Reading {
  readonly request: AbortController;
  done: Promise<"read" | "unreachable" | "cancelled">;
}

const CANCELLED: ApkUpdateOutcome = { kind: "cancelled" };

/** 更新的唯一状态源，不随任何页面卸载。只有用户点击会读清单、换目标或新建下载。 */
export function createApkUpdateController(platform: ApkUpdatePlatform) {
  let state: ApkUpdateState = {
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

  function change(next: Partial<ApkUpdateState>) {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  }

  function commit(next: Partial<ApkUpdateState>) {
    change(next);
    // 存不下只影响重启后的记忆。
    platform.saveReady(state.phase === "downloading" ? null : state.target).catch(() => {});
  }

  const unfinished = () => state.phase === "downloading" || state.phase === "verifying";

  /** 换目标：旧目标的任务、缓存和还在路上的步骤一起作废。 */
  function aim(target: ApkTarget | null, otherwise: ApkUpdateOutcome = CANCELLED) {
    epoch += 1;
    commit({ target, phase: target ? "downloading" : "idle", progress: null });
    const pruned = platform.prune(target, target);
    track(target ? fetchPackage(target, pruned) : pruned.then(() => otherwise));
  }

  function track(next: Promise<ApkUpdateOutcome>) {
    transfer = next;
    // 重启后接回来的没人等结果；用户点的由 `check` 交给界面。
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

  /** GitHub 的包下不来时，在没问过的电脑上找同一个包；身份和摘要仍是 GitHub 的。 */
  async function findBackup(target: ApkTarget, tried: string[], needed: () => boolean) {
    if (target.source !== "github") return null;
    for (const url of platform.computerUrls()) {
      if (!needed()) return null;
      if (tried.includes(url)) continue;
      tried.push(url);
      const found = await readManifest(url, "computer", new AbortController().signal);
      if (found && isSameApk(found, target)) return { ...target, url: found.url, tried };
    }
    return null;
  }

  /** `resumed` 是重启后接回来的系统任务：它若早已失败就到此为止，不替用户另开下载。 */
  async function fetchPackage(
    target: ApkTarget,
    pruned: Promise<void>,
    resumed = false,
  ): Promise<ApkUpdateOutcome> {
    const mine = epoch;
    const stale = () => epoch !== mine;
    /** 作废后交出去的结果；换了地址就是新地址的结果。 */
    let moved: Promise<ApkUpdateOutcome> = Promise.resolve(CANCELLED);
    const moveTo = (backup: ApkTarget) => {
      aim(backup);
      moved = transfer;
      return moved;
    };
    let running = !resumed;
    let failed = false;
    /** 有网却一个字节都没下到。已经下到一部分的留着续传。 */
    const stuck = () => state.progress?.waiting === "retry" && state.progress.bytes === 0;
    const needsBackup = () => !stale() && (failed || stuck());
    const tried = [...(target.tried ?? [])];
    let seeking: Promise<ApkTarget | null> = Promise.resolve(null);
    /** 一次只问一台；找到过就不再问。 */
    const seek = () => {
      seeking = seeking.then((backup) => backup ?? findBackup(target, tried, needsBackup));
      return seeking;
    };
    /** 没下成就什么都不留，尤其是系统任务。 */
    const giveUp = async (outcome: ApkUpdateOutcome) => {
      if (stale()) return moved;
      commit({ target: null, phase: "idle", progress: null });
      await platform.prune(null, null);
      return outcome;
    };
    try {
      await pruned;
      if (stale()) return moved;
      const file = platform.packageFile(apkPackageName(target));
      if (file.exists) commit({ phase: "verifying" });
      // 没有摘要的旧包认不出是不是同一个，不复用。
      if (target.integrity !== null && (await verifiedApk(file, target.integrity))) {
        // 上次挪完包、还没移除系统任务时进程没了。
        if (!stale()) await platform.prune(null, target);
      } else {
        if (stale()) return moved;
        commit({ phase: "downloading" });
        const result = await platform.download(target, (progress) => {
          running = true;
          if (stale()) return;
          change({ progress });
          if (!stuck()) return;
          void seek().then((backup) => {
            if (backup && needsBackup()) void moveTo(backup);
          });
        });
        if (result === "failed") {
          failed = running;
          const backup = running ? await seek() : null;
          return backup && !stale() ? moveTo(backup) : giveUp({ kind: "download-failed" });
        }
        if (result === "cancelled") return giveUp(CANCELLED);
        if (stale()) return moved;
        // 系统任务已经移走，核对期间进程没了也要记得这个目标。
        commit({ phase: "verifying", progress: null });
        if (!(await verifiedApk(file, target.integrity))) return giveUp({ kind: "corrupt" });
      }
      if (stale()) return moved;
      commit({ phase: "ready" });
      return { kind: "ready" };
    } catch (error) {
      if (stale()) return moved;
      await giveUp(CANCELLED).catch(() => {});
      throw error;
    }
  }

  /** 进程启动后第一次用到时对账：只接回用户点过的任务和下好的包，其余移除。不读清单。 */
  function restore() {
    if (restored) return;
    restored = true;
    const usable = (target: ApkTarget | null): target is ApkTarget =>
      target !== null &&
      (platform.releases || target.source !== "github") &&
      isApkNewer(target.versionCode, platform.installedBuild());
    const job = platform.jobs().map(parseApkJobTag).find(usable);
    if (job) {
      change({ target: job, phase: "downloading" });
      track(fetchPackage(job, platform.prune(job, job), true));
      return;
    }
    const saved = platform.loadReady();
    const ready =
      usable(saved) && platform.packageFile(apkPackageName(saved)).exists ? saved : null;
    if (ready) change({ target: ready, phase: "ready" });
    track(platform.prune(null, ready).then(() => (ready ? { kind: "ready" } : CANCELLED)));
  }

  /** 读一次清单，读到就用这一次的内容改状态。同时只有一次在读，再点会并进来。 */
  function read(): Reading["done"] {
    if (reading) return reading.done;
    const mine: Reading = {
      request: new AbortController(),
      done: Promise.resolve("cancelled"),
    };
    reading = mine;
    change({ checking: true });
    mine.done = settle(mine.request.signal);
    return mine.done;
  }

  async function settle(signal: AbortSignal) {
    let found = platform.releases
      ? await readManifest(RELEASE_MANIFEST_URL, "github", signal)
      : null;
    if (found === null) {
      for (const url of platform.computerUrls()) {
        if (signal.aborted || found !== null) break;
        found = await readManifest(url, "computer", signal);
      }
    }
    if (signal.aborted) return "cancelled";
    reading = null;
    if (found) apply(found);
    change({ checking: false });
    return found ? "read" : "unreachable";
  }

  function apply(found: ApkFound) {
    const installedBuild = platform.installedBuild();
    const newer = isApkNewer(found.versionCode, installedBuild);
    change({ current: newer ? null : Number(installedBuild) });
    const plan = planApkUpdate({ found, installedBuild, current: state.target });
    if (plan === "aim") aim(found);
    else if (plan === "drop") aim(null, { kind: "current" });
  }

  /** 用户中途离开过就不自动打开安装器。 */
  async function attended(work: Promise<ApkUpdateOutcome>): Promise<ApkUpdateOutcome> {
    const before = departures;
    const outcome = await work;
    return outcome.kind === "ready" && departures !== before ? { kind: "ready-later" } : outcome;
  }

  /** 用户点检查。已经在下就等它；已经下好的可以再查一次有没有更新的。 */
  async function check(): Promise<ApkUpdateOutcome> {
    restore();
    if (unfinished()) return transfer;
    const result = await read();
    return result === "read" ? transfer : { kind: result };
  }

  /** 用户点取消：没下完的丢掉，下好的留着等用户点。 */
  async function cancel() {
    restore();
    reading?.request.abort();
    reading = null;
    change({ checking: false });
    if (!unfinished()) return;
    aim(null);
    await transfer;
  }

  /** 用户点安装时缓存包坏了，重新下同一个包（没坏就直接用）。期间已换目标或已经在下就不动。 */
  async function redownload(target: ApkTarget): Promise<ApkUpdateOutcome> {
    if (state.target !== target) return CANCELLED;
    if (state.phase === "ready") aim(target);
    return transfer;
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
    check: () => attended(check()),
    redownload: (target: ApkTarget) => attended(redownload(target)),
    cancel,
    /** 用户离开了更新页或应用。 */
    leave: () => void (departures += 1),
  };
}
