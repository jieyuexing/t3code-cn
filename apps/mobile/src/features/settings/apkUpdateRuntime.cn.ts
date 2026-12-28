import { requireNativeModule } from "expo";
import * as Application from "expo-application";
import { File, Paths } from "expo-file-system";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { AppState, Platform } from "react-native";

import { isYuezhanBrand } from "../../lib/appBrand.cn";
import { isAudioSessionHeld } from "../../lib/audioSession";
import { isForegroundHandoffActive } from "../../lib/foreground-handoff";
import { appAtomRegistry } from "../../state/atom-registry";
import { composerAttachmentUploadsAtom } from "../../state/composer-attachment-uploads";
import { environmentPresentations } from "../../state/presentation";
import { environmentSession } from "../../state/session";
import { dispatchingQueuedMessageIdsAtom } from "../../state/use-thread-outbox";
import { cameraLease, microphoneLease } from "../liveCamera/captureLease.cn";
import { voiceConversation } from "../voiceAssistant/voiceConversation.cn";
import { defaultFlushPendingWrites } from "../updates/app-updates";
import { voiceInputAtom } from "../voice-input/VoiceInputProvider";
import {
  apkManifestUrls,
  apkPackageName,
  fetchApkManifest,
  openApkInstaller,
  verifiedApk,
} from "./apkUpdate.cn";
import {
  type ApkProgress,
  type ApkReady,
  createApkUpdateController,
  DEFAULT_SAVED,
} from "./apkUpdateController.cn";

interface ApkUpdateNative {
  packageUri(name: string): string;
  download(
    url: string,
    name: string,
    allowMetered: boolean,
    replaceMetered: boolean,
  ): Promise<"done" | "failed" | "cancelled">;
  cancel(): Promise<void>;
  discard(): Promise<void>;
  delay(milliseconds: number): Promise<void>;
  prepareInstall(uri: string): Promise<number | null>;
  commitInstall(session: number): Promise<"needs-user" | "foreground" | "failed">;
  abandonInstall(session: number): Promise<void>;
  addListener(event: "onProgress", listener: (progress: ApkProgress) => void): { remove(): void };
}

const native = () => requireNativeModule<ApkUpdateNative>("T3ApkUpdate");

const RECHECK_MS = 30 * 60_000;

// 流式连接 atom 没有订阅者时只给初始的 none，要一直订阅着现读才准。
export const manifestUrlsAtom = Atom.make((get) =>
  apkManifestUrls(
    [...get(environmentPresentations.presentationsAtom)].flatMap(([id, presentation]) => {
      if (presentation.connection.phase !== "connected") return [];
      const prepared = get(environmentSession.preparedConnectionValueAtom(id));
      return Option.isSome(prepared) ? [prepared.value] : [];
    }),
    isYuezhanBrand,
  ),
);

const settingsFile = () => new File(Paths.document, "t3-apk-update.json");

const packageFile = (name: string) => new File(native().packageUri(name));

/** 用户点按安装：交给系统安装器确认。缓存的包不在了或核对不过返回 false。 */
export async function openReadyApk(ready: ApkReady): Promise<boolean> {
  const file = packageFile(apkPackageName(ready.versionCode));
  if (!(await verifiedApk(file, ready.integrity))) return false;
  await openApkInstaller(file.uri, async () =>
    requireNativeModule<{ openFile(uri: string, mimeType: string): Promise<void> }>(
      "T3NativeControls",
    ),
  );
  return true;
}

/** 安装会结束进程，这些工作会被打断。 */
function isBusy(): boolean {
  return (
    isForegroundHandoffActive() ||
    isAudioSessionHeld() ||
    cameraLease.held ||
    microphoneLease.held ||
    voiceConversation.get() !== null ||
    appAtomRegistry.get(voiceInputAtom).session.getSnapshot().state.phase !== "idle" ||
    Object.values(appAtomRegistry.get(composerAttachmentUploadsAtom)).some(
      (upload) => upload.status === "uploading",
    ) ||
    Object.keys(appAtomRegistry.get(dispatchingQueuedMessageIdsAtom)).length > 0
  );
}

export const apkUpdate = createApkUpdateController({
  installedBuild: () => Application.nativeBuildVersion,
  urls: () => appAtomRegistry.get(manifestUrlsAtom),
  loadManifest: (url, signal) =>
    fetchApkManifest(url, signal, fetch, (milliseconds) => native().delay(milliseconds)),
  packageFile,
  download: async (url, name, { allowMetered, replaceMetered }, onProgress) => {
    const subscription = native().addListener("onProgress", onProgress);
    try {
      return await native().download(url, name, allowMetered, replaceMetered);
    } finally {
      subscription.remove();
    }
  },
  cancelDownload: () => native().cancel(),
  discardPackages: () => native().discard(),
  isForeground: () => AppState.currentState === "active",
  isBusy,
  delay: (milliseconds) => native().delay(milliseconds),
  flushPendingWrites: defaultFlushPendingWrites,
  prepareInstall: (uri) => native().prepareInstall(uri),
  commitInstall: (session) => native().commitInstall(session),
  abandonInstall: (session) => native().abandonInstall(session),
  load: () => {
    try {
      const file = settingsFile();
      return file.exists ? { ...DEFAULT_SAVED, ...JSON.parse(file.textSync()) } : DEFAULT_SAVED;
    } catch {
      return DEFAULT_SAVED;
    }
  },
  save: (saved) => {
    try {
      settingsFile().write(JSON.stringify(saved));
    } catch {
      // 存不下只影响重启后的记忆，本次照常。
    }
  },
});

/** 启动和回到前台时检查并下载，离开应用时安装。开发包签名不同，不参与。 */
export function installApkAutoUpdate(): () => void {
  if (Platform.OS !== "android" || __DEV__) return () => {};
  let checkedAt = 0;
  // 缓存核对完再检查；自动流程不弹任何提示，失败等下一次机会。
  const restored = apkUpdate.restore().catch(() => {});
  const check = () =>
    void restored
      .then(() => apkUpdate.check(false))
      .then(
        (outcome) => {
          if (outcome.kind === "current" || outcome.kind === "ready") checkedAt = Date.now();
        },
        () => {},
      );
  const appState = AppState.addEventListener("change", (next) => {
    if (next === "background") void apkUpdate.installWhenAway().catch(() => {});
    else if (next === "active" && Date.now() - checkedAt > RECHECK_MS) check();
  });
  check();
  // 电脑来源要等连上后才有地址，之前没查成的补查一次。
  const unsubscribe = appAtomRegistry.subscribe(manifestUrlsAtom, (urls) => {
    if (checkedAt === 0 && urls.length > 0) check();
  });
  return () => {
    appState.remove();
    unsubscribe();
  };
}
