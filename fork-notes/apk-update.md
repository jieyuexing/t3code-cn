# 自建安卓版 App 内更新

设置 →「关于」的「App」分组多一行「从电脑更新」，只在安卓显示：点一下检查电脑上有没有更新的自建 APK，有就下载（行内显示百分比，再点一下取消），下完调起系统安装器，由用户在系统界面确认安装。不再需要打开手机浏览器下载。

## 做法

- **新包从哪来**：`scripts/build-android-apk-cn.sh` 出包后在 `--out-dir` 写 `latest.json`（`{"file":"<本次 APK 文件名>","versionCode":<versionCode>}`，先写临时文件再改名）。versionCode 取自 APK 本身（`aapt dump badging`），与手机上读到的一致。出包目录照旧留最新两个 APK，`latest.json` 总是指向最新的那个。不在 `main` 分支上出包时（试用分支、分离 HEAD），脚本改出到 `<out-dir>/trial/`，`latest.json` 与留两个都只在 `trial/` 里生效，App 读不到试用包；试用包经同一下载服务的 `/apk/trial/<文件名>` 下载。
- **主机地址**：不写死在源码里（fork 是公开仓）。App 枚举当前「已连接」的环境，取各自连接的 `httpBaseUrl` 的 origin，依次请求 `<origin>/apk/latest.json`，第一个给出合法清单的就用它。经 T3 Connect relay 连上的环境跳过（relay 不是用户自己的电脑）。这依赖出包目录挂在 T3 服务端同一主机名的 `/apk` 下（M3 上由 `tailscale serve` 转给按需起的静态服务，见总仓 `host/docs/FORKS.md`「手机端自建安卓版」）。
- **服务没开**：`/apk` 后端没起时 tailscale 回 502；`/apk` 映射被摘掉时请求会落到 T3 服务端，回 HTML 或 404。这些都不是合法清单，一律提示「下载服务没开，请让 Claude 开启 APK 下载服务」。下载途中服务停了（502/503/504/404）也给同样意思的提示，其他下载错误提示检查网络。
- **版本比较**：清单的 `versionCode` 与本机 `Application.nativeBuildVersion`（安卓上即 versionCode）按数值比；本机读不出时当作可更新。相同或更低显示「已是最新（versionCode）」，不会降级。
- **下载与安装**：`expo-file-system` 的 `File.downloadFileAsync`（带 `onProgress` 与 `signal`）下到缓存目录 `t3-apk-update/`，每次开始前清空，只留一个包；交给安装器后不删（安装器还要读）。安装用现有原生模块 `T3NativeControls.openFile(uri, "application/vnd.android.package-archive")`，期间持有 `beginForegroundHandoff`，防切到安装器时被当成进后台拆连接。安卓要求声明 `android.permission.REQUEST_INSTALL_PACKAGES` 才能调起安装器。

## 文件

fork 自有：

- `apps/mobile/src/features/settings/apkUpdate.cn.ts`：地址推导、清单解析、版本比较、进度与错误分类（纯逻辑）。
- `apps/mobile/src/features/settings/apkUpdate.cn.test.ts`：上述纯逻辑单测。
- `apps/mobile/src/features/settings/ApkUpdateRow.cn.tsx`：设置行、检查/下载/安装流程，非安卓渲染为空。
- `scripts/build-android-apk-cn.sh`：多写 `latest.json`，文件名里的 versionCode 改为从 APK 读出（与之前传入的值相同）。

上游接线：

| 文件                                                             | 改动                                                    |
| ---------------------------------------------------------------- | ------------------------------------------------------- |
| `apps/mobile/app.config.ts`                                      | android `permissions` 加 `REQUEST_INSTALL_PACKAGES`；+2 |
| `apps/mobile/src/features/settings/SettingsAboutRouteScreen.tsx` | 导入并在「App」分组末尾放 `<ApkUpdateRow />`；+2        |
| `apps/mobile/src/i18n/translations/*.json`                       | 15 个新键追加在末尾；中文手译，其他语言留英文种子       |

## 原生配置

加了权限，安卓原生清单随之变化，**必须重出包**，OTA 不生效（fork 本来就关了 OTA）。

## 局限

- 只在手机已连上该电脑的 T3 时可用；地址取自连接，换成局域网 IP 或其他主机直连时，那台主机也得在同一 origin 的 `/apk` 下提供清单。
- 首次安装时安卓会先要求「允许此来源安装未知应用」，授权后可能要回到 App 再点一次。
- 下载约 100 MB，切到后台、锁屏或离开「关于」页都会中断（离开页面时主动取消），需重新点；不支持断点续传，中断留下的半截包当场删掉。
- 只接了 `apps/mobile`；`apps/mobile-nitro` 与设置搜索没有接入。
- 若 APK 签名与已装版本不同，系统安装器会拒绝，App 侧无法区分，只能看系统提示。
- 回退到更旧的包不走这里（versionCode 更低会显示已是最新），仍按 FORKS.md 的卸载重装办法。
- 真机流程（检查、进度、调起安装器、覆盖安装）由用户实点验收；本次只验证了单测、静态检查与原生构建。

## 撤回

- **只藏入口**：删掉 `SettingsAboutRouteScreen.tsx` 里的导入与 `<ApkUpdateRow />` 两行。
- **整笔撤回**：`git revert` 本次提交；或手工删掉上面三个 `.cn` 文件、`app.config.ts` 的 `permissions` 两行（去掉 `REQUEST_INSTALL_PACKAGES`）、`SettingsAboutRouteScreen.tsx` 两行、各语言 15 个键、出包脚本里写 `latest.json` 的三行，然后重出包。出包目录里残留的 `latest.json` 无害，可手动删。
- 同步上游冲突时：上表文件取上游后重插这几行；`permissions` 若上游也新增了字段，合并成一个数组。
