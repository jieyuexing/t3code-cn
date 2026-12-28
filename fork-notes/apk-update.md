# 自建安卓版 App 内更新

设置 →「关于」的「App」分组末尾有一行更新入口，只在安卓显示：点一下检查有没有更新的自建 APK，有就下载（行内显示百分比，再点一下取消），校验后调起系统安装器，由用户在系统界面确认安装。

按构建分两种：

| 构建                                     | 行名       | 来源                                              | 行下方声明                                                         |
| ---------------------------------------- | ---------- | ------------------------------------------------- | ------------------------------------------------------------------ |
| 自建品牌版（`extra.brand` 为 `yuezhan`） | 检查更新   | GitHub Releases，备用已连接电脑；不连 T3 也能更新 | 有：非官方独立版本，与 T3 Tools, Inc. 无关联、未获认可、不由其维护 |
| 其他安卓构建                             | 从电脑更新 | 只走已连接电脑，从不请求 GitHub                   | 无                                                                 |

## 做法

- **品牌版两个来源，按顺序**：先取 GitHub Releases 的固定地址 `https://github.com/jieyuexing/t3code-cn-build/releases/download/android-latest/latest.json`，再取已连接电脑的 `<origin>/apk/latest.json`（备用）。APK 与清单同目录。其他构建只有电脑来源：没有可用地址时提示「没有连上电脑」，有地址但拿不到清单时提示「下载服务没开」；下载途中服务停掉并入「下载失败」。
- **换下一个来源的条件**：只有两种——清单拿不到或不合法（网络不可达、超时、非 2xx、格式不对）；或者有新版但下载 APK 时断网、出错（只认下载这一步；建目录、清旧包这类本机错误直接提示「更新失败」，不换来源）。某个来源的合法清单说没有新版就显示「已是最新」，不再问后面的，所以 GitHub 可用时读不到电脑上更新的本地包。前面的来源报过有新版但没下成时，后面较旧的版本号不算「已是最新」，仍提示下载失败。
- **校验不过就停**：下到的包大小或摘要不符、或摘要算不出时，提示「校验失败」并尝试删除，不换下一个来源；删不掉也是同一结论，残留文件等下次下载前清掉。前面来源公布过某个 versionCode 的 `size`、`sha256` 时，后面来源给同一 versionCode 的包也按它核对（电脑清单是旧格式或写了别的值都不算数），所以两处的同版本必须是同一个文件，否则电脑上的那份会报校验失败。
- **清单**：`{"file","versionCode","size","sha256"}`，`size` 是字节数，`sha256` 是小写 hex，`file` 只认不带路径的 `.apk` 文件名。GitHub 清单四项必填，`file` 必须是 `yuezhan-<versionCode>.apk`。电脑清单可以只有前两项（旧格式，下载后不校验）；带了 `size`、`sha256` 就必须两项都合法。
- **请求不带凭据**：不发环境令牌和 cookie。清单请求 10 秒没结果就放弃，换下一个来源。
- **发布侧要满足**：`android-latest` 这个 Release 里放 `latest.json` 和清单指向的 APK；包名与签名与已装版本一致；versionCode 与电脑出包共用一个递增序列。
- **电脑通道的包**：`scripts/build-android-apk-cn.sh` 出包后在 `--out-dir` 写 `latest.json`（`{"file":"<本次 APK 文件名>","versionCode":<versionCode>}`，先写临时文件再改名）。versionCode 取自 APK 本身（`aapt dump badging`），与手机上读到的一致。出包目录照旧留最新两个 APK，`latest.json` 总是指向最新的那个。不在 `main` 分支上出包时（试用分支、分离 HEAD），脚本改出到 `<out-dir>/trial/`，`latest.json` 与留两个都只在 `trial/` 里生效，App 读不到试用包；试用包经同一下载服务的 `/apk/trial/<文件名>` 下载。
- **电脑通道的地址**：不写死在源码里（fork 是公开仓）。App 枚举当前「已连接」的环境，取各自连接的 `httpBaseUrl` 的 origin。经 T3 Connect relay 连上的环境跳过（relay 不是用户自己的电脑）。这依赖出包目录挂在 T3 服务端同一主机名的 `/apk` 下（M3 上由 `tailscale serve` 转给按需起的静态服务，见总仓 `host/docs/FORKS.md`「手机端自建安卓版」）。服务没开时回 502、HTML 或 404，都当作没有清单。
- **版本比较**：清单的 `versionCode` 与本机 `Application.nativeBuildVersion`（安卓上即 versionCode）按数值比；本机读不出时当作可更新。相同或更低显示「已是最新（本机已装的 versionCode）」，不会降级。
- **下载与校验**：`expo-file-system` 的 `File.downloadFileAsync`（带 `onProgress` 与 `signal`）下到缓存目录 `t3-apk-update/`，每次下载前清空目录，只留一个包；文件名为 `<本次序号>-<file>`，取消后晚结束的旧请求只删得到自己的文件，还没开始写的旧请求不再碰目录。大小与 SHA-256 用 `file.size`、`file.digest` 在原生侧核对（分块读，APK 不进 JS 内存；`digest` 返回小写 hex，清单按同一写法比较）。
- **安装**：现有原生模块 `T3NativeControls.openFile(uri, "application/vnd.android.package-archive")`，期间持有 `beginForegroundHandoff`，防切到安装器时被当成进后台拆连接。交给安装器后包不删（安装器还要读）。安卓要求声明 `android.permission.REQUEST_INSTALL_PACKAGES` 才能调起安装器。离开「关于」页（进下级页面时只失焦、不卸载，也算）和点取消一样：当前请求作废、界面回到初始状态，不再调安装器、不弹提示，回到页面可立刻重试。

## 文件

fork 自有：

- `apps/mobile/src/features/settings/apkUpdate.cn.ts`：来源地址、清单获取与解析、版本比较、进度、校验、换源顺序、单次下载的归属与清理、调安装器（不依赖原生模块）。
- `apps/mobile/src/features/settings/apkUpdate.cn.test.ts`：上述逻辑单测。
- `apps/mobile/src/features/settings/ApkUpdateRow.cn.tsx`：设置行、检查/下载/安装流程，非安卓渲染为空。
- `scripts/build-android-apk-cn.sh`：多写 `latest.json`，文件名里的 versionCode 改为从 APK 读出（与之前传入的值相同）。

上游接线：

| 文件                                                             | 改动                                                    |
| ---------------------------------------------------------------- | ------------------------------------------------------- |
| `apps/mobile/app.config.ts`                                      | android `permissions` 加 `REQUEST_INSTALL_PACKAGES`；+2 |
| `apps/mobile/src/features/settings/SettingsAboutRouteScreen.tsx` | 导入并在「App」分组末尾放 `<ApkUpdateRow />`；+2        |
| `apps/mobile/src/i18n/translations-cn/*.json`（fork 自有）       | 本功能与品牌版回顾的键；中文手译，其他语言英文种子      |

## 品牌版（J3 Code）

- **名称**：界面内用 `useAppName()`（`apps/mobile/src/lib/appBrand.cn.ts`），桌面名用 `app.config.ts` 的 `appName`，所有语言都是「J3 Code」（用户 12-28 定，此前叫「月栈 / Yuezhan」）。代码标识、开关和安装包名仍用代号 `yuezhan`：已装客户端按 `yuezhan-<versionCode>.apk` 校验更新包名，改了旧版就收不到更新。
- **自称**：上游把产品名写进原句的地方不改句子和翻译，只在运行时换成应用名：朗读预览、配对时登记的客户端名、连接诊断里指本机的步骤和复制文本首行（`connectionSelfName.cn.ts`）、打开无效链接时的四种弹窗文字。指对端服务器和 T3 Connect 的句子保持原名。上游改了那几条步骤原句、或链接弹窗原句不再含 `T3 Code` 时，`brand.cn.test.ts` 会失败。改名前已配对的设备在服务端可能仍显示 `T3 Code Mobile`。
- **上游标志图**：`apps/mobile/metro-yuezhan.cn.cjs` 只在品牌版安卓打包时把三张上游图标和两张欢迎页标志解析到 `assets/brand-yuezhan/` 的同尺寸素材，原图不进包，默认、iOS、开发版不变。上游新增或改名标志图时要补映射；出包后仍应解包看图。
- **本机路径**：`apps/mobile/plugins/withAndroidYuezhanSourcePaths.cjs` 给应用模块的原生编译加 `-ffile-prefix-map`，仓库根写成 `/src`、Gradle 用户目录写成 `/gradle`。只覆盖应用模块编译出的库；出包后用 `unzip -p <apk> 'lib/arm64-v8a/*.so' | strings | grep -c "$HOME"` 应为 0。
- **图形源件**：使用 Jieyuexing 官网的「方轨星芒」F1S（总仓 `games/game-planet/site/assets-src/design/main-mark-f1s.svg`，选定记录在同项目 `docs/DECISIONS.md`）。本仓以 `apps/mobile/src/lib/brand.cn.ts` 的 `YUEZHAN_MARK` 为源，在仓库根运行 `node apps/mobile/scripts/generate-yuezhan-brand.mjs` 重建 `apps/mobile/assets/brand-yuezhan/` 的 SVG 和 PNG。
- **尺寸与配色**：F1S 的 38×38 网格上，着墨范围为横纵坐标 3–35，边长 32。应用字标按此范围设 viewBox，年度回顾的 `INK` 共用此范围，并等比映射到左上角对齐、边长 56 的分享字标盒。桌面图标为黑底白图，自适应前景与单色图标的完整着墨边长为 160/432，四角均在 Android 安全圆内。欢迎页图形随浅、深色背景分别采用黑、白。通知 PNG 和 24dp 矢量使用同一完整图形与留白，强调色 `#767676` 对纯白和纯黑均有约 4.5∶1 的对比度。
- **实际配置**：`scripts/build-android-apk-cn.sh` 设 `APP_VARIANT=production` 与 `T3CODE_MOBILE_BRAND=yuezhan`，两者同时成立才启用品牌；`applicationId` 仍是 `com.t3tools.t3code`，签名由出包脚本的签名目录提供、不进仓库，因此可覆盖安装。
- **年度回顾**：原生起始页直接换图形。分享图来自生成物 `wrappedWebBundle.generated.json`，`brandWrappedBundle` 在写出 HTML 前替换字标、字标宽度和 "Code" 三处；生成物重新打包后若写法变化，`wrappedBrand.cn.test.ts` 会失败，需按新写法更新。长期做法是在 `apps/web` 的回顾组件里开放字标与名称参数。
- **仍保留的上游名称**：回顾里说明数据范围的 "T3 Code" 语句和分享图的读屏标签（指上游服务记录的数据）、相册目录 `Pictures/T3 Code`（不挪动已有图片）、`applicationId`。生成物和代码里仍带上游字标路径字符串（矢量数据，不是图片文件），品牌版不绘制。
- **回退**：安卓不能覆盖安装更低的 versionCode，也不要为回退去卸载（会丢本机数据）。要退掉品牌，去掉出包脚本里的 `T3CODE_MOBILE_BRAND=yuezhan`（同时调整 `brand.cn.test.ts` 里检查该开关的用例），用更高的 versionCode 同签名重新出包；注意这样出的包不再查 GitHub，已装品牌版的用户只能从电脑拿到它。只想修坏版本时，保留品牌、发更高的 versionCode。

## 公开版不带个人预设

- **范围**：J3 Code 安卓包不带维护者自己的标签预设和自动打标规则、总工作区分组规则、专用工具的提示匹配与脚本标识。标签功能本身保留；默认版、iOS、开发版的预设与界面行为不变。
- **做法**：这些值集中在 `apps/mobile/src/lib/ownerPresets.cn.ts`，品牌版安卓由 `metro-yuezhan.cn.cjs` 换成同目录的 `ownerPresets.public.cn.ts`。映射只认相对路径导入；新增个人数据放进这两个文件，不要散在功能代码里。
- **公开版的行为差异**：
  - 客户端不再凭标题推断标签；服务端已打的、已保存的、自定义的标签和服务端下发的规则照常。
  - 建议标签只预置「紧急」，另加现有的和服务端的。
  - 受保护标签名不内置。手机改标签前向**会话所在的电脑**取规则（靠“只有标签名、没有标题和项目条件”的规则认出受保护标签），不用列表上合并显示的规则，也不用别的电脑的规则做摘标保护；失败会换新凭证再取一次。
  - 取不到规则（断网、超时、服务端出错或认证失败）时：添加照常；已带 `cn:company` 的会话照常摘；没带的会话摘任何标签都不执行，提示重试（分不出哪个受保护）。
  - 会话带 `cn:auto-visible:<标签名>` 时（服务端只给受保护标签写），同名标签不靠规则也按受保护处理（不分大小写的精确匹配）：显示「自动」，摘除记撤标，点选或直接输入同名转为手动。
  - 没有这条标记时，取到空规则按普通标签处理。上游版和更早的电脑端没有规则接口（404，或网页兜底返回 HTML），按空规则处理：它们从没写过后台标记，普通摘标照常。
  - 学习面板的工具故障提示写「查词工具」。
  - 配音脚本只认上游公开脚本的精确名称 `kiss-translator`，同前缀的其他脚本（含分支版本）在公开版不接配音。
- **保留的通用项**：`cn:company` 协议标记、KISS 字幕标签、GitHub 下载地址。
- **服务端兜底**：`apps/server/src/orchestration-v2/companyTagGuard.cn.ts` 在 `thread.tag.set` 写入时，添加可见受保护标签、或移除一个实际存在的受保护可见标签（不分大小写），同一次更新补 `cn:company`；普通标签和显式移除 `cn:company` 不受影响。`Orchestrator.ts` 接线是一行导入和该分支一行调用。不新增协议，不迁移旧数据。
- **旧版电脑端的边界**：有规则接口但配置里没写受保护规则的旧版返回空规则，手机对没带 `cn:auto-visible:` 标记的会话认不出受保护标签，服务端也没有兜底，摘标不会补 `cn:company`；升级电脑端后消除。
- **数据**：不迁移、不删除任何本机存储或服务端数据。
- **不覆盖**：只管打进安卓包的内容，源码仓里仍有这些预设。
- **复验**：
  - 在 `apps/mobile` 运行 `vp test run src/lib/brand.cn.test.ts src/features/home/tags src/features/xPanel`；映射丢失或公开版行为变化会失败。
  - 在 `apps/server` 运行 `vp test run src/orchestration-v2/autoTagReactor.cn.test.ts`，覆盖服务端兜底。
  - 出包后解包，按 `ownerPresets.cn.ts` 里的字面量逐项搜 `assets/index.android.bundle`，应为 0。它是 Hermes 字节码，含中文的字符串按 UTF-16LE 存放，要按 UTF-8 和 UTF-16LE 两种编码搜。先拿旧包确认搜得出，再认新包的 0。
- **撤回**：删掉 `metro-yuezhan.cn.cjs` 里 `ownerPresets` 那一条映射，同步调整 `brand.cn.test.ts` 的断言，重出包。
- **单独撤回服务端兜底**：`Orchestrator.ts` 的 `thread.tag.set` 换回单纯增删，删掉 `companyTagGuard.cn.ts` 和它的用例，常量放回 `autoTagReactor.cn.ts`；手机端保护仍在，已补的 `cn:company` 保留。

## 原生配置

加了权限，安卓原生清单随之变化，**必须重出包**，OTA 不生效（fork 本来就关了 OTA）。

## 局限

- 电脑备用通道只在手机已连上该电脑的 T3 时可用；地址取自连接，换成局域网 IP 或其他主机直连时，那台主机也得在同一 origin 的 `/apk` 下提供清单。
- 校验值和 APK 来自同一处，只能挡下载损坏和截断，挡不住发布内容被换；防冒名靠安卓安装器的签名校验。
- 电脑旧格式清单没有摘要：GitHub 清单拿不到，或电脑给的 versionCode 与 GitHub 的不同时，从电脑下到的包不做大小和摘要核对。
- 首次安装时安卓会先要求「允许此来源安装未知应用」，授权后可能要回到 App 再点一次。
- 下载约 100 MB，取消或离开「关于」页后要重新点，不支持断点续传。切到后台、锁屏不会主动取消；这时下载是否被系统中断、下完能否弹出安装器未验证。
- 下载中写盘失败（如空间不足）在原生侧和断网是同类错误，App 分不开，会按下载失败处理并尝试下一个来源。
- 只接了 `apps/mobile`；`apps/mobile-nitro` 与设置搜索没有接入。
- 若 APK 签名与已装版本不同，系统安装器会拒绝，App 侧无法区分，只能看系统提示。
- 回退到更旧的包不走这里（versionCode 更低会显示已是最新），仍按 FORKS.md 的卸载重装办法。
- GitHub 通道还没有对真实 Release 和真机验过；真机流程（检查、进度、校验、调起安装器、覆盖安装）由用户实点验收。

## 撤回

- **只藏入口**：删掉 `SettingsAboutRouteScreen.tsx` 里的导入与 `<ApkUpdateRow />` 两行。
- **只撤 GitHub 来源**：`git revert` 引入它的提交，回到只从电脑更新。
- **整个功能撤回**：删掉上面三个 `.cn` 文件、`app.config.ts` 的 `permissions` 两行（去掉 `REQUEST_INSTALL_PACKAGES`）、`SettingsAboutRouteScreen.tsx` 两行、各语言里本功能的键、出包脚本里写 `latest.json` 的三行，然后重出包。出包目录里残留的 `latest.json` 无害，可手动删。
- 同步上游冲突时：上表文件取上游后重插这几行；`permissions` 若上游也新增了字段，合并成一个数组。
