import {
  type ApkDownload,
  type ApkFile,
  type ApkIntegrity,
  type ApkManifest,
  type ApkUpdateOutcome,
  apkPackageName,
  downloadApkPackage,
  findApkUpdate,
  isApkNewer,
  verifiedApk,
} from "./apkUpdate.cn";

/** 离开应用后等这么久还没回来才装：切出去复制一句话不该让应用重启。 */
export const INSTALL_GRACE_MS = 30_000;

export interface ApkProgress {
  readonly bytes: number;
  readonly total: number;
  /** 暂停原因：等不计费网络，或等网络恢复。 */
  readonly waiting: "wifi" | "network" | null;
}

export interface ApkReady {
  readonly versionCode: number;
  readonly integrity: ApkIntegrity | null;
}

/** 落盘的部分。 */
export interface ApkUpdateSaved {
  readonly autoUpdate: boolean;
  readonly ready: ApkReady | null;
  /** 见过的大小和摘要：旧格式清单和重启都冲不掉。 */
  readonly trusted: ApkReady | null;
  /** 用户点过要下的版本：关开关不删它的任务，重启后接着显示进度。 */
  readonly requested: number | null;
  /** 试过免确认安装的版本：没装成就只等用户点，不反复尝试。 */
  readonly attempted: number | null;
  /** 用户点取消的版本：自动更新不再下它，也不装它。 */
  readonly dismissed: number | null;
}

export const DEFAULT_SAVED: ApkUpdateSaved = {
  autoUpdate: true,
  ready: null,
  trusted: null,
  requested: null,
  attempted: null,
  dismissed: null,
};

/** 下好的版本还会不会自己装上；界面文案和安装前的核对共用。没有可信摘要的包只能手动装。 */
export function willAutoInstall({ autoUpdate, ready, attempted, dismissed }: ApkUpdateSaved) {
  return (
    autoUpdate &&
    ready !== null &&
    ready.integrity !== null &&
    attempted !== ready.versionCode &&
    dismissed !== ready.versionCode
  );
}

export interface ApkUpdateState extends ApkUpdateSaved {
  readonly activity: "idle" | "checking" | "downloading" | "verifying" | "installing";
  readonly progress: ApkProgress | null;
  readonly current: number | null;
}

export interface ApkNetwork {
  readonly allowMetered: boolean;
  /** 只等 Wi-Fi 的任务已经下了一部分时也丢掉重下；系统改不了已有任务的网络限制。 */
  readonly replaceMetered: boolean;
}

export interface ApkUpdatePlatform {
  readonly installedBuild: () => string | null;
  readonly urls: () => ReadonlyArray<string>;
  readonly loadManifest: (url: string, signal: AbortSignal) => Promise<ApkManifest | null>;
  readonly packageFile: (name: string) => ApkFile;
  /** 系统下载器：同名任务接着下，别的版本丢掉。本机写盘等错误抛出，`failed` 只代表网络。 */
  readonly download: (
    url: string,
    name: string,
    network: ApkNetwork,
    onProgress: (progress: ApkProgress) => void,
  ) => Promise<"done" | "failed" | "cancelled">;
  readonly cancelDownload: () => Promise<void>;
  readonly discardPackages: () => Promise<void>;
  readonly isForeground: () => boolean;
  /** 安装会结束进程，有会被打断的工作时不装。 */
  readonly isBusy: () => boolean;
  readonly delay: (milliseconds: number) => Promise<void>;
  /** 草稿和发件箱落盘；写不下就抛错。 */
  readonly flushPendingWrites: () => Promise<void>;
  /** 把包写进安装会话；系统要求用户确认时返回 null。 */
  readonly prepareInstall: (uri: string) => Promise<number | null>;
  /** 装上时进程直接结束，返回的都是没装成。 */
  readonly commitInstall: (session: number) => Promise<"needs-user" | "foreground" | "failed">;
  readonly abandonInstall: (session: number) => Promise<void>;
  readonly load: () => ApkUpdateSaved;
  readonly save: (saved: ApkUpdateSaved) => void;
}

interface Run {
  readonly request: AbortController;
  readonly manual: boolean;
  versionCode: number | null;
  outcome: Promise<ApkUpdateOutcome>;
}

/** 下载和安装的唯一状态源，不随任何页面卸载。 */
export function createApkUpdateController(platform: ApkUpdatePlatform) {
  let state: ApkUpdateState = {
    ...DEFAULT_SAVED,
    activity: "idle",
    progress: null,
    current: null,
  };
  let loaded = false;
  const listeners = new Set<() => void>();
  let run: Run | null = null;
  let departures = 0;

  function update(next: Partial<ApkUpdateState>) {
    load();
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  }

  function persist(next: Partial<ApkUpdateSaved>) {
    update(next);
    const { autoUpdate, ready, trusted, requested, attempted, dismissed } = state;
    platform.save({ autoUpdate, ready, trusted, requested, attempted, dismissed });
  }

  function load() {
    if (loaded) return;
    loaded = true;
    state = { ...state, ...platform.load() };
  }

  /** 已装到这个版本或更新时丢掉缓存的包。 */
  async function restore() {
    load();
    const { ready } = state;
    if (ready === null) return;
    const manifest = { file: apkPackageName(ready.versionCode), ...ready };
    const usable =
      isApkNewer(manifest, platform.installedBuild()) &&
      (await verifiedApk(platform.packageFile(manifest.file), ready.integrity));
    // 核对要几秒，期间开始的检查说了算。
    if (usable || run || state.ready !== ready) return;
    persist({ ready: null });
    await platform.discardPackages();
  }

  function findIn(
    urls: ReadonlyArray<string>,
    signal: AbortSignal,
    download: (url: string, manifest: ApkManifest) => Promise<ApkDownload>,
  ) {
    return findApkUpdate({
      urls,
      installedBuild: platform.installedBuild(),
      signal,
      known: [state.ready, state.trusted],
      loadManifest: platform.loadManifest,
      download,
    });
  }

  /** 只读清单不下载：现在发布的是什么。 */
  function published() {
    return findIn(platform.urls(), new AbortController().signal, async (_url, manifest) => ({
      kind: "ready",
      uri: "",
      manifest,
    }));
  }

  async function find(
    urls: ReadonlyArray<string>,
    request: AbortController,
    manual: boolean,
    replaceMetered: boolean,
  ): Promise<ApkUpdateOutcome> {
    // 取消过的请求不再改界面，免得盖掉后一次的状态。
    const show = (next: Partial<ApkUpdateState>) => {
      if (!request.signal.aborted) update(next);
    };
    show({ activity: "checking", progress: null, current: null });
    const outcome = await findIn(urls, request.signal, async (url, manifest) => {
      const { versionCode, integrity } = manifest;
      if (run?.request === request) run.versionCode = versionCode;
      if (!manual) {
        if (versionCode === state.dismissed) return { kind: "cancelled" };
        // 开关关着只接着下用户点过的版本；发布方换了版就连旧任务一起丢掉。
        if (!state.autoUpdate && versionCode !== state.requested) {
          persist({ ready: null, requested: null });
          await platform.discardPackages();
          return { kind: "cancelled" };
        }
      }
      persist({
        ready: state.ready?.versionCode === versionCode ? state.ready : null,
        trusted: integrity ? { versionCode, integrity } : state.trusted,
        requested: manual || state.requested === versionCode ? versionCode : null,
      });
      show({ activity: "downloading", progress: null });
      return downloadApkPackage({
        manifest,
        signal: request.signal,
        file: platform.packageFile,
        fetchFile: (name) =>
          platform.download(url, name, { allowMetered: manual, replaceMetered }, (progress) =>
            show({ progress }),
          ),
        onVerifying: () => show({ activity: "verifying", progress: null }),
      });
    });
    if (request.signal.aborted) return { kind: "cancelled" };
    if (outcome.kind === "ready") {
      const { versionCode, integrity } = outcome.manifest;
      persist({ ready: { versionCode, integrity }, requested: null });
    } else if (outcome.kind === "corrupt") {
      persist({ ready: null, requested: null });
    } else if (outcome.kind === "current") {
      show({ current: outcome.versionCode });
      persist({ ready: null, requested: null });
      // 发布方撤回时，系统里可能还挂着任务、缓存里还留着包。
      await platform.discardPackages();
    }
    return outcome;
  }

  function start(manual: boolean, replaceMetered: boolean): Promise<ApkUpdateOutcome> {
    const request = new AbortController();
    const current: Run = {
      request,
      manual,
      versionCode: null,
      outcome: Promise.resolve({ kind: "cancelled" }),
    };
    const readyBefore = state.ready?.versionCode;
    run = current;
    current.outcome = Promise.resolve()
      .then(async () => {
        const tried = platform.urls();
        const outcome = await find(tried, request, manual, replaceMetered);
        // 查的途中电脑才连上：为新来的备用来源补查这一次。
        const missed =
          (outcome.kind === "unreachable" || outcome.kind === "download-failed") &&
          platform.urls().some((url) => !tried.includes(url));
        return missed ? find(platform.urls(), request, manual, replaceMetered) : outcome;
      })
      .finally(() => {
        // 取消过的请求已经交出界面，后面可能开了新的一次。
        if (run?.request !== request) return;
        run = null;
        update({ activity: "idle", progress: null });
        // 只为这次新下好的版本接着安装；安装流程里也会发起检查，不能互相触发下去。
        const fresh = state.ready && state.ready.versionCode !== readyBefore;
        if (fresh && !platform.isForeground()) void installWhenAway();
      });
    return current.outcome;
  }

  /** 旧任务还在等时清单可能已换版或撤回：变了才放下旧请求，系统任务留给下一次认领。 */
  async function recheck(observed: Run): Promise<ApkUpdateOutcome> {
    const latest = await published();
    const unchanged =
      latest.kind === "unreachable" ||
      (latest.kind === "ready" && latest.manifest.versionCode === observed.versionCode);
    if (unchanged || run !== observed) return (run ?? observed).outcome;
    stop();
    return start(observed.manual, false);
  }

  /** `manual` 由用户点击发起：不限网络，也重试取消过的版本。 */
  function check(manual: boolean): Promise<ApkUpdateOutcome> {
    load();
    if (run) return !manual && run.versionCode !== null ? recheck(run) : run.outcome;
    // 开关关着时，只为用户点过、还没下完的版本跑。
    if (!manual && !state.autoUpdate && state.requested === null) {
      return Promise.resolve({ kind: "cancelled" });
    }
    if (manual && state.dismissed !== null) persist({ dismissed: null });
    return start(manual, false);
  }

  function stop() {
    const stopped = run;
    run = null;
    stopped?.request.abort();
    update({ activity: "idle", progress: null });
    return stopped;
  }

  /** 用户点取消：丢掉已下的部分，自动更新也不再下、不装这个版本。 */
  async function cancel() {
    const stopped = stop();
    if (!stopped) return;
    persist({ requested: null, dismissed: stopped.versionCode ?? state.dismissed });
    await platform.cancelDownload();
  }

  /** 用户要求现在就用当前网络下，丢掉只等 Wi-Fi 的任务。 */
  function downloadNow(): Promise<ApkUpdateOutcome> {
    stop();
    return start(true, true);
  }

  async function setAutoUpdate(autoUpdate: boolean) {
    persist({ autoUpdate });
    if (autoUpdate) {
      await check(false);
      return;
    }
    // 用户点过的下载留着；其余系统任务都是自动发起的，控制器已经脱手的也要清。
    if (state.requested !== null || run?.manual) return;
    stop();
    await platform.cancelDownload();
  }

  /** 应用离开前台时调用。 */
  async function installWhenAway() {
    load();
    const target = state.ready;
    if (!target || !willAutoInstall(state)) return;
    const departure = ++departures;
    /** 这次安装还算不算数：每个异步步骤之后都问一遍，旧的离开自动作废。 */
    const valid = () =>
      departure === departures &&
      willAutoInstall(state) &&
      state.ready?.versionCode === target.versionCode &&
      state.ready.integrity?.sha256 === target.integrity?.sha256 &&
      !platform.isForeground() &&
      !platform.isBusy();

    // 装之前看一眼清单：读不到就下次再说，撤回或换版走一次正常检查。
    // Android 15 起应用离开几秒后系统就断它的网，宽限期满时读不到，所以一离开就读。
    const latest = await published();
    if (departure !== departures || latest.kind === "unreachable") return;
    if (
      latest.kind !== "ready" ||
      latest.manifest.versionCode !== target.versionCode ||
      latest.manifest.integrity?.sha256 !== target.integrity?.sha256
    ) {
      await check(false);
      return;
    }
    await platform.delay(INSTALL_GRACE_MS);
    if (!valid()) return;
    try {
      await platform.flushPendingWrites();
    } catch {
      return;
    }
    if (!valid()) return;
    const file = platform.packageFile(apkPackageName(target.versionCode));
    if (!(await verifiedApk(file, target.integrity))) {
      if (state.ready?.versionCode === target.versionCode) persist({ ready: null });
      return;
    }
    if (!valid()) return;
    let session: number | null;
    try {
      session = await platform.prepareInstall(file.uri);
    } catch {
      // 被后来的离开顶掉会话也会抛错，只有最新的这次能记「试过」。
      if (departure === departures) persist({ attempted: target.versionCode });
      return;
    }
    // 复制整包要几秒，提交前再问一次。
    if (!valid()) {
      if (session !== null) await platform.abandonInstall(session);
      return;
    }
    // 先记下再提交：装不成、甚至进程中途没了，都不会一遍遍重试。
    persist({ attempted: target.versionCode });
    if (session === null) return;
    update({ activity: "installing" });
    try {
      if ((await platform.commitInstall(session)) === "foreground") persist({ attempted: null });
    } finally {
      if (state.activity === "installing") update({ activity: "idle" });
    }
  }

  return {
    getState: (): ApkUpdateState => {
      load();
      return state;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    restore,
    check,
    cancel,
    downloadNow,
    setAutoUpdate,
    installWhenAway,
  };
}
