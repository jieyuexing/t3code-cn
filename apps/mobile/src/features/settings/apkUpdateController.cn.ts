import {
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
  /** 试过免确认安装的版本：没装成就只等用户点，不反复尝试。 */
  readonly attempted: number | null;
  /** 用户点取消的版本：自动更新不再下它。 */
  readonly dismissed: number | null;
}

export const DEFAULT_SAVED: ApkUpdateSaved = {
  autoUpdate: true,
  ready: null,
  attempted: null,
  dismissed: null,
};

export interface ApkUpdateState extends ApkUpdateSaved {
  readonly activity: "idle" | "checking" | "downloading" | "verifying" | "installing";
  readonly progress: ApkProgress | null;
  readonly current: number | null;
}

export interface ApkUpdatePlatform {
  readonly installedBuild: () => string | null;
  readonly urls: () => ReadonlyArray<string>;
  readonly loadManifest: (url: string, signal: AbortSignal) => Promise<ApkManifest | null>;
  readonly packageFile: (name: string) => ApkFile;
  /** 系统下载器：同名任务接着下，别的版本丢掉。 */
  readonly download: (
    url: string,
    name: string,
    allowMetered: boolean,
    onProgress: (progress: ApkProgress) => void,
  ) => Promise<"done" | "failed" | "cancelled">;
  readonly cancelDownload: () => Promise<void>;
  readonly discardPackages: () => Promise<void>;
  readonly isForeground: () => boolean;
  /** 安装会结束进程，有会被打断的工作时不装。 */
  readonly isBusy: () => boolean;
  readonly delay: (milliseconds: number) => Promise<void>;
  readonly beforeInstall: () => Promise<void>;
  /** 装上时进程直接结束，返回的都是没装成。 */
  readonly installSilently: (uri: string) => Promise<"needs-user" | "foreground" | "failed">;
  readonly load: () => ApkUpdateSaved;
  readonly save: (saved: ApkUpdateSaved) => void;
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
  let run: {
    readonly request: AbortController;
    readonly manual: boolean;
    versionCode: number | null;
    readonly outcome: Promise<ApkUpdateOutcome>;
  } | null = null;
  let installing = false;
  let departures = 0;

  function update(next: Partial<ApkUpdateState>) {
    load();
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  }

  function persist(next: Partial<ApkUpdateSaved>) {
    update(next);
    const { autoUpdate, ready, attempted, dismissed } = state;
    platform.save({ autoUpdate, ready, attempted, dismissed });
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
    if (
      isApkNewer(manifest, platform.installedBuild()) &&
      (await verifiedApk(platform.packageFile(manifest.file), ready.integrity))
    ) {
      return;
    }
    persist({ ready: null });
    await platform.discardPackages();
  }

  async function find(request: AbortController, manual: boolean): Promise<ApkUpdateOutcome> {
    // 取消过的请求不再改界面，免得盖掉后一次的状态。
    const show = (next: Partial<ApkUpdateState>) => {
      if (!request.signal.aborted) update(next);
    };
    show({ activity: "checking", progress: null, current: null });
    const outcome = await findApkUpdate({
      urls: platform.urls(),
      installedBuild: platform.installedBuild(),
      signal: request.signal,
      loadManifest: platform.loadManifest,
      download: async (url, manifest) => {
        if (run?.request === request) run.versionCode = manifest.versionCode;
        if (!manual && manifest.versionCode === state.dismissed) return { kind: "cancelled" };
        // 清单换了版本，旧包作废（原生侧下载前删文件）。
        if (state.ready && state.ready.versionCode !== manifest.versionCode) {
          persist({ ready: null });
        }
        show({ activity: "downloading", progress: null });
        return downloadApkPackage({
          manifest,
          signal: request.signal,
          file: platform.packageFile,
          fetchFile: (name) =>
            platform.download(url, name, manual, (progress) => show({ progress })),
          onVerifying: () => show({ activity: "verifying", progress: null }),
        });
      },
    });
    if (request.signal.aborted) return { kind: "cancelled" };
    if (outcome.kind === "ready") {
      const { versionCode, integrity } = outcome.manifest;
      persist({ ready: { versionCode, integrity } });
    } else if (outcome.kind === "current") {
      show({ current: outcome.versionCode });
      // 发布方撤回了已下好的版本。
      if (state.ready) {
        persist({ ready: null });
        await platform.discardPackages();
      }
    }
    return outcome;
  }

  /** `manual` 由用户点击发起：不限网络，也重试取消过的版本。 */
  function check(manual: boolean): Promise<ApkUpdateOutcome> {
    load();
    if (run) return run.outcome;
    if (!manual && !state.autoUpdate) return Promise.resolve({ kind: "cancelled" });
    if (manual && state.dismissed !== null) persist({ dismissed: null });
    const request = new AbortController();
    const current = {
      request,
      manual,
      versionCode: null,
      outcome: Promise.resolve()
        .then(() => find(request, manual))
        .finally(() => {
          // 取消过的请求已经交出界面，后面可能开了新的一次。
          if (run?.request !== request) return;
          run = null;
          update({ activity: "idle", progress: null });
          if (!platform.isForeground()) void installWhenAway();
        }),
    };
    run = current;
    return current.outcome;
  }

  function stop() {
    const stopped = run;
    run = null;
    stopped?.request.abort();
    update({ activity: "idle", progress: null });
    return stopped;
  }

  /** 用户点取消：丢掉已下的部分，自动更新也不再下这个版本。 */
  async function cancel() {
    const stopped = stop();
    if (!stopped) return;
    if (stopped.versionCode !== null) persist({ dismissed: stopped.versionCode });
    await platform.cancelDownload();
  }

  /** 正在等 Wi-Fi 时用户要求现在就下。 */
  function downloadNow(): Promise<ApkUpdateOutcome> {
    stop();
    return check(true);
  }

  async function setAutoUpdate(autoUpdate: boolean) {
    persist({ autoUpdate });
    if (autoUpdate) {
      await check(false);
    } else if (run && !run.manual) {
      stop();
      await platform.cancelDownload();
    }
  }

  const installable = () => !platform.isForeground() && !platform.isBusy() && state.autoUpdate;

  /** 应用离开前台时调用。 */
  async function installWhenAway() {
    load();
    const ready = state.ready;
    if (!ready || !state.autoUpdate || state.attempted === ready.versionCode) return;
    const departure = ++departures;
    await platform.delay(INSTALL_GRACE_MS);
    // 宽限期里又出去过一次，以最后一次离开起算。
    if (departure !== departures || installing) return;
    if (!installable() || state.ready?.versionCode !== ready.versionCode) return;
    installing = true;
    try {
      await platform.beforeInstall();
      const file = platform.packageFile(apkPackageName(ready.versionCode));
      if (!(await verifiedApk(file, ready.integrity))) {
        persist({ ready: null });
        return;
      }
      if (!installable()) return;
      // 先记下再装：装不成、甚至进程中途没了，都不会一遍遍重试。
      persist({ attempted: ready.versionCode });
      update({ activity: "installing" });
      const result = await platform.installSilently(file.uri);
      if (result === "foreground") persist({ attempted: null });
    } finally {
      installing = false;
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
