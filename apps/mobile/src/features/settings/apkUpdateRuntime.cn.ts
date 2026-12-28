import { requireNativeModule } from "expo";
import * as Application from "expo-application";
import { File, Paths } from "expo-file-system";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { AppState, Platform } from "react-native";

import { appName, isYuezhanBrand } from "../../lib/appBrand.cn";
import { writeFileAtomically } from "../../lib/atomic-file";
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
  apkJobTag,
  apkPackageName,
  type ApkTarget,
  computerManifestUrls,
  fetchApkManifest,
  openApkInstaller,
  verifiedApk,
} from "./apkUpdate.cn";
import {
  type ApkProgress,
  type ApkUpdateSaved,
  createApkUpdateController,
  DEFAULT_SAVED,
  parseSaved,
} from "./apkUpdateController.cn";

interface ApkUpdateNative {
  packageUri(name: string): string;
  jobs(): string[];
  isVisible(): boolean;
  canAutoInstall(): boolean;
  prune(tag: string | null, name: string | null): Promise<void>;
  download(
    tag: string,
    title: string,
    url: string,
    name: string,
    allowMetered: boolean,
  ): Promise<"done" | "failed" | "cancelled">;
  delay(milliseconds: number): Promise<void>;
  prepareInstall(uri: string): Promise<number>;
  commitInstall(session: number): Promise<"needs-user" | "foreground" | "failed">;
  abandonInstall(session: number): Promise<void>;
  addListener(
    event: "onProgress",
    listener: (progress: ApkProgress & { readonly tag: string }) => void,
  ): { remove(): void };
}

const native = () => requireNativeModule<ApkUpdateNative>("T3ApkUpdate");

// 流式连接 atom 没有订阅者时只给初始的 none，要一直订阅着现读才准。
export const computerUrlsAtom = Atom.make((get) =>
  computerManifestUrls(
    [...get(environmentPresentations.presentationsAtom)].flatMap(([id, presentation]) => {
      if (presentation.connection.phase !== "connected") return [];
      const prepared = get(environmentSession.preparedConnectionValueAtom(id));
      return Option.isSome(prepared) ? [prepared.value] : [];
    }),
  ),
);

const settingsFile = () => new File(Paths.document, "t3-apk-update.json");

/** 写入排队，后改的不会被先改的盖掉。 */
let saving: Promise<void> = Promise.resolve();

function save(saved: ApkUpdateSaved): Promise<void> {
  const next = saving.then(() => writeFileAtomically(settingsFile(), JSON.stringify(saved)));
  saving = next.catch(() => {});
  return next;
}

const packageFile = (name: string) => new File(native().packageUri(name));

/** 用户点按安装：交给系统安装器确认。缓存的包不在了或核对不过返回 false。 */
export async function openReadyApk(target: ApkTarget): Promise<boolean> {
  const file = packageFile(apkPackageName(target));
  if (!(await verifiedApk(file, target.integrity))) return false;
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
  releases: isYuezhanBrand,
  computerUrls: () => appAtomRegistry.get(computerUrlsAtom),
  installedBuild: () => Application.nativeBuildVersion,
  loadManifest: (url, signal) =>
    fetchApkManifest(url, signal, fetch, (milliseconds) => native().delay(milliseconds)),
  packageFile,
  jobs: () => native().jobs(),
  prune: (job, file) => native().prune(job && apkJobTag(job), file && apkPackageName(file)),
  download: async (target, onProgress) => {
    const tag = apkJobTag(target);
    const subscription = native().addListener("onProgress", (progress) => {
      if (progress.tag === tag) onProgress(progress);
    });
    try {
      return await native().download(
        tag,
        `${appName()} ${target.versionCode}`,
        target.url,
        apkPackageName(target),
        target.manual,
      );
    } finally {
      subscription.remove();
    }
  },
  isVisible: () => native().isVisible(),
  isBusy,
  canAutoInstall: () => native().canAutoInstall(),
  delay: (milliseconds) => native().delay(milliseconds),
  flushPendingWrites: defaultFlushPendingWrites,
  prepareInstall: (uri) => native().prepareInstall(uri),
  commitInstall: (session) => native().commitInstall(session),
  abandonInstall: (session) => native().abandonInstall(session),
  load: () => {
    try {
      const file = settingsFile();
      return file.exists ? parseSaved(file.textSync()) : DEFAULT_SAVED;
    } catch {
      return parseSaved("");
    }
  },
  save,
});

/** 启动和回到前台时检查并下载，离开应用时安装；自动流程不弹提示，失败等下一次机会。开发包签名不同，不参与。 */
export function installApkAutoUpdate(): () => void {
  if (Platform.OS !== "android" || __DEV__) return () => {};
  const quietly = (step: () => Promise<unknown>) => void step().catch(() => {});
  quietly(() => apkUpdate.check(false));
  const appState = AppState.addEventListener("change", (next) => {
    if (next === "background") quietly(apkUpdate.leave);
    else if (next === "active") quietly(apkUpdate.enter);
  });
  // 用户点完就离开本页时，电脑地址也要读得到。
  const unmount = appAtomRegistry.mount(computerUrlsAtom);
  return () => {
    appState.remove();
    unmount();
  };
}
