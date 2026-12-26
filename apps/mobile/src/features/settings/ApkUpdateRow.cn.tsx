import { useAtomValue } from "@effect/atom-react";
import { useFocusEffect } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Application from "expo-application";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react-native";
import { useCallback, useRef, useState } from "react";
import { Platform } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { isYuezhanBrand, useAppName } from "../../lib/appBrand.cn";
import { useEnvironments } from "../../state/environments";
import { environmentSession } from "../../state/session";
import {
  type ApkDownload,
  type ApkManifest,
  apkDownloadPercent,
  apkManifestUrls,
  downloadApkPackage,
  fetchApkManifest,
  findApkUpdate,
  openApkInstaller,
} from "./apkUpdate.cn";
import { SettingsRow } from "./components/SettingsRow";

type UpdateState =
  | { readonly phase: "idle" }
  | { readonly phase: "checking" }
  | { readonly phase: "downloading"; readonly bytes: number; readonly percent: number | null }
  | { readonly phase: "verifying" }
  | { readonly phase: "installing" }
  | { readonly phase: "current"; readonly versionCode: number };

// 流式连接 atom 没有订阅者时只给初始的 none，点按时现读会误报没连上，所以整页挂着订阅。
const manifestUrlsAtom = Atom.family((connectedKey: string) =>
  Atom.make((get) =>
    apkManifestUrls(
      connectedKey.split("\n").flatMap((id) => {
        if (!id) return [];
        const prepared = get(environmentSession.preparedConnectionValueAtom(id as EnvironmentId));
        return Option.isSome(prepared) ? [prepared.value] : [];
      }),
      isYuezhanBrand,
    ),
  ),
);

/** fork 安卓版：下载新包交给系统安装器；品牌版先走 GitHub，其余只走已连接电脑，见 fork-notes/apk-update.md。 */
export function ApkUpdateRow() {
  return Platform.OS === "android" ? <AndroidApkUpdateRow /> : null;
}

function AndroidApkUpdateRow() {
  const gt = useGT();
  const app = useAppName();
  const { environments } = useEnvironments();
  const connectedKey = environments
    .filter((environment) => environment.connection.phase === "connected")
    .map((environment) => environment.environmentId)
    .join("\n");
  const manifestUrls = useAtomValue(manifestUrlsAtom(connectedKey));
  const [state, setState] = useState<UpdateState>({ phase: "idle" });
  const requestRef = useRef<AbortController | null>(null);
  const cancel = useCallback(() => {
    requestRef.current?.abort();
    requestRef.current = null;
    setState((current) => (current.phase === "current" ? current : { phase: "idle" }));
  }, []);
  // 进下级页面只是失焦、不卸载，也要停，免得在别的页面上弹安装器。
  useFocusEffect(useCallback(() => cancel, [cancel]));

  async function run(request: AbortController) {
    // 取消过的请求不再改界面，免得盖掉后一次的状态。
    const show = (next: UpdateState) => {
      if (!request.signal.aborted) setState(next);
    };
    show({ phase: "checking" });
    const outcome = await findApkUpdate({
      urls: manifestUrls,
      installedBuild: Application.nativeBuildVersion,
      signal: request.signal,
      loadManifest: fetchApkManifest,
      download: (url, manifest) => downloadApk(url, manifest, request.signal, show),
    });
    switch (outcome.kind) {
      case "cancelled":
        return;
      case "current":
        setState({ phase: "current", versionCode: outcome.versionCode });
        return;
      case "unreachable":
        if (isYuezhanBrand) {
          Dialog.alert(
            gt`Update failed`,
            gt`GitHub could not be reached, and no connected computer offered an update. Check your network, or connect to your computer and start its APK download service, then try again.`,
          );
        } else if (manifestUrls[0] === undefined) {
          Dialog.alert(
            gt`No computer connected`,
            gt`Connect to T3 Code on your computer first. The update downloads from the same host.`,
          );
        } else {
          Dialog.alert(
            gt`Download service is off`,
            gt`Nothing answered at ${{ url: manifestUrls[0] }}. Ask Claude to start the APK download service, then try again.`,
          );
        }
        return;
      case "download-failed":
        Dialog.alert(
          gt`Download failed`,
          gt`Could not download the update. Check the connection and try again.`,
        );
        return;
      case "corrupt":
        Dialog.alert(
          gt`Verification failed`,
          gt`The downloaded file failed the size and checksum check and will not be installed. Try again.`,
        );
        return;
      case "ready":
        show({ phase: "installing" });
        await openApkInstaller(outcome.uri, request.signal, loadInstaller).catch(() => {
          if (request.signal.aborted) return;
          Dialog.alert(
            gt`Could not open the installer`,
            gt`Allow ${{ app }} to install unknown apps in Android settings, then try again.`,
          );
        });
    }
  }

  function handlePress() {
    // 检查或下载中再点一次就取消。
    if (requestRef.current) {
      cancel();
      return;
    }
    const request = new AbortController();
    requestRef.current = request;
    void run(request)
      .catch(() => {
        if (!request.signal.aborted) {
          Dialog.alert(gt`Update failed`, gt`Could not check for updates.`);
        }
      })
      .finally(() => {
        // 取消过的请求已经交出界面，后面可能开了新的一次。
        if (requestRef.current !== request) return;
        requestRef.current = null;
        setState((current) => (current.phase === "current" ? current : { phase: "idle" }));
      });
  }

  const value =
    state.phase === "checking"
      ? gt`Checking…`
      : state.phase === "downloading"
        ? state.percent === null
          ? gt`Downloaded ${{ megabytes: Math.round(state.bytes / 1_048_576) }} MB, tap to cancel`
          : gt`Downloading ${{ percent: state.percent }}%, tap to cancel`
        : state.phase === "verifying"
          ? gt`Verifying download…`
          : state.phase === "installing"
            ? gt`Opening installer…`
            : state.phase === "current"
              ? gt`Up to date (${{ versionCode: state.versionCode }})`
              : isYuezhanBrand
                ? gt`Downloads from GitHub, or from your computer when GitHub is unavailable`
                : gt`Download the newest APK from the connected computer`;

  return (
    <>
      <SettingsRow
        icon="arrow.down.circle"
        label={isYuezhanBrand ? gt`Check for updates` : gt`Update from computer`}
        value={value}
        valuePosition="below"
        disabled={state.phase === "installing"}
        onPress={handlePress}
      />
      {isYuezhanBrand ? (
        <Text textRole="footnote" className="px-4 pb-3 text-foreground-muted">
          {gt`${{ app }} is an unofficial, independent version based on the T3 Code source code. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.`}
        </Text>
      ) : null}
    </>
  );
}

async function downloadApk(
  url: string,
  manifest: ApkManifest,
  signal: AbortSignal,
  onState: (state: UpdateState) => void,
): Promise<ApkDownload> {
  onState({ phase: "downloading", bytes: 0, percent: null });
  const { Directory, File, Paths } = await import("expo-file-system");
  return downloadApkPackage({
    url,
    manifest,
    signal,
    createFile: (name) => {
      // 只留本次的包：约 100 MB，附件缓存的清理不管这个目录。
      const directory = new Directory(Paths.cache, "t3-apk-update");
      if (directory.exists) directory.delete();
      directory.create({ intermediates: true });
      return new File(directory, name);
    },
    fetchFile: (source, file) =>
      File.downloadFileAsync(source, file, {
        idempotent: true,
        signal,
        onProgress: ({ bytesWritten, totalBytes }) =>
          onState({
            phase: "downloading",
            bytes: bytesWritten,
            percent: apkDownloadPercent(bytesWritten, totalBytes),
          }),
      }),
    onVerifying: () => onState({ phase: "verifying" }),
  });
}

async function loadInstaller() {
  const { requireNativeModule } = await import("expo");
  return requireNativeModule<{ openFile(uri: string, mimeType: string): Promise<void> }>(
    "T3NativeControls",
  );
}
