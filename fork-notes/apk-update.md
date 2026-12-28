# 自建安卓版 App 内更新

安卓自建包自己检查、下载、安装新版。设置 →「关于」的「App」分组末尾有两行，只在安卓显示：更新入口（点一下检查，行内显示进度）和「自动更新」开关（默认开，关掉后只剩手动检查）。

按构建分两种：

| 构建                                     | 行名       | 来源                                              | 行下方声明                                                         |
| ---------------------------------------- | ---------- | ------------------------------------------------- | ------------------------------------------------------------------ |
| 自建品牌版（`extra.brand` 为 `yuezhan`） | 检查更新   | GitHub Releases，备用已连接电脑；不连 T3 也能更新 | 有：非官方独立版本，与 T3 Tools, Inc. 无关联、未获认可、不由其维护 |
| 其他安卓构建                             | 从电脑更新 | 只走已连接电脑，从不请求 GitHub                   | 无                                                                 |

## 做法

- **品牌版两个来源，按顺序**：先取 GitHub Releases 的固定地址 `https://github.com/jieyuexing/t3code-cn-build/releases/download/android-latest/latest.json`，再取已连接电脑的 `<origin>/apk/latest.json`（备用）。APK 与清单同目录。其他构建只有电脑来源：没有可用地址时提示「没有连上电脑」，有地址但拿不到清单时提示「下载服务没开」；下载途中服务停掉并入「下载失败」。
- **换下一个来源的条件**：只有两种——清单拿不到或不合法（网络不可达、超时、非 2xx、格式不对）；或者有新版但下载 APK 时断网、出错（只认下载这一步；建目录、清旧包这类本机错误直接提示「更新失败」，不换来源）。某个来源的合法清单说没有新版就显示「已是最新」，不再问后面的，所以 GitHub 可用时读不到电脑上更新的本地包。前面的来源报过有新版但没下成时，后面较旧的版本号不算「已是最新」，仍提示下载失败。
- **校验不过就停**：下到的包大小或摘要不符、或摘要算不出时，提示「校验失败」并尝试删除，不换下一个来源；删不掉也是同一结论，残留文件等下次下载前清掉。
- **认过的摘要不丢**：某个版本一旦从清单拿到过 `size`、`sha256`，跨检查、跨进程重启都保留，后来不带摘要的旧格式清单冲不掉；GitHub 清单的摘要盖过其他来源。两处的同版本必须是同一个文件，否则电脑上的那份会报校验失败。从没拿到过摘要的包不自动安装，只显示「点一下安装」。
- **清单**：`{"file","versionCode","size","sha256"}`，`size` 是字节数，`sha256` 是小写 hex，`file` 只认不带路径的 `.apk` 文件名。GitHub 清单四项必填，`file` 必须是 `yuezhan-<versionCode>.apk`。电脑清单也接受只有前两项的旧格式（下载后不校验、不自动安装）；带了 `size`、`sha256` 就必须两项都合法。
- **请求不带凭据**：不发环境令牌和 cookie。清单请求 10 秒没结果就放弃，换下一个来源。
- **发布侧要满足**：`android-latest` 这个 Release 里放 `latest.json` 和清单指向的 APK；包名与签名与已装版本一致；versionCode 与电脑出包共用一个递增序列。
- **电脑通道的包**：`scripts/build-android-apk-cn.sh` 出包后在 `--out-dir` 写 `latest.json`（本次 APK 的 `file`、`versionCode`、签名后文件的 `size` 和 `sha256`，先写临时文件再改名）。更早的客户端读得了这种清单（只取前两项，或本来就认四项）。versionCode 取自 APK 本身（`aapt dump badging`），与手机上读到的一致。出包目录照旧留最新两个 APK，`latest.json` 总是指向最新的那个。不在 `main` 分支上出包时（试用分支、分离 HEAD），脚本改出到 `<out-dir>/trial/`，`latest.json` 与留两个都只在 `trial/` 里生效，App 读不到试用包；试用包经同一下载服务的 `/apk/trial/<文件名>` 下载。
- **电脑通道的地址**：不写死在源码里（fork 是公开仓）。App 枚举当前「已连接」的环境，取各自连接的 `httpBaseUrl` 的 origin。经 T3 Connect relay 连上的环境跳过（relay 不是用户自己的电脑）。这依赖出包目录挂在 T3 服务端同一主机名的 `/apk` 下（M3 上由 `tailscale serve` 转给按需起的静态服务，见总仓 `host/docs/FORKS.md`「手机端自建安卓版」）。服务没开时回 502、HTML 或 404，都当作没有清单。
- **版本比较**：清单的 `versionCode` 与本机 `Application.nativeBuildVersion`（安卓上即 versionCode）按数值比；本机读不出时当作可更新。相同或更低显示「已是最新（本机已装的 versionCode）」，不会降级。
- **状态归属**：下载和安装的状态只在 `apkUpdateController.cn.ts` 里，不随页面卸载。离开「关于」页、切后台、锁屏都不停；只有点取消或关掉开关才停。取消会删掉已下部分，自动更新也不再下、不再装这个版本（手动检查会重新下）。
- **手动和自动分开**：用户点出来的下载把版本号记在状态文件里。关掉开关只删自动发起的系统任务（包括本进程没在盯着的），手动的保留；进程被杀后重开，手动任务接回来继续显示进度、可取消，开关关着也一样。
- **下载交给系统 `DownloadManager`**（原生模块 `T3ApkUpdate`）：应用进程没了也继续，断网、重启手机后按 ETag 和 Range 续传。任务按 `<versionCode>.apk` 认领，清单换了版本就删旧任务和旧包。下完挪进应用缓存 `t3-apk-update/`（系统安装器只能读缓存里的副本），再用 `file.size`、`file.digest` 核对大小和 SHA-256；缓存里已有核对通过的同版本包就直接用，不再下。原生层把「网络下不来」和本机处理失败（空间不足、建目录或复制失败）分开返回：只有前者换来源，后者手动时提示「更新失败」，自动时不出声。
- **为什么选它**：`WorkManager` 要自己写 Range 续传和前台任务，社区下载库要加依赖和锁文件改动，`expo-file-system` 的下载随进程结束。`DownloadManager` 由系统管后台、续传和「只走不计费网络」，原生代码最少。
- **自动检查**：应用启动时，以及回到前台且距上次查成超过 30 分钟时；旧任务还在等的时候照样重读清单，同版本接着下，换版换任务，撤回或已是最新就连系统任务带缓存一起清掉。查的途中电脑才连上、而这次没查成时补查一次。自动下载只用不计费网络，页面显示「正在等待 Wi-Fi」，点一下改用当前网络：还没下到东西就直接下，已下了一部分则先说明要用流量重新下载整包多少 MB，选「继续等」或「重新下载」。手动检查不限网络。自动流程不弹任何提示。开发包和非安卓不参与。
- **自动安装**：应用离开前台时立刻读一次清单，仍是同一版本（大小、摘要都没变）才开始等 30 秒；读不到就这次不装，下次离开再说。清单必须离开时读：Android 15 起应用离开几秒后系统就断它的网（[官方说明](https://developer.android.com/about/versions/15/behavior-changes-all)；安卓 16 模拟器上约 5–8 秒），宽限期满再读会一直读不到。满 30 秒后这些都成立才装：仍是最近一次离开、版本和摘要没变、开关开着、没取消过、没试过、不在前台、没有下列工作（安装会结束进程）：前台移交（切到系统选择器或安装器）、音频录放、相机或麦克风占用、语音对话、语音输入、附件上传、发件箱正在发送。语音对话和语音输入在应用进后台时本来就会结束，所以通常不挡安装。
- **提交前**：先落盘草稿和发件箱（写不下就不装），核对缓存包，写安装会话（复制整包要几秒），提交前再核对一遍上面的条件，不符就丢掉这次会话。
- **免确认条件**：`PackageInstaller` 会话设 `USER_ACTION_NOT_REQUIRED`。需要安卓 12 以上、已允许本应用安装未知应用、清单里声明了 `UPDATE_PACKAGES_WITHOUT_USER_ACTION`、应用更新自己、`targetSdk` 达到[官方列出的下限](<https://developer.android.com/reference/android/content/pm/PackageInstaller.SessionParams#setRequireUserAction(int)>)（随安卓版本抬高，现为 36）。应用更新自己不要求它已经是安装来源。
- **退回手动**：系统要确认、拒绝或不满足条件时，这个版本不再自动尝试，页面显示「已下载好，点一下安装」，点按走 `T3NativeControls.openFile` 调系统安装器（期间持有 `beginForegroundHandoff`，不重读清单）。只有用户还看着发起检查的那个「关于」页时，下完才直接弹安装器或提示。

## 文件

fork 自有：

- `apps/mobile/src/features/settings/apkUpdate.cn.ts`：来源地址、清单获取与解析、版本比较、进度、校验、换源顺序、取包与复用、调安装器（不依赖原生模块）。
- `apps/mobile/src/features/settings/apkUpdateController.cn.ts`：下载与安装的状态机，手机能力全部从参数传入。
- `apps/mobile/src/features/settings/apkUpdateRuntime.cn.ts`：接原生模块和应用状态，启动自动检查。
- `apps/mobile/src/features/settings/ApkUpdateRow.cn.tsx`：更新行和开关，非安卓渲染为空。
- `apps/mobile/src/features/settings/apkUpdate.cn.test.ts`、`apkUpdateController.cn.test.ts`：上述逻辑单测。
- `apps/mobile/modules/t3-apk-update-cn/`：系统下载、免确认安装和三项权限。
- `scripts/build-android-apk-cn.sh`：多写 `latest.json`（含大小和摘要），文件名里的 versionCode 改为从 APK 读出（与之前传入的值相同）。

上游接线：

| 文件                                                             | 改动                                                    |
| ---------------------------------------------------------------- | ------------------------------------------------------- |
| `apps/mobile/app.config.ts`                                      | android `permissions` 加 `REQUEST_INSTALL_PACKAGES`；+2 |
| `apps/mobile/src/App.tsx`                                        | 导入并在应用级服务列表里启动 `installApkAutoUpdate`；+2 |
| `apps/mobile/src/features/settings/SettingsAboutRouteScreen.tsx` | 导入并在「App」分组末尾放 `<ApkUpdateRow />`；+2        |
| `apps/mobile/src/lib/audioSession.ts`                            | 导出 `isAudioSessionHeld`；+3                           |
| `apps/mobile/src/features/updates/app-updates.ts`                | 导出 `defaultFlushPendingWrites`；+0                    |
| `apps/mobile/src/i18n/translations-cn/*.json`（fork 自有）       | 本功能与品牌版回顾的键；中文手译，其他语言英文种子      |

## 品牌版（Yuezhan）

- **名称**：界面内用 `useAppName()`（`apps/mobile/src/lib/appBrand.cn.ts`），桌面名用 `app.config.ts` 的 `appName`，所有语言都是「Yuezhan」（用户 12-28 定，此前中文叫「月栈」）。已装客户端按 `yuezhan-<versionCode>.apk` 校验更新包名，以后再改显示名也不要改这个文件名，否则旧版收不到更新。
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

- **范围**：Yuezhan 安卓包不带维护者自己的标签预设和自动打标规则、总工作区分组规则、专用工具的提示匹配与脚本标识。标签功能本身保留；默认版、iOS、开发版的预设与界面行为不变。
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

加了权限和原生模块，**必须重出包**，OTA 不生效（fork 本来就关了 OTA）。

## 局限

- 电脑备用通道只在手机已连上该电脑的 T3 时可用；地址取自连接，换成局域网 IP 或其他主机直连时，那台主机也得在同一 origin 的 `/apk` 下提供清单。电脑上的静态服务（总仓 `t3-cn-static`）不支持 Range 和 ETag，从电脑下到一半中断后要从头下。
- 系统下载器只在系统验证过能上网的网络上工作：只有局域网、没有外网时从电脑也下不了，页面显示「正在等待网络」。它以系统下载组件的身份联网，只对本应用生效的 VPN 或代理可能管不到它（推断，未验证）。
- 只等 Wi-Fi 的任务改用流量，只能丢掉已下部分重新下（系统不允许改已有任务的网络限制）。
- 没有定时的后台检查：一直不打开应用就不会发现新版。下载在应用离开几秒以后才完成的，当时读不到清单，下次打开再离开才安装。
- 离开后那几秒里读不完清单（网络慢、GitHub 跳转慢）就这次不装。清单读到以后的 30 秒里发布方撤回或换版，这次挡不住。
- 30 秒宽限期里进程若被系统冻结（例如连着切到别的应用），这次不会装（推断，未验证）。
- 播放器暂停但仍占着音频时，不会自动安装。
- 校验值和 APK 来自同一处，只能挡下载损坏和截断，挡不住发布内容被换；防冒名靠安卓安装器的签名校验。
- 电脑旧格式清单没有摘要：GitHub 清单拿不到、本机也没记过这个版本的摘要时，从电脑下到的包不做大小和摘要核对，也不自动安装。
- 首次安装时安卓会先要求「允许此来源安装未知应用」。没给这个权限时不会静默安装。
- 发版后手机会自动装上。撤回清单只能挡住还没装的手机，已装的要发更高 versionCode；新版如果一启动就崩溃，它也没机会自己更新，只能从浏览器下包手动覆盖安装。
- 只接了 `apps/mobile`；`apps/mobile-nitro` 与设置搜索没有接入。
- 若 APK 签名与已装版本不同，系统安装器会拒绝，App 侧无法区分，只能看系统提示。
- 回退到更旧的包不走这里（versionCode 更低会显示已是最新），仍按 FORKS.md 的卸载重装办法。
- 下载、续传、免确认安装和退回手动安装只在安卓 16 模拟器上用测试签名包和本机测试服务验过；安卓 12 以下、小米 HyperOS 是否另外拦截后台安装或限制后台下载、真实 GitHub Release 的表现都还没验。

## 撤回

- **手机上临时停掉**：关掉「自动更新」开关，不用出包。
- **撤回静默更新**：`git revert` 引入它的提交，回到「点一下下载、系统界面确认安装」，再用更高的 versionCode 出包。已装过的手机上残留的状态文件无害。
- **只藏入口**：删掉 `SettingsAboutRouteScreen.tsx` 里的导入与 `<ApkUpdateRow />` 两行；自动更新仍在，要一起停还得删 `App.tsx` 那两行。
- **只撤 GitHub 来源**：`git revert` 引入它的提交，回到只从电脑更新。
- **整个功能撤回**：删掉上面的 `.cn` 文件和 `t3-apk-update-cn` 模块、上表各上游接线、各语言里本功能的键、出包脚本里写 `latest.json` 的几行，然后重出包。出包目录里残留的 `latest.json` 无害，可手动删。
- 同步上游冲突时：上表文件取上游后重插这几行；`permissions` 若上游也新增了字段，合并成一个数组。
