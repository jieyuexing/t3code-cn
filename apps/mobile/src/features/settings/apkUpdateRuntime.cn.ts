import { requireNativeModule } from "expo";
import * as Application from "expo-application";
import { File, Paths } from "expo-file-system";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { Platform } from "react-native";

import { appName, isYuezhanBrand } from "../../lib/appBrand.cn";
import { writeFileAtomically } from "../../lib/atomic-file";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { environmentSession } from "../../state/session";
import {
  apkJobTag,
  apkPackageName,
  type ApkTarget,
  computerManifestUrls,
  fetchApkManifest,
  openApkInstaller,
  parseReadyApk,
  verifiedApk,
} from "./apkUpdate.cn";
import { type ApkProgress, createApkUpdateController } from "./apkUpdateController.cn";

interface ApkUpdateNative {
  packageUri(name: string): string;
  jobs(): string[];
  prune(tag: string | null, name: string | null): Promise<void>;
  download(
    tag: string,
    title: string,
    url: string,
    name: string,
  ): Promise<"done" | "failed" | "cancelled">;
  delay(milliseconds: number): Promise<void>;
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

function saveReady(ready: ApkTarget | null): Promise<void> {
  const next = saving.then(() => writeFileAtomically(settingsFile(), JSON.stringify({ ready })));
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
      );
    } finally {
      subscription.remove();
    }
  },
  loadReady: () => {
    try {
      return parseReadyApk(settingsFile().textSync());
    } catch {
      return null;
    }
  },
  saveReady,
});

/** 启动时接回用户点过、还没下完的下载，不检查新版。开发包签名不同，不参与。 */
export function installApkUpdateResume(): () => void {
  if (Platform.OS !== "android" || __DEV__) return () => {};
  try {
    apkUpdate.getState();
  } catch (error) {
    console.warn("Could not resume the APK download", error);
  }
  // 用户点完就离开本页时，电脑地址也要读得到。
  return appAtomRegistry.mount(computerUrlsAtom);
}
