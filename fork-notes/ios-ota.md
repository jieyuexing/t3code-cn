# 自用 iOS 包的自建热更新

自用 IPA 装好后，只改 JS 和资源时不必再签名装包：App 启动时在后台检查电脑上的更新服务，下载后下次启动生效；设置 →「关于」连点版本号 5 次可立即检查并重启应用。原生部分变了仍要出新 IPA。安卓照旧走 APK。

## 做法

- **协议**：用 `expo-updates` 自带的 v1 协议。清单是静态 JSON 文件，响应头必须带 `expo-protocol-version: 1`（缺了 iOS 端直接拒收），没有可用版本回 204。服务端按请求头 `Expo-Platform`、`Expo-Runtime-Version` 选清单。不做签名、差分和数据库。
- **runtimeVersion**：用 `MOBILE_VERSION_POLICY=fingerprint`（原生指纹）。版本号不进指纹，只改 JS 指纹不变；改原生代码、插件、原生依赖或进 `extra` 的环境变量（如 relay 地址）指纹会变。
- **地址**：`T3CODE_MOBILE_UPDATES_URL` 在构建时传入，不写进源码；不传保持上游地址。地址是固定的，不能把指纹拼进去（`updates.url` 本身进指纹，会循环变化）。
- **发布**：从干净提交 `git archive` 出一份源码，装依赖、打配置补丁、算指纹，和 IPA 登记的指纹一致才导出。资源按内容命名，清单用改名原子替换；切换前逐个核对清单引用的资源存在且 SHA-256 相符。只留最近 3 版，最早的一版等清单切换成功后才丢。线上清单就是这个提交时什么都不做；还没有线上清单时照发。
- **回退**：客户端只接收比当前更新的清单，所以回退是用上一版内容重新发一份清单（新 ID、更晚时间）。回退到最早的底版时，发的是 IPA 同一提交的重新导出，不保证和 IPA 内置的 JS 逐字节相同（实测大小不同）。`--dry-run` 同样核对目标版本的资源。回退会删掉被撤版本独有的资源：正在下载它的设备只是这次更新失败，下次启动重新取清单。
- **中断与并发**：发布先写历史再切清单，回退先切清单再写历史，所以历史里总有线上那一版；清单 `metadata.commit` 记提交，下次操作按它截掉历史里没上线的部分。同一状态目录的登记、发布、回退用 `<状态目录>/lock` 互斥。进程被强行结束会留下锁，之后的操作会报出锁文件路径，确认没有别的操作在跑后删掉它。

## 文件

fork 自有：

- `scripts/ios-ota-cn.mjs`：导出、登记、发布、回退。
- `scripts/ios-ota-cn.test.mjs`：发布与回退的单测。

上游接线：`apps/mobile/app.config.ts` 的 `updates.url` 允许环境变量覆盖（`app.config.test.ts` 同步加用例）。

清单服务不在本仓：总仓 `host/packages/machine/bin/t3-cn-static`，在 `127.0.0.1` 上同时提供 APK、软件源和热更新，由 `tailscale serve` 的 `/apk` 转发。

## 出 IPA

1. 设好构建环境：`APP_VARIANT=production`、`MOBILE_VERSION_POLICY=fingerprint`、`NODE_ENV=production`、`T3CODE_IOS_PERSONAL_TEAM=1`、`T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID=<包名>`、`T3CODE_MOBILE_UPDATES_ENABLED=1`、`T3CODE_MOBILE_UPDATES_URL=https://<主机>/apk/ota/manifest`，以及 `EXPO_NO_DOTENV=1`、`EXPO_NO_TELEMETRY=1`、`EXPO_OFFLINE=1`。
2. `node scripts/ios-ota-cn.mjs stage --dir <空目录> --patch <自签配置补丁>`：导出 HEAD 并打印指纹。
3. 在导出目录里 prebuild、`pod install`、`xcodebuild`。两处要注意：`ios/.xcode.env.local` 写入上面的环境和 `EXPO_UPDATES_FINGERPRINT_OVERRIDE=<指纹>`，让包内指纹与发布时算法一致；`CFBundleVersion` 要比上一个包大。
4. 打包后在同一环境登记：

```sh
node scripts/ios-ota-cn.mjs register --state <状态目录> --root <下载根目录> \
  --ipa <IPA> --patch <自签配置补丁>
```

登记会核对包内更新开关、地址和指纹，记下构建环境与补丁，把当前提交存为回退底版。同一指纹只登记一次：已登记或下载目录里已有它的线上版本时拒绝且不改任何东西，之后直接用 `publish`（换了新 IPA 但指纹没变也一样）；首次登记中途失败可以重跑。登记失败不影响旧登记。

## 发布与回退

在任一干净检出里运行；构建环境取登记时记下的那份，不看当前 shell。

```sh
node scripts/ios-ota-cn.mjs publish  --state <状态目录> --dry-run   # 只核对指纹和导出
node scripts/ios-ota-cn.mjs publish  --state <状态目录>             # 发当前 HEAD，--commit 可指定
node scripts/ios-ota-cn.mjs rollback --state <状态目录>             # 回到上一版
node scripts/ios-ota-cn.mjs status   --state <状态目录>
```

报「原生部分变了」就按上一节出新 IPA。登记时记下的 `PATH` 指向当时的 Node 与 pnpm，升级后改 `<状态目录>/target.json`。

## 服务

```sh
<总仓>/host/packages/machine/bin/t3-cn-static --install     # 装 LaunchAgent（3795 端口须空闲）
<总仓>/host/packages/machine/bin/t3-cn-static --uninstall   # 停服务并移走 plist
```

服务没开或 Tailscale 没连时 App 照常启动，用手上已有的版本。

## 边界

- 只有首屏出现前的 JS 错误会自动退回可用版本。原生硬崩、首屏之后的崩溃不会自动退回：可先发回退碰运气（要赶在崩溃前下载完），否则出新 IPA 覆盖安装；覆盖装同一个旧 IPA 无效，因为下载过的坏版本时间更新。删掉 App 重装会丢本机数据。
- 指纹只反映仓库里的内容。构建脚本对原生工程做的改动、Xcode 版本变化不进指纹，改了这些要自己出新 IPA。
- 客户端下载时不核对 runtimeVersion，错配会反复更新重启；脚本和服务端都按指纹分目录并核对。
- 清单没有签名，可信范围就是能往下载根目录写文件和能访问 tailnet 地址的人。

撤回整套：停服务、删 `<下载根目录>/ota/` 和状态目录；已装的包会一直用手上的版本。
