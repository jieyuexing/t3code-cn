#!/usr/bin/env bash
# fork 自建安卓版出包：production 包名、关 OTA、自有签名、递增 versionCode，只出 arm64。
# 用法：
#   1) 本机全流程（默认）：
#      scripts/build-android-apk-cn.sh --signing-dir <目录> --out-dir <目录> [--init-script <gradle>] [--install]
#   2) 仅编未签名 APK（给台式机 WSL 或本机调试用）：
#      scripts/build-android-apk-cn.sh --unsigned --out-apk <目标文件> [--init-script <gradle>]
#   3) 后置对齐 + 签名 + 验签 + 发布：
#      scripts/build-android-apk-cn.sh --sign-apk <未签名.apk> --signing-dir <目录> --out-dir <目录> [--commit <短提交>] [--branch <分支名>] [--install]
# 签名目录内放 release.jks 与 signing.properties（storePassword、keyPassword、keyAlias）。
# 可选环境变量：T3CODE_ANDROID_MAX_WORKERS（正整数或 auto，默认 8；只限 Gradle worker）、
#   CMAKE_BUILD_PARALLEL_LEVEL（正整数，限制原生 CMake 并行编译）、T3CODE_ANDROID_JAVA_HOME。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MOBILE="$ROOT/apps/mobile"

to_abs() {
  case "$1" in
    /*) printf '%s\n' "$1" ;;
    *) printf '%s/%s\n' "$PWD" "$1" ;;
  esac
}

need_val() {
  [ "$1" -ge 2 ] || { echo "参数 $2 缺少值" >&2; exit 2; }
}

WORK_TMP=""
cleanup() {
  unset T3_KS_PASS T3_KEY_PASS
  if [ -n "$WORK_TMP" ] && [ -d "$WORK_TMP" ]; then
    rm -rf "$WORK_TMP"
  fi
}
trap cleanup EXIT

SIGNING_DIR="" OUT_DIR="" INIT_SCRIPT="" INSTALL=0
UNSIGNED=0 OUT_APK="" SIGN_APK="" COMMIT="" BRANCH=""
while [ $# -gt 0 ]; do
  case "$1" in
    --signing-dir) need_val $# "$1"; SIGNING_DIR="$2"; shift 2 ;;
    --out-dir) need_val $# "$1"; OUT_DIR="$2"; shift 2 ;;
    --init-script) need_val $# "$1"; INIT_SCRIPT="$2"; shift 2 ;;
    --install) INSTALL=1; shift ;;
    --unsigned) UNSIGNED=1; shift ;;
    --out-apk) need_val $# "$1"; OUT_APK="$2"; shift 2 ;;
    --sign-apk) need_val $# "$1"; SIGN_APK="$2"; shift 2 ;;
    --commit) need_val $# "$1"; COMMIT="$2"; shift 2 ;;
    --branch) need_val $# "$1"; BRANCH="$2"; shift 2 ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done

if [ "$UNSIGNED" = 1 ] && [ -n "$SIGN_APK" ]; then
  echo "--unsigned 与 --sign-apk 不能混用" >&2
  exit 2
fi
if [ "$UNSIGNED" = 1 ] && [ "$INSTALL" = 1 ]; then
  echo "--unsigned 与 --install 不能混用" >&2
  exit 2
fi

if [ "$UNSIGNED" = 1 ]; then
  [ -n "$OUT_APK" ] || { echo "--unsigned 模式必须传 --out-apk" >&2; exit 2; }
  [ -z "$COMMIT" ] && [ -z "$BRANCH" ] || { echo "--commit/--branch 仅用于 --sign-apk 模式" >&2; exit 2; }
elif [ -n "$SIGN_APK" ]; then
  [ -z "$OUT_APK" ] || { echo "--out-apk 仅用于 --unsigned 模式" >&2; exit 2; }
  [ -z "$INIT_SCRIPT" ] || { echo "--init-script 不用于 --sign-apk 模式" >&2; exit 2; }
  [ -f "$SIGN_APK" ] || { echo "未签名 APK 不存在：$SIGN_APK" >&2; exit 2; }
  [ -f "$SIGNING_DIR/release.jks" ] && [ -f "$SIGNING_DIR/signing.properties" ] || {
    echo "签名目录缺 release.jks 或 signing.properties：$SIGNING_DIR" >&2
    exit 2
  }
  [ -n "$OUT_DIR" ] || { echo "缺 --out-dir" >&2; exit 2; }
else
  [ -z "$OUT_APK" ] || { echo "--out-apk 仅用于 --unsigned 模式" >&2; exit 2; }
  [ -z "$COMMIT" ] && [ -z "$BRANCH" ] || { echo "--commit/--branch 仅用于 --sign-apk 模式" >&2; exit 2; }
  [ -f "$SIGNING_DIR/release.jks" ] && [ -f "$SIGNING_DIR/signing.properties" ] || {
    echo "签名目录缺 release.jks 或 signing.properties：$SIGNING_DIR" >&2
    exit 2
  }
  [ -n "$OUT_DIR" ] || { echo "缺 --out-dir" >&2; exit 2; }
fi

if [ -n "$INIT_SCRIPT" ]; then
  INIT_SCRIPT="$(to_abs "$INIT_SCRIPT")"
  [ -f "$INIT_SCRIPT" ] || { echo "Gradle init script 不存在：$INIT_SCRIPT" >&2; exit 2; }
fi
[ -n "$SIGNING_DIR" ] && SIGNING_DIR="$(to_abs "$SIGNING_DIR")"
[ -n "$OUT_DIR" ] && OUT_DIR="$(to_abs "$OUT_DIR")"
[ -n "$OUT_APK" ] && OUT_APK="$(to_abs "$OUT_APK")"
[ -n "$SIGN_APK" ] && SIGN_APK="$(to_abs "$SIGN_APK")"

# 只限 Gradle worker 并发数，默认 8；auto 时不传 --max-workers，保留原行为。
MAX_WORKERS="${T3CODE_ANDROID_MAX_WORKERS:-8}"
if [ "$MAX_WORKERS" != auto ] && ! [[ "$MAX_WORKERS" =~ ^[1-9][0-9]*$ ]]; then
  echo "T3CODE_ANDROID_MAX_WORKERS 必须为正整数或 auto：$MAX_WORKERS" >&2
  exit 2
fi
if [ -n "${CMAKE_BUILD_PARALLEL_LEVEL:-}" ]; then
  if ! [[ "$CMAKE_BUILD_PARALLEL_LEVEL" =~ ^[1-9][0-9]*$ ]]; then
    echo "CMAKE_BUILD_PARALLEL_LEVEL 必须为正整数：$CMAKE_BUILD_PARALLEL_LEVEL" >&2
    exit 2
  fi
  export CMAKE_BUILD_PARALLEL_LEVEL
fi

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
# 用户环境的 JAVA_HOME 可能是 Java 8，Gradle 要 17 以上；Linux 上若未传 T3CODE_ANDROID_JAVA_HOME 则沿用已有 JAVA_HOME。
if [ -n "${T3CODE_ANDROID_JAVA_HOME:-}" ]; then
  export JAVA_HOME="$T3CODE_ANDROID_JAVA_HOME"
elif [ "$(uname -s)" != Linux ]; then
  export JAVA_HOME="/opt/homebrew/opt/openjdk@17"
elif [ -n "${JAVA_HOME:-}" ]; then
  export JAVA_HOME
fi
# apksigner 从 PATH 找 java，不看 JAVA_HOME。
[ -z "${JAVA_HOME:-}" ] || export PATH="$JAVA_HOME/bin:$PATH"

prop() { sed -n "s/^$1=//p" "$SIGNING_DIR/signing.properties" | head -n 1 | tr -d '\r'; }

latest_build_tools() {
  local stable
  stable="$(ls -d "$ANDROID_HOME"/build-tools/* 2>/dev/null | grep -Ev -- '-(rc|alpha|beta)' | sort -V | tail -1 || true)"
  if [ -n "$stable" ]; then
    printf '%s\n' "$stable"
    return 0
  fi
  ls -d "$ANDROID_HOME"/build-tools/* 2>/dev/null | sort -V | tail -1 || true
}

# 公开发版只认带来源记录的包：<apk>.source.json 记下干净工作树的完整提交和这个文件的摘要。
clean_head() {
  local dirty
  # 源码副本没有自己的 .git 时，不能拿外层仓库的提交顶替。
  [ "$(git -C "$ROOT" rev-parse --show-toplevel 2>/dev/null)" -ef "$ROOT" ] || return 0
  dirty="$(git -C "$ROOT" status --porcelain --untracked-files=all 2>/dev/null)" || return 0
  [ -n "$dirty" ] || git -C "$ROOT" rev-parse HEAD 2>/dev/null || true
}

file_sha256() { shasum -a 256 "$1" | cut -d' ' -f1; }

write_source_record() {
  rm -f "$1.source.json"
  if [ -z "$2" ]; then
    echo "本步未写来源记录（没有自己的 .git、工作树不干净、中途有变动或输入包没有记录）；台式机路径由本机包装脚本补写" >&2
    return 0
  fi
  printf '{"commit":"%s","sha256":"%s"}\n' "$2" "$(file_sha256 "$1")" >"$1.source.json"
}

# 未签名包的记录须与它的摘要和 --commit 都对得上，签名包才沿用。
recorded_commit() {
  local commit
  [ -f "$1.source.json" ] || return 0
  commit="$(sed -n 's/^{"commit":"\([0-9a-f]\{40\}\)","sha256":"'"$(file_sha256 "$1")"'"}$/\1/p' "$1.source.json")"
  [[ "$commit" != "$2"* ]] || printf '%s\n' "$commit"
}

publish_signed_apk() {
  local signed_apk="$1" commit_sha="$2" source_commit="$3"
  local badging version_name version_code out old_apk
  badging="$("$BUILD_TOOLS/aapt" dump badging "$signed_apk")"
  version_name="$(sed -n "s/.*versionName='\([^']*\)'.*/\1/p" <<<"$badging")"
  version_code="$(sed -n "s/.*versionCode='\([0-9]*\)'.*/\1/p" <<<"$badging")"
  [ -n "$version_code" ] || { echo "读不出 APK 的 versionCode" >&2; exit 1; }
  mkdir -p "$OUT_DIR"
  out="$OUT_DIR/t3code-fork-$version_name-$version_code-$commit_sha.apk"
  # 出包目录经 tailscale serve 发给手机，留最新两个包：新包有问题时上一个还在。
  cp "$signed_apk" "$out.tmp"
  mv -f "$out.tmp" "$out"
  write_source_record "$out" "$source_commit"
  # App 设置「关于 → 从电脑更新」读它找最新包；先写临时文件再改名，手机不会读到半截。
  # 带大小和摘要，App 从电脑下到的包才能核对并静默安装。
  printf '{"file":"%s","versionCode":%s,"size":%s,"sha256":"%s"}\n' "$(basename "$out")" "$version_code" \
    "$(($(wc -c <"$out")))" "$(file_sha256 "$out")" >"$OUT_DIR/latest.json.tmp"
  mv -f "$OUT_DIR/latest.json.tmp" "$OUT_DIR/latest.json"
  while IFS= read -r old_apk; do
    [ -n "$old_apk" ] && rm -f "$old_apk" "$old_apk.source.json"
  done < <(ls -t "$OUT_DIR"/t3code-fork-*.apk | tail -n +3)
  echo "APK：$out"
  [ "$INSTALL" = 1 ] && adb install -r "$out"
  return 0
}

SOURCE_COMMIT=""
[ -n "$SIGN_APK" ] || SOURCE_COMMIT="$(clean_head)"

if [ -n "$SIGN_APK" ]; then
  [ -n "$BRANCH" ] || BRANCH="$(git -C "$ROOT" rev-parse --abbrev-ref HEAD)"
  # 只有 main 出的包进顶层：App「从电脑更新」只读顶层 latest.json，试用分支的包放 trial/，互不挤占。
  [ "$BRANCH" = main ] || OUT_DIR="$OUT_DIR/trial"
  [ -n "$COMMIT" ] || COMMIT="$(git -C "$ROOT" rev-parse --short HEAD)"
  if ! [[ "$COMMIT" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || [[ "$COMMIT" == *..* ]]; then
    echo "--commit 含非法字符：$COMMIT" >&2
    exit 2
  fi

  BUILD_TOOLS="$(latest_build_tools)"
  [ -n "$BUILD_TOOLS" ] && [ -d "$BUILD_TOOLS" ] || { echo "找不到 Android build-tools：$ANDROID_HOME/build-tools" >&2; exit 1; }

  WORK_TMP="$(mktemp -d)"
  ALIGNED_APK="$WORK_TMP/aligned.apk"
  SIGNED_APK="$WORK_TMP/signed.apk"
  # 原路径可能在签名途中被另一次构建覆盖：包与来源记录只取一次，之后只认这份副本。
  INPUT_APK="$WORK_TMP/input.apk"
  cp "$SIGN_APK" "$INPUT_APK"
  [ ! -f "$SIGN_APK.source.json" ] || cp "$SIGN_APK.source.json" "$INPUT_APK.source.json"
  SOURCE_COMMIT="$(recorded_commit "$INPUT_APK" "$COMMIT")"

  "$BUILD_TOOLS/zipalign" -f -P 16 4 "$INPUT_APK" "$ALIGNED_APK"

  T3_KS_PASS="$(prop storePassword)"
  T3_KEY_PASS="$(prop keyPassword)"
  KEY_ALIAS="$(prop keyAlias)"
  [ -n "$KEY_ALIAS" ] && [ -n "$T3_KS_PASS" ] && [ -n "$T3_KEY_PASS" ] || {
    unset T3_KS_PASS T3_KEY_PASS
    echo "signing.properties 缺少 keyAlias、storePassword 或 keyPassword" >&2
    exit 1
  }
  export T3_KS_PASS T3_KEY_PASS
  sign_rc=0
  "$BUILD_TOOLS/apksigner" sign \
    --ks "$SIGNING_DIR/release.jks" \
    --ks-key-alias "$KEY_ALIAS" \
    --ks-pass env:T3_KS_PASS \
    --key-pass env:T3_KEY_PASS \
    --out "$SIGNED_APK" \
    "$ALIGNED_APK" || sign_rc=$?
  unset T3_KS_PASS T3_KEY_PASS
  [ "$sign_rc" -eq 0 ] || exit "$sign_rc"

  VERIFY_OUT="$("$BUILD_TOOLS/apksigner" verify --print-certs "$SIGNED_APK")"
  if grep -q "Android Debug" <<<"$VERIFY_OUT"; then
    echo "APK 用了 debug 签名，停止" >&2
    exit 1
  fi
  "$BUILD_TOOLS/zipalign" -c -P 16 4 "$SIGNED_APK"

  publish_signed_apk "$SIGNED_APK" "$COMMIT" "$SOURCE_COMMIT"
  exit 0
fi

if [ "$UNSIGNED" = 0 ]; then
  # 只有 main 出的包进顶层：App「从电脑更新」只读顶层 latest.json，试用分支的包放 trial/，互不挤占。
  [ "$(git -C "$ROOT" rev-parse --abbrev-ref HEAD)" = main ] || OUT_DIR="$OUT_DIR/trial"
  mkdir -p "$OUT_DIR"
fi

# 语法库由依赖的 postinstall 下载，跳过或下载失败时照样能编译，但包里没有代码高亮。
MARKDOWN_PKG="$MOBILE/node_modules/react-native-enriched-markdown"
if [ ! -f "$MARKDOWN_PKG/cpp/highlight/vendor/grammars/.stamp" ]; then
  echo "缺代码高亮语法库，先执行：node $MARKDOWN_PKG/postinstall.mjs" >&2
  exit 1
fi

export APP_VARIANT=production T3CODE_MOBILE_UPDATES_ENABLED=0 EXPO_NO_GIT_STATUS=1 NODE_ENV=production T3CODE_MOBILE_BRAND=yuezhan
export T3CODE_ANDROID_VERSION_CODE="${T3CODE_ANDROID_VERSION_CODE:-$(date +%y%m%d%H)}"
# 与官方发布同一组公开标识（见仓库根 .env.example），不是密钥。
export T3CODE_CLERK_PUBLISHABLE_KEY=pk_live_Y2xlcmsudDMuY29kZXMk T3CODE_CLERK_JWT_TEMPLATE=t3-relay \
  T3CODE_CLERK_CLI_OAUTH_CLIENT_ID=hzxSgY2cH10sDU2r T3CODE_RELAY_URL=https://relay.t3.codes

cd "$MOBILE"
npx expo prebuild --clean --platform android --no-install

GRADLE_ARGS=(assembleRelease -PreactNativeArchitectures=arm64-v8a)
if [ "$UNSIGNED" = 1 ]; then
  WORK_TMP="$(mktemp -d)"
  UNSIGNED_INIT_SCRIPT="$WORK_TMP/unsigned-init.gradle"
  # 防止 app/build.gradle 默认把 release 接到 debug keystore，用 AGP 官方 finalizeDsl 挂点强制产出未签名包。
  cat >"$UNSIGNED_INIT_SCRIPT" <<'GRADLE'
gradle.beforeProject { proj ->
  if (proj.path == ':app') {
    proj.pluginManager.withPlugin('com.android.application') {
      proj.androidComponents {
        finalizeDsl { ext ->
          ext.buildTypes.getByName('release').signingConfig = null
        }
      }
    }
  }
}
GRADLE
else
  GRADLE_ARGS+=(
    "-Pandroid.injected.signing.store.file=$SIGNING_DIR/release.jks"
    "-Pandroid.injected.signing.store.password=$(prop storePassword)"
    "-Pandroid.injected.signing.key.alias=$(prop keyAlias)"
    "-Pandroid.injected.signing.key.password=$(prop keyPassword)"
  )
fi
GRADLE_ARGS+=(-Dorg.gradle.internal.repository.max.retries=10 -Dorg.gradle.internal.repository.initial.backoff=1500)
# 只限 Gradle worker，不约束原生编译器或 Metro 等其他子进程并发。
[ "$MAX_WORKERS" = auto ] || GRADLE_ARGS+=("--max-workers=$MAX_WORKERS")
[ -n "$INIT_SCRIPT" ] && GRADLE_ARGS=(--init-script "$INIT_SCRIPT" "${GRADLE_ARGS[@]}")
[ "$UNSIGNED" = 1 ] && GRADLE_ARGS=(--init-script "$UNSIGNED_INIT_SCRIPT" "${GRADLE_ARGS[@]}")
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

# 构建期间提交或工作树变了，这个包就说不清来源。
[ "$(clean_head)" = "$SOURCE_COMMIT" ] || SOURCE_COMMIT=""

if [ "$UNSIGNED" = 1 ]; then
  APK="$MOBILE/android/app/build/outputs/apk/release/app-release-unsigned.apk"
  [ -s "$APK" ] || { echo "未生成有效未签名 APK：$APK" >&2; exit 1; }
  BUILD_TOOLS="$(latest_build_tools)"
  if [ -n "$BUILD_TOOLS" ] && [ -x "$BUILD_TOOLS/apksigner" ]; then
    VERIFY_OUT="$("$BUILD_TOOLS/apksigner" verify --print-certs "$APK" 2>&1 || true)"
    if grep -q "Android Debug" <<<"$VERIFY_OUT"; then
      echo "APK 用了 debug 签名，停止" >&2
      exit 1
    fi
  fi
  mkdir -p "$(dirname "$OUT_APK")"
  cp "$APK" "$OUT_APK.tmp"
  mv -f "$OUT_APK.tmp" "$OUT_APK"
  write_source_record "$OUT_APK" "$SOURCE_COMMIT"
  echo "未签名 APK：$OUT_APK"
  exit 0
fi

APK="$MOBILE/android/app/build/outputs/apk/release/app-release.apk"
BUILD_TOOLS="$(latest_build_tools)"
[ -n "$BUILD_TOOLS" ] && [ -d "$BUILD_TOOLS" ] || { echo "找不到 Android build-tools：$ANDROID_HOME/build-tools" >&2; exit 1; }
VERIFY_OUT="$("$BUILD_TOOLS/apksigner" verify --print-certs "$APK")"
if grep -q "Android Debug" <<<"$VERIFY_OUT"; then
  echo "APK 用了 debug 签名，停止" >&2
  exit 1
fi
publish_signed_apk "$APK" "$(git -C "$ROOT" rev-parse --short HEAD)" "$SOURCE_COMMIT"
exit 0
