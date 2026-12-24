import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Application from "expo-application";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Platform } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { beginForegroundHandoff } from "../../lib/foreground-handoff";
import { useEnvironments } from "../../state/environments";
import { environmentSession } from "../../state/session";
import {
  APK_MIME_TYPE,
  type ApkManifest,
  apkDownloadPercent,
  apkDownloadUrl,
  apkManifestUrls,
  isApkNewer,
  isApkServiceDown,
  parseApkManifest,
} from "./apkUpdate.cn";
import { SettingsRow } from "./components/SettingsRow";

type UpdateState =
  | { readonly phase: "idle" }
  | { readonly phase: "checking" }
  | { readonly phase: "downloading"; readonly bytes: number; readonly percent: number | null }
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
    ),
  ),
);

/** fork 自建安卓版：从已连接电脑的 `/apk` 下载新包并交给系统安装器，见 fork-notes/apk-update.md。 */
export function ApkUpdateRow() {
  return Platform.OS === "android" ? <AndroidApkUpdateRow /> : null;
}

function AndroidApkUpdateRow() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const connectedKey = environments
    .filter((environment) => environment.connection.phase === "connected")
    .map((environment) => environment.environmentId)
    .join("\n");
  const manifestUrls = useAtomValue(manifestUrlsAtom(connectedKey));
  const [state, setState] = useState<UpdateState>({ phase: "idle" });
  const requestRef = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts the in-flight APK download when the screen unmounts
  useEffect(() => () => requestRef.current?.abort(), []);

  async function run(request: AbortController) {
    const urls = manifestUrls;
    if (urls.length === 0) {
      Dialog.alert(
        gt`No computer connected`,
        gt`Connect to T3 Code on your computer first. The update downloads from the same host.`,
      );
      return;
    }
    setState({ phase: "checking" });
    const found = await findManifest(urls, request.signal);
    if (request.signal.aborted) return;
    if (found === null) {
      Dialog.alert(
        gt`Download service is off`,
        gt`Nothing answered at ${{ url: urls[0] }}. Ask Claude to start the APK download service, then try again.`,
      );
      return;
    }
    if (!isApkNewer(found.manifest, Application.nativeBuildVersion)) {
      setState({ phase: "current", versionCode: found.manifest.versionCode });
      return;
    }
    setState({ phase: "downloading", bytes: 0, percent: null });
    const uri = await downloadApk(
      apkDownloadUrl(found.url, found.manifest.file),
      found.manifest.file,
      request.signal,
      (bytes, totalBytes) =>
        setState({ phase: "downloading", bytes, percent: apkDownloadPercent(bytes, totalBytes) }),
    ).catch((cause: unknown) => {
      if (request.signal.aborted) return null;
      Dialog.alert(
        gt`Download failed`,
        isApkServiceDown(cause)
          ? gt`The download service stopped. Ask Claude to start it, then try again.`
          : gt`Could not download the update. Check the connection and try again.`,
      );
      return null;
    });
    if (uri === null || request.signal.aborted) return;
    setState({ phase: "installing" });
    await openInstaller(uri).catch(() =>
      Dialog.alert(
        gt`Could not open the installer`,
        gt`Allow T3 Code to install unknown apps in Android settings, then try again.`,
      ),
    );
  }

  function handlePress() {
    // 检查或下载中再点一次就取消。
    if (requestRef.current) {
      requestRef.current.abort();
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
        : state.phase === "installing"
          ? gt`Opening installer…`
          : state.phase === "current"
            ? gt`Up to date (${{ versionCode: state.versionCode }})`
            : gt`Download the newest APK from the connected computer`;

  return (
    <SettingsRow
      icon="arrow.down.circle"
      label={gt`Update from computer`}
      value={value}
      valuePosition="below"
      disabled={state.phase === "installing"}
      onPress={handlePress}
    />
  );
}

async function findManifest(
  urls: ReadonlyArray<string>,
  signal: AbortSignal,
): Promise<{ readonly url: string; readonly manifest: ApkManifest } | null> {
  for (const url of urls) {
    const manifest = await fetch(url, { signal, headers: { "Cache-Control": "no-cache" } })
      .then((response) => (response.ok ? response.text() : ""))
      .then(parseApkManifest)
      .catch(() => null);
    if (signal.aborted) return null;
    if (manifest !== null) return { url, manifest };
  }
  return null;
}

async function downloadApk(
  url: string,
  fileName: string,
  signal: AbortSignal,
  onProgress: (bytes: number, totalBytes: number) => void,
): Promise<string> {
  const { Directory, File, Paths } = await import("expo-file-system");
  // 每次只留一个包：约 100 MB，附件缓存的清理不管这个目录。
  const directory = new Directory(Paths.cache, "t3-apk-update");
  if (directory.exists) directory.delete();
  directory.create({ intermediates: true });
  const file = new File(directory, fileName);
  try {
    await File.downloadFileAsync(url, file, {
      idempotent: true,
      signal,
      onProgress: ({ bytesWritten, totalBytes }) => onProgress(bytesWritten, totalBytes),
    });
  } catch (cause) {
    // 取消或失败留下的半截包不留到下次。
    if (directory.exists) directory.delete();
    throw cause;
  }
  return file.uri;
}

async function openInstaller(uri: string): Promise<void> {
  const { requireNativeModule } = await import("expo");
  // 安卓切到安装器会报后台，期间不能拆连接。
  const endHandoff = beginForegroundHandoff();
  try {
    await requireNativeModule<{ openFile(uri: string, mimeType: string): Promise<void> }>(
      "T3NativeControls",
    ).openFile(uri, APK_MIME_TYPE);
  } finally {
    endHandoff();
  }
}
