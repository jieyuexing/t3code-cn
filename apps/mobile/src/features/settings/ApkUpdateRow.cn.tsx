import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { isYuezhanBrand, useAppName } from "../../lib/appBrand.cn";
import { type ApkUpdateOutcome, apkDownloadPercent } from "./apkUpdate.cn";
import { type ApkReady, willAutoInstall } from "./apkUpdateController.cn";
import { apkUpdate, manifestUrlsAtom, openReadyApk } from "./apkUpdateRuntime.cn";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

/** fork 安卓版：更新入口与自动更新开关；下载状态在控制器里，离开本页不受影响，见 fork-notes/apk-update.md。 */
export function ApkUpdateRow() {
  return Platform.OS === "android" ? <AndroidApkUpdateRow /> : null;
}

function AndroidApkUpdateRow() {
  const gt = useGT();
  const app = useAppName();
  const navigation = useNavigation();
  const manifestUrls = useAtomValue(manifestUrlsAtom);
  const state = useSyncExternalStore(apkUpdate.subscribe, apkUpdate.getState);
  // 弹窗和安装器只在用户还看着本页时出现。
  const watching = () => navigation.isFocused() && AppState.currentState === "active";

  function alertInstallerFailed() {
    Dialog.alert(
      gt`Could not open the installer`,
      gt`Allow ${{ app }} to install unknown apps in Android settings, then try again.`,
    );
  }

  function report(outcome: ApkUpdateOutcome) {
    switch (outcome.kind) {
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
    }
  }

  async function checkAndInstall(start: () => Promise<ApkUpdateOutcome>) {
    let outcome: ApkUpdateOutcome;
    try {
      outcome = await start();
    } catch {
      if (watching()) Dialog.alert(gt`Update failed`, gt`Could not check for updates.`);
      return;
    }
    if (!watching()) return;
    const { ready } = apkUpdate.getState();
    // 查不到清单时，已经下好的包仍然可以装。
    if (ready && (outcome.kind === "ready" || outcome.kind === "unreachable")) {
      const handled = await openReadyApk(ready).catch(() => {
        alertInstallerFailed();
        return true;
      });
      if (handled) return;
    }
    report(outcome);
  }

  async function install(ready: ApkReady) {
    if (!(await openReadyApk(ready))) await checkAndInstall(() => apkUpdate.check(true));
  }

  // 只等 Wi-Fi 的任务改用流量要从头下，已经下了一部分时先问。
  function downloadOnMobileData(bytes: number, total: number) {
    if (bytes <= 0) {
      void checkAndInstall(apkUpdate.downloadNow);
      return;
    }
    const size = total > 0 ? total : (state.trusted?.integrity?.size ?? 0);
    const megabytes = Math.round(size / 1_048_576);
    void Dialog.confirm({
      title: gt`Download about ${{ megabytes }} MB again on mobile data?`,
      message: gt`What has been downloaded can only continue on Wi-Fi.`,
      cancelText: gt`Keep waiting`,
      confirmText: gt`Download again`,
      onConfirm: () => void checkAndInstall(apkUpdate.downloadNow),
    });
  }

  function handlePress() {
    if (state.progress?.waiting === "wifi") {
      downloadOnMobileData(state.progress.bytes, state.progress.total);
    } else if (state.activity !== "idle") {
      // 检查或下载中再点一次就取消。
      void apkUpdate.cancel().catch(() => {});
    } else if (state.ready && state.autoUpdate) {
      void install(state.ready).catch(alertInstallerFailed);
    } else {
      void checkAndInstall(() => apkUpdate.check(true));
    }
  }

  function status() {
    const { activity, progress, ready, current } = state;
    switch (activity) {
      case "checking":
        return gt`Checking…`;
      case "verifying":
        return gt`Verifying download…`;
      case "installing":
        return gt`Installing…`;
      case "downloading": {
        if (progress?.waiting === "wifi") return gt`Waiting for Wi-Fi, tap to download now`;
        if (progress?.waiting === "network") return gt`Waiting for the network, tap to cancel`;
        const percent = progress ? apkDownloadPercent(progress.bytes, progress.total) : null;
        return percent === null
          ? gt`Downloaded ${{ megabytes: Math.round((progress?.bytes ?? 0) / 1_048_576) }} MB, tap to cancel`
          : gt`Downloading ${{ percent }}%, tap to cancel`;
      }
    }
    if (ready) {
      return willAutoInstall(state)
        ? gt`Version ${{ versionCode: ready.versionCode }} is downloaded and installs after you leave the app. Tap to install now`
        : gt`Version ${{ versionCode: ready.versionCode }} is downloaded, tap to install`;
    }
    if (current !== null) return gt`Up to date (${{ versionCode: current }})`;
    return isYuezhanBrand
      ? gt`Downloads from GitHub, or from your computer when GitHub is unavailable`
      : gt`Download the newest APK from the connected computer`;
  }

  return (
    <>
      <SettingsRow
        icon="arrow.down.circle"
        label={isYuezhanBrand ? gt`Check for updates` : gt`Update from computer`}
        value={status()}
        valuePosition="below"
        disabled={state.activity === "installing"}
        onPress={handlePress}
      />
      <SettingsSwitchRow
        icon="arrow.triangle.2.circlepath"
        label={gt`Automatic updates`}
        subtitle={gt`Download new versions on Wi-Fi and install them while you are away from the app`}
        value={state.autoUpdate}
        onValueChange={(value) => void apkUpdate.setAutoUpdate(value).catch(() => {})}
      />
      {isYuezhanBrand ? (
        <Text textRole="footnote" className="px-4 pb-3 text-foreground-muted">
          {gt`${{ app }} is an unofficial, independent version based on the T3 Code source code. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.`}
        </Text>
      ) : null}
    </>
  );
}
