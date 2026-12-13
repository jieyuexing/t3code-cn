#!/usr/bin/env bash
# fork 自建安卓版本机出包：production 包名、关 OTA、自有签名、递增 versionCode，只出 arm64。
# 用法：scripts/build-android-apk-cn.sh --signing-dir <目录> --out-dir <目录> [--init-script <gradle 初始化脚本>] [--install]
# 签名目录内放 release.jks 与 signing.properties（storePassword、keyPassword、keyAlias）。
# 可选环境变量：T3CODE_ANDROID_MAX_WORKERS（正整数或 auto，默认 8；只限 Gradle worker）。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MOBILE="$ROOT/apps/mobile"
SIGNING_DIR="" OUT_DIR="" INIT_SCRIPT="" INSTALL=0
while [ $# -gt 0 ]; do
  case "$1" in
    --signing-dir) SIGNING_DIR="$2"; shift 2 ;;
    --out-dir) OUT_DIR="$2"; shift 2 ;;
    --init-script) INIT_SCRIPT="$2"; shift 2 ;;
    --install) INSTALL=1; shift ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done
[ -f "$SIGNING_DIR/release.jks" ] && [ -f "$SIGNING_DIR/signing.properties" ] || { echo "签名目录缺 release.jks 或 signing.properties：$SIGNING_DIR" >&2; exit 2; }
[ -n "$OUT_DIR" ] || { echo "缺 --out-dir" >&2; exit 2; }
# 只限 Gradle worker 并发数，默认 8；auto 时不传 --max-workers，保留原行为。
MAX_WORKERS="${T3CODE_ANDROID_MAX_WORKERS:-8}"
if [ "$MAX_WORKERS" != auto ] && ! [[ "$MAX_WORKERS" =~ ^[1-9][0-9]*$ ]]; then
  echo "T3CODE_ANDROID_MAX_WORKERS 必须为正整数或 auto：$MAX_WORKERS" >&2
  exit 2
fi
# 只有 main 出的包进顶层：App「从电脑更新」只读顶层 latest.json，试用分支的包放 trial/，互不挤占。
[ "$(git -C "$ROOT" rev-parse --abbrev-ref HEAD)" = main ] || OUT_DIR="$OUT_DIR/trial"
mkdir -p "$OUT_DIR"
prop() { sed -n "s/^$1=//p" "$SIGNING_DIR/signing.properties"; }

export APP_VARIANT=production T3CODE_MOBILE_UPDATES_ENABLED=0 EXPO_NO_GIT_STATUS=1 NODE_ENV=production
export T3CODE_ANDROID_VERSION_CODE="${T3CODE_ANDROID_VERSION_CODE:-$(date +%y%m%d%H)}"
# 与官方发布同一组公开标识（见仓库根 .env.example），不是密钥。
export T3CODE_CLERK_PUBLISHABLE_KEY=pk_live_Y2xlcmsudDMuY29kZXMk T3CODE_CLERK_JWT_TEMPLATE=t3-relay \
  T3CODE_CLERK_CLI_OAUTH_CLIENT_ID=hzxSgY2cH10sDU2r T3CODE_RELAY_URL=https://relay.t3.codes
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
# 用户环境的 JAVA_HOME 可能是 Java 8，Gradle 要 17 以上。
export JAVA_HOME="${T3CODE_ANDROID_JAVA_HOME:-/opt/homebrew/opt/openjdk@17}"

cd "$MOBILE"
npx expo prebuild --clean --platform android --no-install

GRADLE_ARGS=(assembleRelease -PreactNativeArchitectures=arm64-v8a
  "-Pandroid.injected.signing.store.file=$SIGNING_DIR/release.jks"
  "-Pandroid.injected.signing.store.password=$(prop storePassword)"
  "-Pandroid.injected.signing.key.alias=$(prop keyAlias)"
  "-Pandroid.injected.signing.key.password=$(prop keyPassword)"
  -Dorg.gradle.internal.repository.max.retries=10 -Dorg.gradle.internal.repository.initial.backoff=1500)
# 只限 Gradle worker，不约束原生编译器或 Metro 等其他子进程并发。
[ "$MAX_WORKERS" = auto ] || GRADLE_ARGS+=("--max-workers=$MAX_WORKERS")
[ -n "$INIT_SCRIPT" ] && GRADLE_ARGS=(--init-script "$INIT_SCRIPT" "${GRADLE_ARGS[@]}")
# Java 不读 HTTPS_PROXY，按环境变量转成系统属性。
if [ -n "${HTTPS_PROXY:-}" ]; then
  proxy="${HTTPS_PROXY#*://}"; proxy="${proxy%/}"
  GRADLE_ARGS+=("-Dhttps.proxyHost=${proxy%:*}" "-Dhttps.proxyPort=${proxy##*:}"
    "-Dhttp.proxyHost=${proxy%:*}" "-Dhttp.proxyPort=${proxy##*:}"
    "-Dhttp.nonProxyHosts=localhost|127.0.0.1|maven.aliyun.com")
fi
cd android
for attempt in 1 2 3; do
  ./gradlew "${GRADLE_ARGS[@]}" && break
  [ "$attempt" = 3 ] && exit 1
  echo "第 $attempt 次构建失败，重试" >&2
done

APK="$MOBILE/android/app/build/outputs/apk/release/app-release.apk"
BUILD_TOOLS="$(ls -d "$ANDROID_HOME"/build-tools/* | tail -1)"
"$BUILD_TOOLS/apksigner" verify --print-certs "$APK" | grep -q "Android Debug" && { echo "APK 用了 debug 签名，停止" >&2; exit 1; }
BADGING="$("$BUILD_TOOLS/aapt" dump badging "$APK")"
VERSION_NAME="$(sed -n "s/.*versionName='\([^']*\)'.*/\1/p" <<<"$BADGING")"
VERSION_CODE="$(sed -n "s/.*versionCode='\([0-9]*\)'.*/\1/p" <<<"$BADGING")"
[ -n "$VERSION_CODE" ] || { echo "读不出 APK 的 versionCode" >&2; exit 1; }
OUT="$OUT_DIR/t3code-fork-$VERSION_NAME-$VERSION_CODE-$(git -C "$ROOT" rev-parse --short HEAD).apk"
# 出包目录经 tailscale serve 发给手机，留最新两个包：新包有问题时上一个还在。
cp "$APK" "$OUT"
# App 设置「关于 → 从电脑更新」读它找最新包；先写临时文件再改名，手机不会读到半截。
printf '{"file":"%s","versionCode":%s}\n' "$(basename "$OUT")" "$VERSION_CODE" >"$OUT_DIR/latest.json.tmp"
mv "$OUT_DIR/latest.json.tmp" "$OUT_DIR/latest.json"
ls -t "$OUT_DIR"/t3code-fork-*.apk | tail -n +3 | xargs rm -f
echo "APK：$OUT"
[ "$INSTALL" = 1 ] && adb install -r "$OUT"
exit 0
