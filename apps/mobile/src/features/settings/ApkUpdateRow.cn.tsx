import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { isYuezhanBrand, useAppName } from "../../lib/appBrand.cn";
import { type ApkTarget, apkDownloadPercent } from "./apkUpdate.cn";
import type { ApkUpdateOutcome } from "./apkUpdateController.cn";
import { apkUpdate, computerUrlsAtom, openReadyApk } from "./apkUpdateRuntime.cn";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

const megabytes = (bytes: number) => Math.round(bytes / 1_048_576);

/** fork 安卓版：更新入口与自动更新开关；下载状态在控制器里，离开本页不受影响，见 fork-notes/apk-update.md。 */
export function ApkUpdateRow() {
  return Platform.OS === "android" ? <AndroidApkUpdateRow /> : null;
}

function AndroidApkUpdateRow() {
  const gt = useGT();
  const app = useAppName();
  const navigation = useNavigation();
  const computerUrls = useAtomValue(computerUrlsAtom);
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
        } else if (computerUrls[0] === undefined) {
          Dialog.alert(
            gt`No computer connected`,
            gt`Connect to T3 Code on your computer first. The update downloads from the same host.`,
          );
        } else {
          Dialog.alert(
            gt`Download service is off`,
            gt`Nothing answered at ${{ url: computerUrls[0] }}. Ask Claude to start the APK download service, then try again.`,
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
    const { target } = apkUpdate.getState();
    if (outcome.kind === "ready" && target) {
      await openReadyApk(target).catch(alertInstallerFailed);
    } else {
      report(outcome);
    }
  }

  async function install(target: ApkTarget) {
    if (!(await openReadyApk(target))) await checkAndInstall(() => apkUpdate.downloadNow(target));
  }

  const cancelDownload = () => void apkUpdate.cancel().catch(() => {});

  function chooseWhileWaiting(target: ApkTarget, bytes: number, total: number) {
    Dialog.alert(
      gt`Waiting for Wi-Fi`,
      bytes > 0 ? gt`What has been downloaded can only continue on Wi-Fi.` : undefined,
      [
        { text: gt`Keep waiting`, style: "cancel" },
        {
          text: gt`Download about ${{ megabytes: megabytes(target.integrity?.size ?? total) }} MB on mobile data`,
          onPress: () => void checkAndInstall(() => apkUpdate.downloadNow(target)),
        },
        { text: gt`Cancel download`, onPress: cancelDownload },
      ],
    );
  }

  function handlePress() {
    const { checking, phase, target, progress } = state;
    if (checking) {
      cancelDownload();
    } else if (target === null) {
      void checkAndInstall(() => apkUpdate.check(true));
    } else if (phase === "ready") {
      void install(target).catch(alertInstallerFailed);
    } else if (progress?.waiting === "wifi") {
      chooseWhileWaiting(target, progress.bytes, progress.total);
    } else if (phase === "downloading" && !progress?.bytes) {
      cancelDownload();
    } else {
      void Dialog.confirm({
        title: gt`Cancel this download?`,
        message: gt`What has been downloaded will be deleted.`,
        cancelText: gt`Keep downloading`,
        confirmText: gt`Cancel download`,
        onConfirm: cancelDownload,
      });
    }
  }

  function status() {
    const { checking, phase, progress, target, current } = state;
    if (checking) return gt`Checking…`;
    switch (phase) {
      case "verifying":
        return gt`Verifying download…`;
      case "installing":
        return gt`Installing…`;
      case "downloading": {
        if (progress?.waiting === "wifi") return gt`Waiting for Wi-Fi, tap for options`;
        if (progress?.waiting === "network") return gt`Waiting for the network, tap to cancel`;
        const percent = progress ? apkDownloadPercent(progress.bytes, progress.total) : null;
        return percent === null
          ? gt`Downloaded ${{ megabytes: megabytes(progress?.bytes ?? 0) }} MB, tap to cancel`
          : gt`Downloading ${{ percent }}%, tap to cancel`;
      }
    }
    if (target) {
      return apkUpdate.willAutoInstall()
        ? gt`Version ${{ versionCode: target.versionCode }} is downloaded and installs after you leave the app. Tap to install now`
        : gt`Version ${{ versionCode: target.versionCode }} is downloaded, tap to install`;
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
        disabled={state.phase === "installing"}
        onPress={handlePress}
      />
      {isYuezhanBrand ? (
        <>
          <SettingsSwitchRow
            icon="arrow.triangle.2.circlepath"
            label={gt`Automatic updates`}
            subtitle={gt`Download new versions on Wi-Fi and install them while you are away from the app`}
            value={state.autoUpdate}
            onValueChange={(value) => void apkUpdate.setAutoUpdate(value).catch(() => {})}
          />
          <Text textRole="footnote" className="px-4 pb-3 text-foreground-muted">
            {gt`${{ app }} is an unofficial, independent version based on the T3 Code source code. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.`}
          </Text>
        </>
      ) : null}
    </>
  );
}
