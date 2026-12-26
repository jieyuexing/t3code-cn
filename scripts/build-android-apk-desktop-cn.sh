#!/usr/bin/env bash
# 从本机（M3）编排台式机 WSL（Ubuntu）编译安卓未签名 APK，再拉回本机完成 16 KB 对齐、正式签名与发布。
# 签名材料（release.jks / signing.properties）始终留在本机，绝不离开本机。
#
# 用法：
#   1) 幂等安装台式机 WSL 独立构建工具链：
#      scripts/build-android-apk-desktop-cn.sh --setup-desktop
#   2) 安全回滚清理台式机安卓构建工具链：
#      scripts/build-android-apk-desktop-cn.sh --uninstall-desktop
#   3) 远端编译 + 拉回本机签名发布（默认）：
#      scripts/build-android-apk-desktop-cn.sh --signing-dir <目录> --out-dir <目录> [--init-script <gradle>] [--install]
#   4) 仅远端编译并拉回未签名 APK（不碰签名与发布目录）：
#      scripts/build-android-apk-desktop-cn.sh --unsigned-only --out-apk <本机路径> [--init-script <gradle>]
# 源码目录可以是没有 .git 的导出目录；此时签名包只进 <out-dir>/trial/，提交号记为 nogit。
#
# 可选环境变量：
#   T3CODE_DESKTOP_HOST（默认 desktop）、T3CODE_DESKTOP_WSL_DISTRO（默认 Ubuntu）、
#   T3CODE_DESKTOP_WSL_USER（默认 jieyuexing）、T3CODE_DESKTOP_PROXY（默认 http://127.0.0.1:2080）、
#   T3CODE_ANDROID_MAX_WORKERS（默认 6，正整数或 auto）、CMAKE_BUILD_PARALLEL_LEVEL（默认 6，正整数）。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST="${T3CODE_DESKTOP_HOST:-desktop}"
WSL_DISTRO="${T3CODE_DESKTOP_WSL_DISTRO:-Ubuntu}"
WSL_USER="${T3CODE_DESKTOP_WSL_USER:-jieyuexing}"
REMOTE_ROOT="${T3CODE_DESKTOP_REMOTE_ROOT:-/home/$WSL_USER/android-build}"
PROXY="${T3CODE_DESKTOP_PROXY-http://127.0.0.1:2080}"
SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=30 -o ServerAliveCountMax=6)

to_abs() {
  case "$1" in
    /*) printf '%s\n' "$1" ;;
    *) printf '%s/%s\n' "$PWD" "$1" ;;
  esac
}

need_val() {
  [ "$1" -ge 2 ] || { echo "参数 $2 缺少值" >&2; exit 2; }
}

check_safe_token() {
  case "$2" in
    ""|*[!A-Za-z0-9._:/@-]*)
      echo "$1 含非法空白或特殊字符：$2" >&2
      exit 2
      ;;
  esac
}

WORK_TMP=""
LOCAL_LOCKS=()
REAP_LOCK=""
REAP_LOCK_HELD=0
cleanup() {
  local lock
  if [ -n "$WORK_TMP" ] && [ -d "$WORK_TMP" ]; then
    rm -rf "$WORK_TMP"
  fi
  if [ "$REAP_LOCK_HELD" = 1 ] && [ -n "$REAP_LOCK" ]; then
    rmdir "$REAP_LOCK" 2>/dev/null || true
    REAP_LOCK_HELD=0
  fi
  # macOS 自带的 bash 3.2 在 set -u 下展开空数组会报错。
  for lock in ${LOCAL_LOCKS[@]+"${LOCAL_LOCKS[@]}"}; do
    rm -rf "$lock" 2>/dev/null || true
  done
  LOCAL_LOCKS=()
}
on_signal() {
  local rc="$1"
  cleanup
  trap - EXIT INT TERM HUP
  exit "$rc"
}
trap cleanup EXIT
trap 'on_signal 130' INT
trap 'on_signal 143' TERM
trap 'on_signal 129' HUP

claim_local_lock() {
  mkdir "$1" 2>/dev/null || return 1
  LOCAL_LOCKS+=("$1")
  printf '%s\n' "$$" > "$1/pid"
  return 0
}
hold_local_lock() {
  local lock="$1"
  REAP_LOCK="${lock%.lock}.reap"
  claim_local_lock "$lock" && return 0

  local lock_pid="" i=0
  while [ "$i" -lt 10 ]; do
    if [ -f "$lock/pid" ]; then
      lock_pid="$(sed -n '1p' "$lock/pid" 2>/dev/null || true)"
      [ -n "$lock_pid" ] && break
    fi
    [ -d "$lock" ] || break
    sleep 0.05
    i=$((i + 1))
  done
  if [[ "$lock_pid" =~ ^[1-9][0-9]*$ ]]; then
    if kill -0 "$lock_pid" 2>/dev/null || ps -p "$lock_pid" >/dev/null 2>&1; then
      echo "本机已有台式机安卓构建任务在运行（PID ${lock_pid}），退出（锁冲突）" >&2
      exit 75
    fi
    if mkdir "$REAP_LOCK" 2>/dev/null; then
      REAP_LOCK_HELD=1
      local cur_pid
      cur_pid="$(sed -n '1p' "$lock/pid" 2>/dev/null || true)"
      if [ "$cur_pid" = "$lock_pid" ]; then
        rm -rf "$lock" 2>/dev/null || true
      fi
      rmdir "$REAP_LOCK" 2>/dev/null || true
      REAP_LOCK_HELD=0
      claim_local_lock "$lock" && return 0
    fi
  elif [ ! -d "$lock" ]; then
    claim_local_lock "$lock" && return 0
  fi
  echo "本机台式机安卓构建锁已被占用（${lock}），退出（锁冲突）" >&2
  exit 75
}
acquire_local_lock() {
  # 远端 flock 在两次 ssh/rsync 之间会放开，靠本机锁补上；它不随源码目录变化，独立 clone 和导出目录也互斥。
  mkdir -p "$HOME/.cache"
  hold_local_lock "$HOME/.cache/t3code-desktop-android-build.lock"
  # 仓内锁照旧持有：同仓其他 worktree 里的旧版脚本只认它。
  [ -z "$GIT_COMMON" ] || hold_local_lock "$GIT_COMMON/t3code-desktop-android-build.lock"
}

SETUP=0 UNINSTALL=0 UNSIGNED_ONLY=0
SIGNING_DIR="" OUT_DIR="" OUT_APK="" INIT_SCRIPT="" INSTALL=0

while [ $# -gt 0 ]; do
  case "$1" in
    --setup-desktop) SETUP=1; shift ;;
    --uninstall-desktop) UNINSTALL=1; shift ;;
    --unsigned-only) UNSIGNED_ONLY=1; shift ;;
    --signing-dir) need_val $# "$1"; SIGNING_DIR="$2"; shift 2 ;;
    --out-dir) need_val $# "$1"; OUT_DIR="$2"; shift 2 ;;
    --out-apk) need_val $# "$1"; OUT_APK="$2"; shift 2 ;;
    --init-script) need_val $# "$1"; INIT_SCRIPT="$2"; shift 2 ;;
    --install) INSTALL=1; shift ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done

mode_count=$((SETUP + UNINSTALL + UNSIGNED_ONLY))
if [ "$mode_count" -gt 1 ]; then
  echo "--setup-desktop、--uninstall-desktop 与 --unsigned-only 互斥，不能混用" >&2
  exit 2
fi

if [ "$SETUP" = 1 ] || [ "$UNINSTALL" = 1 ]; then
  if [ -n "$SIGNING_DIR" ] || [ -n "$OUT_DIR" ] || [ -n "$OUT_APK" ] || [ -n "$INIT_SCRIPT" ] || [ "$INSTALL" = 1 ]; then
    echo "--setup-desktop/--uninstall-desktop 不接受出包参数" >&2
    exit 2
  fi
elif [ "$UNSIGNED_ONLY" = 1 ]; then
  [ -n "$OUT_APK" ] || { echo "--unsigned-only 必须传 --out-apk" >&2; exit 2; }
  if [ -n "$SIGNING_DIR" ] || [ -n "$OUT_DIR" ] || [ "$INSTALL" = 1 ]; then
    echo "--unsigned-only 不能与 --signing-dir、--out-dir 或 --install 混用" >&2
    exit 2
  fi
else
  [ -z "$OUT_APK" ] || { echo "--out-apk 仅用于 --unsigned-only 模式" >&2; exit 2; }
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

check_safe_token "HOST" "$HOST"
check_safe_token "WSL_DISTRO" "$WSL_DISTRO"
check_safe_token "WSL_USER" "$WSL_USER"
check_safe_token "REMOTE_ROOT" "$REMOTE_ROOT"
case "$REMOTE_ROOT" in
  */|*/.|*/..|*/./*|*/../*)
    echo "REMOTE_ROOT 路径不合法（不能含 . / .. 或结尾斜杠）：$REMOTE_ROOT" >&2
    exit 2
    ;;
esac
if ! [[ "$REMOTE_ROOT" =~ ^/home/[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*/android-build$ ]]; then
  echo "REMOTE_ROOT 必须位于 /home/<user>/ 下且末级目录名为 android-build：$REMOTE_ROOT" >&2
  exit 2
fi
PROXY_ARG="${PROXY:-none}"
[ "$PROXY_ARG" = none ] || check_safe_token "T3CODE_DESKTOP_PROXY" "$PROXY_ARG"

MAX_WORKERS="${T3CODE_ANDROID_MAX_WORKERS:-6}"
if [ "$MAX_WORKERS" != auto ] && ! [[ "$MAX_WORKERS" =~ ^[1-9][0-9]*$ ]]; then
  echo "T3CODE_ANDROID_MAX_WORKERS 必须为正整数或 auto：$MAX_WORKERS" >&2
  exit 2
fi
CMAKE_PARALLEL="${CMAKE_BUILD_PARALLEL_LEVEL:-6}"
if ! [[ "$CMAKE_PARALLEL" =~ ^[1-9][0-9]*$ ]]; then
  echo "CMAKE_BUILD_PARALLEL_LEVEL 必须为正整数：$CMAKE_PARALLEL" >&2
  exit 2
fi

# 在台式机 WSL 里以指定用户执行脚本（经 stdin 传入，参数只允许安全词，避免 cmd.exe 引号问题）。
remote() { ssh "${SSH_OPTS[@]}" "$HOST" "wsl -d $WSL_DISTRO -u $WSL_USER -- bash -s -- $*"; }
rsync_to() { rsync -a "--rsync-path=wsl -d $WSL_DISTRO -u $WSL_USER -- flock -n $REMOTE_ROOT/.build.lock rsync" -e "ssh ${SSH_OPTS[*]}" "$@"; }

run_remote() {
  local rc=0
  remote "$@" || rc=$?
  if [ "$rc" -eq 255 ]; then
    echo "台式机不可达（ssh $HOST 失败）" >&2
    exit 69
  fi
  return "$rc"
}

# 只认源码目录自己的仓库：导出目录不向上找父仓；没有 HEAD 的空 .git 目录也算没有仓库。
GIT_COMMON=""
if [ -f "$ROOT/.git" ] || [ -e "$ROOT/.git/HEAD" ]; then
  GIT_COMMON="$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir)"
  [ "$(git -C "$ROOT" rev-parse --show-toplevel)" -ef "$ROOT" ] || { echo "源码目录的 .git 无效：$ROOT/.git" >&2; exit 1; }
fi

if [ "$SETUP" = 1 ]; then
  acquire_local_lock
  run_remote "$REMOTE_ROOT" "$PROXY_ARG" <<'EOF'
set -euo pipefail
REMOTE_ROOT="$1"
PROXY="$2"
[ "$PROXY" = none ] && PROXY=""
if [ -d /mnt/e/Downloads ]; then
  SETUP_TMP="/mnt/e/Downloads/t3code-android-setup"
else
  SETUP_TMP="$REMOTE_ROOT/.setup-tmp"
fi

mkdir -p "$REMOTE_ROOT" "$SETUP_TMP"
exec 9>"$REMOTE_ROOT/.build.lock"
flock -n 9 || { echo "台式机上已有安卓构建正在运行，不能同时安装工具链" >&2; exit 75; }
touch "$REMOTE_ROOT/.t3code-android-build-root"
cleanup_setup() {
  rm -rf -- "$SETUP_TMP" "$REMOTE_ROOT/jdk17.tmp.$$" "$REMOTE_ROOT/node.tmp.$$" 2>/dev/null || true
}
trap cleanup_setup EXIT

if [ -n "$PROXY" ]; then
  export http_proxy="$PROXY" https_proxy="$PROXY" HTTP_PROXY="$PROXY" HTTPS_PROXY="$PROXY" no_proxy="127.0.0.1,localhost"
fi

for need_cmd in curl tar xz python3; do
  command -v "$need_cmd" >/dev/null 2>&1 || { echo "台式机 WSL 缺少基础命令：$need_cmd" >&2; exit 1; }
done

if [ ! -x "$REMOTE_ROOT/jdk17/bin/javac" ] || ! "$REMOTE_ROOT/jdk17/bin/java" -version 2>&1 | grep -q '"17\.'; then
  jdk_tar="$SETUP_TMP/temurin-jdk17-linux-x64.tar.gz"
  jdk_stage="$REMOTE_ROOT/jdk17.tmp.$$"
  rm -rf "$jdk_stage" "$jdk_tar"
  curl -fSL "https://api.adoptium.net/v3/binary/latest/17/ga/linux/x64/jdk/hotspot/normal/eclipse?project=jdk" -o "$jdk_tar"
  mkdir -p "$jdk_stage"
  tar -xzf "$jdk_tar" -C "$jdk_stage" --strip-components=1
  rm -f "$jdk_tar"
  "$jdk_stage/bin/java" -version 2>&1 | grep -q '"17\.' || { rm -rf "$jdk_stage"; echo "JDK 17 校验失败" >&2; exit 1; }
  rm -rf "$REMOTE_ROOT/jdk17"
  mv "$jdk_stage" "$REMOTE_ROOT/jdk17"
fi

NODE_VER="26.15.1"
PNPM_VER="12.26.0"
if [ ! -x "$REMOTE_ROOT/node/bin/node" ] || [ "$("$REMOTE_ROOT/node/bin/node" -v 2>/dev/null || true)" != "v$NODE_VER" ]; then
  node_tar="$SETUP_TMP/node-v$NODE_VER-linux-x64.tar.xz"
  node_stage="$REMOTE_ROOT/node.tmp.$$"
  rm -rf "$node_stage" "$node_tar"
  curl -fSL "https://nodejs.org/dist/v$NODE_VER/node-v$NODE_VER-linux-x64.tar.xz" -o "$node_tar"
  mkdir -p "$node_stage"
  tar -xJf "$node_tar" -C "$node_stage" --strip-components=1
  rm -f "$node_tar"
  [ "$("$node_stage/bin/node" -v)" = "v$NODE_VER" ] || { rm -rf "$node_stage"; echo "Node $NODE_VER 校验失败" >&2; exit 1; }
  rm -rf "$REMOTE_ROOT/node"
  mv "$node_stage" "$REMOTE_ROOT/node"
fi

if [ ! -x "$REMOTE_ROOT/node/bin/pnpm" ] || [ "$("$REMOTE_ROOT/node/bin/pnpm" -v 2>/dev/null || true)" != "$PNPM_VER" ]; then
  PATH="$REMOTE_ROOT/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
    "$REMOTE_ROOT/node/bin/npm" install -g --prefix "$REMOTE_ROOT/node" "pnpm@$PNPM_VER"
  [ "$("$REMOTE_ROOT/node/bin/pnpm" -v)" = "$PNPM_VER" ] || { echo "pnpm $PNPM_VER 校验失败" >&2; exit 1; }
fi

SDKMANAGER="$REMOTE_ROOT/sdk/cmdline-tools/latest/bin/sdkmanager"
if [ ! -x "$SDKMANAGER" ]; then
  cmdline_url="$(curl -fsSL https://developer.android.com/studio | grep -oE 'https://dl\.google\.com/android/repository/commandlinetools-linux-[0-9]+_latest\.zip' | head -n 1 || true)"
  if [ -z "$cmdline_url" ]; then
    cmdline_zip_name="$(curl -fsSL https://dl.google.com/android/repository/repository2-3.xml | grep -oE 'commandlinetools-linux-[0-9]+_latest\.zip' | head -n 1 || true)"
    [ -n "$cmdline_zip_name" ] && cmdline_url="https://dl.google.com/android/repository/$cmdline_zip_name"
  fi
  [ -n "$cmdline_url" ] || { echo "无法解析 Android cmdline-tools 下载地址" >&2; exit 1; }
  cmdline_zip="$SETUP_TMP/commandlinetools-linux.zip"
  cmdline_unpack="$SETUP_TMP/cmdline-unpack.$$"
  rm -rf "$cmdline_zip" "$cmdline_unpack"
  curl -fSL "$cmdline_url" -o "$cmdline_zip"
  mkdir -p "$cmdline_unpack" "$REMOTE_ROOT/sdk/cmdline-tools"
  python3 -m zipfile -e "$cmdline_zip" "$cmdline_unpack"
  rm -f "$cmdline_zip"
  [ -d "$cmdline_unpack/cmdline-tools" ] || { rm -rf "$cmdline_unpack"; echo "cmdline-tools 解压结构异常" >&2; exit 1; }
  chmod +x "$cmdline_unpack/cmdline-tools/bin/"*
  rm -rf "$REMOTE_ROOT/sdk/cmdline-tools/latest"
  mv "$cmdline_unpack/cmdline-tools" "$REMOTE_ROOT/sdk/cmdline-tools/latest"
  rm -rf "$cmdline_unpack"
fi

export JAVA_HOME="$REMOTE_ROOT/jdk17"
export ANDROID_HOME="$REMOTE_ROOT/sdk"
export PATH="$REMOTE_ROOT/node/bin:$REMOTE_ROOT/jdk17/bin:$REMOTE_ROOT/sdk/cmdline-tools/latest/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
SDK_PROXY_ARGS=()
if [ -n "$PROXY" ]; then
  p="${PROXY#*://}"; p="${p%/}"
  SDK_PROXY_ARGS+=(--proxy=http "--proxy_host=${p%:*}" "--proxy_port=${p##*:}")
fi
set +o pipefail
yes 2>/dev/null | "$SDKMANAGER" --sdk_root="$REMOTE_ROOT/sdk" "${SDK_PROXY_ARGS[@]}" --licenses >/dev/null 9>&-
set -o pipefail
"$SDKMANAGER" --sdk_root="$REMOTE_ROOT/sdk" "${SDK_PROXY_ARGS[@]}" --install \
  "platforms;android-37.0" \
  "build-tools;37.0.0" \
  "platform-tools" \
  "cmake;3.22.1" \
  "ndk;27.1.12297006" </dev/null 9>&-

rm -rf "$SETUP_TMP"
echo "=== 台式机安卓独立工具链摘要 ==="
"$REMOTE_ROOT/jdk17/bin/java" -version 2>&1 | head -n 2
echo "node: $("$REMOTE_ROOT/node/bin/node" -v)"
echo "pnpm: $("$REMOTE_ROOT/node/bin/pnpm" -v)"
echo "sdkmanager: $("$SDKMANAGER" --sdk_root="$REMOTE_ROOT/sdk" --version)"
du -sh "$REMOTE_ROOT" "$REMOTE_ROOT"/* 2>/dev/null || true
EOF
  exit 0
fi

if [ "$UNINSTALL" = 1 ]; then
  acquire_local_lock
  run_remote "$REMOTE_ROOT" <<'EOF'
set -euo pipefail
REMOTE_ROOT="$1"
SETUP_TMP="/mnt/e/Downloads/t3code-android-setup"
if [ -d "$REMOTE_ROOT" ]; then
  if [ ! -f "$REMOTE_ROOT/.t3code-android-build-root" ] && [ -n "$(ls -A "$REMOTE_ROOT" 2>/dev/null || true)" ]; then
    echo "拒绝清理：目录缺少标记文件 .t3code-android-build-root：$REMOTE_ROOT" >&2
    exit 2
  fi
  exec 9>"$REMOTE_ROOT/.build.lock"
  flock -n 9 || { echo "台式机上仍有构建在运行，禁止回滚清理" >&2; exit 75; }
  if [ -x "$REMOTE_ROOT/src/apps/mobile/android/gradlew" ] && [ -x "$REMOTE_ROOT/jdk17/bin/java" ]; then
    (
      export JAVA_HOME="$REMOTE_ROOT/jdk17" GRADLE_USER_HOME="$REMOTE_ROOT/gradle-home"
      cd "$REMOTE_ROOT/src/apps/mobile/android"
      ./gradlew --stop >/dev/null 2>&1 </dev/null 9>&- || true
    )
  fi
  rm -rf -- "$REMOTE_ROOT"
fi
[ -d "$SETUP_TMP" ] && rm -rf -- "$SETUP_TMP"
echo "已清理台式机安卓构建工具链：$REMOTE_ROOT 与 $SETUP_TMP"
EOF
  exit 0
fi

if [ -n "$GIT_COMMON" ]; then
  M3_COMMIT="$(git -C "$ROOT" rev-parse --short HEAD)"
  M3_BRANCH="$(git -C "$ROOT" rev-parse --abbrev-ref HEAD)"
else
  # 没有来源信息的签名包按非 main 试用包发布。
  M3_COMMIT=nogit M3_BRANCH=nogit
  [ "$UNSIGNED_ONLY" = 1 ] || echo "源码目录没有 Git 仓库，签名包按试用包发布到 ${OUT_DIR}/trial，提交号记为 nogit" >&2
fi
VERSION_CODE="${T3CODE_ANDROID_VERSION_CODE:-$(date +%y%m%d%H)}"
if ! [[ "$VERSION_CODE" =~ ^[0-9]+$ ]]; then
  echo "T3CODE_ANDROID_VERSION_CODE 必须为纯数字：$VERSION_CODE" >&2
  exit 2
fi
RUN_ID="run-$(date +%Y%m%d%H%M%S)-$$"
REMOTE_APK_NAME="app-release-unsigned-$RUN_ID.apk"

acquire_local_lock

# WSL 副本没有 .git，出包脚本的来源记录只能在本机补：同步前后都干净且是同一提交才写。
clean_head() {
  local dirty
  [ -n "$GIT_COMMON" ] || return 0
  dirty="$(git -C "$ROOT" status --porcelain --untracked-files=all)" || return 0
  [ -n "$dirty" ] || git -C "$ROOT" rev-parse HEAD
}
write_source_record() {
  rm -f "$1.source.json"
  [ -z "$SOURCE_COMMIT" ] || printf '{"commit":"%s","sha256":"%s"}\n' \
    "$SOURCE_COMMIT" "$(shasum -a 256 "$1" | cut -d' ' -f1)" >"$1.source.json"
}
SOURCE_COMMIT="$(clean_head)"

# 先确认远端锁空闲与独立工具链完备，再同步源码，避免覆盖正在运行中的远端工作树。
run_remote "$REMOTE_ROOT" <<'EOF'
set -euo pipefail
REMOTE_ROOT="$1"
mkdir -p "$REMOTE_ROOT" "$REMOTE_ROOT/src" "$REMOTE_ROOT/out" "$REMOTE_ROOT/gradle-home" "$REMOTE_ROOT/pnpm-store"
exec 9>"$REMOTE_ROOT/.build.lock"
flock -n 9 || { echo "台式机上已有安卓构建正在运行，退出（锁冲突）" >&2; exit 75; }
for req in \
  "$REMOTE_ROOT/node/bin/node" \
  "$REMOTE_ROOT/node/bin/pnpm" \
  "$REMOTE_ROOT/jdk17/bin/java" \
  "$REMOTE_ROOT/sdk/platform-tools"; do
  [ -e "$req" ] || { echo "台式机独立工具链缺失：${req}（请先运行 --setup-desktop）" >&2; exit 1; }
done
EOF

rsync_to --delete \
  --exclude=/.git \
  --exclude=/node_modules \
  --exclude='/apps/*/node_modules' \
  --exclude='/packages/*/node_modules' \
  --exclude=/apps/mobile/android \
  --exclude='/apps/*/dist' \
  --exclude='/packages/*/dist' \
  --exclude=/.turbo \
  --exclude=/.vite-plus \
  --exclude=/release \
  --exclude=/native/resource-monitor/target \
  --exclude=/.repos \
  --exclude=/.local \
  --exclude=/.t3 \
  "$ROOT/" "$HOST:$REMOTE_ROOT/src/"
[ "$(clean_head)" = "$SOURCE_COMMIT" ] || SOURCE_COMMIT=""

HAS_INIT=0
if [ -n "$INIT_SCRIPT" ]; then
  rsync_to "$INIT_SCRIPT" "$HOST:$REMOTE_ROOT/mirror.init.gradle"
  HAS_INIT=1
fi

run_remote "$REMOTE_ROOT" "$PROXY_ARG" "$MAX_WORKERS" "$CMAKE_PARALLEL" "$VERSION_CODE" "$HAS_INIT" "$REMOTE_APK_NAME" <<'EOF'
set -euo pipefail
REMOTE_ROOT="$1"
PROXY="$2"
MAX_WORKERS="$3"
CMAKE_PARALLEL="$4"
VERSION_CODE="$5"
HAS_INIT="$6"
REMOTE_APK_NAME="$7"
[ "$PROXY" = none ] && PROXY=""

mkdir -p "$REMOTE_ROOT" "$REMOTE_ROOT/out" "$REMOTE_ROOT/gradle-home" "$REMOTE_ROOT/pnpm-store"
exec 9>"$REMOTE_ROOT/.build.lock"
flock -n 9 || { echo "台式机上已有安卓构建正在运行，退出（锁冲突）" >&2; exit 75; }

# 严格隔离 PATH 与 JDK/Android/Gradle/pnpm 路径，杜绝宿主机 Windows /mnt/c 工具渗入。
unset GRADLE_HOME ANDROID_SDK_ROOT GRADLE_OPTS JAVA_TOOL_OPTIONS NODE_OPTIONS
export PATH="$REMOTE_ROOT/node/bin:$REMOTE_ROOT/jdk17/bin:$REMOTE_ROOT/sdk/platform-tools:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export JAVA_HOME="$REMOTE_ROOT/jdk17"
export ANDROID_HOME="$REMOTE_ROOT/sdk"
export GRADLE_USER_HOME="$REMOTE_ROOT/gradle-home"
export PNPM_STORE_DIR="$REMOTE_ROOT/pnpm-store"

stop_isolated_gradle() {
  if [ -x "$REMOTE_ROOT/src/apps/mobile/android/gradlew" ]; then
    (cd "$REMOTE_ROOT/src/apps/mobile/android" && ./gradlew --stop >/dev/null 2>&1 </dev/null 9>&- || true)
  fi
}
trap stop_isolated_gradle EXIT

if [ -n "$PROXY" ]; then
  export http_proxy="$PROXY" https_proxy="$PROXY" HTTP_PROXY="$PROXY" HTTPS_PROXY="$PROXY" no_proxy="127.0.0.1,localhost"
fi

rm -f -- "$REMOTE_ROOT/out/$REMOTE_APK_NAME" "$REMOTE_ROOT/out/app-release-unsigned.apk"
cd "$REMOTE_ROOT/src"
pnpm install --frozen-lockfile --store-dir "$REMOTE_ROOT/pnpm-store" </dev/null 9>&-

build_args=(--unsigned --out-apk "$REMOTE_ROOT/out/$REMOTE_APK_NAME")
[ "$HAS_INIT" = 1 ] && build_args+=(--init-script "$REMOTE_ROOT/mirror.init.gradle")

export T3CODE_ANDROID_VERSION_CODE="$VERSION_CODE"
export T3CODE_ANDROID_MAX_WORKERS="$MAX_WORKERS"
export CMAKE_BUILD_PARALLEL_LEVEL="$CMAKE_PARALLEL"

nice -n 10 bash scripts/build-android-apk-cn.sh "${build_args[@]}" </dev/null 9>&-
EOF

if [ "$UNSIGNED_ONLY" = 1 ]; then
  mkdir -p "$(dirname "$OUT_APK")"
  rsync_to "$HOST:$REMOTE_ROOT/out/$REMOTE_APK_NAME" "$OUT_APK.tmp"
  mv -f "$OUT_APK.tmp" "$OUT_APK"
  write_source_record "$OUT_APK"
  run_remote "$REMOTE_ROOT" "$REMOTE_APK_NAME" <<'EOF' || true
rm -f -- "$1/out/$2"
EOF
  echo "未签名 APK：$OUT_APK"
  exit 0
fi

WORK_TMP="$(mktemp -d)"
LOCAL_UNSIGNED_APK="$WORK_TMP/app-release-unsigned.apk"
rsync_to "$HOST:$REMOTE_ROOT/out/$REMOTE_APK_NAME" "$LOCAL_UNSIGNED_APK"
write_source_record "$LOCAL_UNSIGNED_APK"
run_remote "$REMOTE_ROOT" "$REMOTE_APK_NAME" <<'EOF' || true
rm -f -- "$1/out/$2"
EOF

sign_args=(
  --sign-apk "$LOCAL_UNSIGNED_APK"
  --signing-dir "$SIGNING_DIR"
  --out-dir "$OUT_DIR"
  --commit "$M3_COMMIT"
  --branch "$M3_BRANCH"
)
[ "$INSTALL" = 1 ] && sign_args+=(--install)

"$ROOT/scripts/build-android-apk-cn.sh" "${sign_args[@]}"
