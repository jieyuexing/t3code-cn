# 自建安卓版 App 内更新

设置 →「关于」的「App」分组末尾，只在安卓显示。按构建分两种：

| 构建                                     | 行名       | 自动更新                    | 手动检查的来源                                            |
| ---------------------------------------- | ---------- | --------------------------- | --------------------------------------------------------- |
| 自建品牌版（`extra.brand` 为 `yuezhan`） | 检查更新   | 有开关，默认开；只认 GitHub | GitHub Releases；读不到清单、或包下不来时改用已连接的电脑 |
| 其他安卓构建                             | 从电脑更新 | 没有，也不显示开关          | 只问已连接的电脑，从不请求 GitHub                         |

品牌版在行下方另有声明：非官方独立版本，与 T3 Tools, Inc. 无关联、未获认可、不由其维护。

## 做法

### 一个目标

- **同一时间只追一个包**（目标）：版本、大小、SHA-256、来源、下载地址、是不是用户点的。状态都在 `apkUpdateController.cn.ts`，不随页面卸载：离开「关于」页、切后台、锁屏都继续下，用户点取消才停。
- **读到一次清单，就用这一次的内容改状态，不再读第二次**。规则是一个纯函数 `planApkUpdate`：
  - 读不到或不合法：什么都不改。
  - 没有新版：目标、系统任务、缓存一起清掉。
  - 版本、大小、摘要都相同：照旧。
  - 任何一项不同：旧目标作废，换成新的。
- **手动权限只跟着用户点的那个包**：可以用流量，开关关着也下。换版后按自动规则：开关开着只走不计费网络，关着就停。
- **用户从电脑拿的包**可以比 GitHub 新：GitHub 没有同版或更高的版本就不动它；同版本同摘要改记为 GitHub 来源；同版本不同摘要、或 GitHub 更高，按换版处理。电脑来源的包永不静默安装。
- **取消**：没下完的连任务一起删；已下好的留着等用户点。自动更新不再下、不再装这个版本和更低的版本，用户再点检查才恢复。「试过」也按「这个版本和更低」算：发布退回旧版本时不会重试。

### 下载

- **交给系统 `DownloadManager`**（原生模块 `T3ApkUpdate`）：应用进程没了也继续，断网、重启手机后按 ETag 和 Range 续传。选它是因为后台、续传和「只走不计费网络」都由系统管；`WorkManager` 要自己写 Range 续传和前台任务，`expo-file-system` 的下载随进程结束。
- **系统任务自己带身份**：描述里写着完整的目标，标题给人看（如「Yuezhan 26122801」）。启动时以系统任务为准对账：认得出的接回来，认不出、字段不全或不该有的移除。身份格式变了要改 `JOB_TAG` 里的版本号。
- **失败不留任务**：网络下不来、本机错误（空间不足、复制失败）、内容不对，都先移除系统任务再返回。应用不在时就失败了的也一样：重启后按原来的结果处理，不重下同一个地址；用户点的换没试过的电脑，没有就回到空闲，不弹提示；自动的等下一次检查。连不上而系统在等重试时继续盯着，页面显示「正在等待网络」，可以取消。
- **GitHub 的包下不来时改从电脑下**，只限用户点的下载，自动下载不换：
  - 系统判定下载失败，或有网却一个字节都没下到、系统在等重试时，才去问已连接的电脑。只是断网、或已经下到一部分的，留着续传。
  - 电脑清单的版本要相同，摘要要相同或没写。换的只是下载地址：来源仍记 GitHub，下完按 GitHub 的大小和摘要核对，所以之后也可以静默安装。
  - 先移除旧任务再建新的。问过的电脑写在任务身份里，重启后接得回来，同一次点击里每台最多试一次。
  - 没有合适的电脑时：等重试的继续等，失败的照旧报失败。找电脑的那几秒里进程被杀，这次点击就没了，要再点一次。
- **下完**挪进应用缓存 `t3-apk-update/`（系统安装器只能读缓存里的副本），核对大小和 SHA-256。文件名带大小和摘要，同版本重新发布时新旧两个包不会混用。缓存里已有核对通过的包就直接用。
- **等 Wi-Fi 时点一下**，选「继续等」「用流量下载约 N MB」或「取消下载」。系统改不了已有任务的网络限制，用流量只能从头下。其他时候点一下是取消，已有进度会先确认。

### 什么时候读清单

- 应用启动时；回到前台时，手上有目标就读，没有则隔 30 分钟读一次；离开前台时，只有手上已有可静默安装的包、且 5 分钟内没读过才读。开关关着时只为没下完的手动下载读。
- **离开时才读会撞上断网**：在后台断网的系统限制下（安卓 16 模拟器上离开约 5–8 秒后，见 [Android 15 行为变更](https://developer.android.com/about/versions/15/behavior-changes-all)），宽限期满再读会一直读不到。真机上何时断网没有量过。
- 清单请求 10 秒没结果就放弃。不带令牌和 cookie。

### 静默安装

- 离开前台后等 30 秒，下面都成立才装：仍是最近一次离开、目标没换、来源是 GitHub、开关开着、没取消过、没试过、界面看不见、没有会被打断的工作、系统允许免确认（安卓 12 以上且已允许本应用安装未知应用）。宽限期满、草稿落盘、核对缓存之后各判断一次，提交前最后再判断一次。
- **界面看不见**指所有界面都已停止（`ProcessLifecycleOwner` 低于 `STARTED`），分屏时焦点在另一侧、画中画都算看得见。不用进程重要性判断：有前台服务时系统把看得见和看不见报成同一档（`IMPORTANCE_FOREGROUND_SERVICE`）。
- **会被打断的工作**：前台移交（切到系统选择器或安装器）、音频录放、相机或麦克风占用、语音对话、语音输入、附件上传、发件箱正在发送。
- **提交前**：草稿和发件箱落盘（写不下就不装）、核对缓存包、写安装会话，再把「这个版本试过了」写进设置并读回。读回不对就不提交，免得没装成时每次离开都重试。
- **没装成就退回「点一下安装」**：系统要求确认或拒绝后，这个版本不再自动试，不弹窗。缺安装权限不算试过，补开后同一版本仍会自动装；缺权限时页面不会写「离开应用后自动安装」。
- 免确认的系统条件见 [`setRequireUserAction`](<https://developer.android.com/reference/android/content/pm/PackageInstaller.SessionParams#setRequireUserAction(int)>)：安卓 12 以上、声明 `UPDATE_PACKAGES_WITHOUT_USER_ACTION`、更新自己、`targetSdk` 达到下限（随安卓版本抬高）。
- **点一下安装**：核对缓存包后调系统安装器，与开关无关；包坏了就重新下。

### 设置文件

`t3-apk-update.json`：开关、已下完的目标、试过的版本、取消过的版本。首次安装没有这个文件，开关默认开；文件在而读不出来时按关处理，等用户再打开。存不下时本次照常，只影响重启后的记忆。

### 清单与发布

- **格式**：`{"file","versionCode","size","sha256"}`，`size` 是字节数，`sha256` 是小写 hex，`file` 只认不带路径的 `.apk` 文件名。GitHub 清单四项必填，`file` 必须是 `yuezhan-<versionCode>.apk`。电脑清单也接受只有前两项的旧格式，下载后不核对。
- **GitHub**：固定读 `https://github.com/jieyuexing/t3code-cn-build/releases/download/android-latest/latest.json`，APK 与它同目录。包名和签名要与已装版本一致，versionCode 与电脑出包共用一个递增序列。
- **电脑**：读已连接环境的 `<origin>/apk/latest.json`，跳过 relay。地址不写死在源码里（fork 是公开仓）。这依赖出包目录挂在 T3 服务端同一主机名的 `/apk` 下（见总仓 `host/docs/FORKS.md`「手机端自建安卓版」）。服务没开时回 502、HTML 或 404，都当作没有清单。
- **出包**：`scripts/build-android-apk-cn.sh` 在 `--out-dir` 写 `latest.json`（签名后文件的四项，versionCode 取自 APK 本身，先写临时文件再改名），目录里留最新两个 APK。不在 `main` 上出包时改出到 `<out-dir>/trial/`，App 读不到，经 `/apk/trial/<文件名>` 下载。
- **版本比较**：与 `Application.nativeBuildVersion` 按数值比，相同或更低显示「已是最新」，不会降级；本机读不出时当作可更新。

## 文件

fork 自有：

- `apps/mobile/src/features/settings/apkUpdate.cn.ts`：来源地址、清单获取与解析、目标的去留规则和身份标记、核对、调安装器（不依赖原生模块）。
- `apps/mobile/src/features/settings/apkUpdateController.cn.ts`：唯一的目标和它的下载、安装，手机能力全部从参数传入。
- `apps/mobile/src/features/settings/apkUpdateRuntime.cn.ts`：接原生模块和应用状态，启动自动检查。
- `apps/mobile/src/features/settings/ApkUpdateRow.cn.tsx`：更新行和开关，非安卓渲染为空。
- `apps/mobile/src/features/settings/apkUpdate.cn.test.ts`、`apkUpdateController.cn.test.ts`：上述逻辑单测；后者末尾是随机事件顺序测试，失败时报出种子和步骤，同一种子可重放。
- `apps/mobile/modules/t3-apk-update-cn/`：系统下载、免确认安装、界面是否可见和三项权限。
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

- **撤回拦不住已经读过清单的手机**：离开前 5 分钟内读过清单就不再读，加上 30 秒宽限，撤回后最长约 5 分半内离开的手机仍会装上旧发布。已装的要发更高 versionCode；新版如果一启动就崩溃，它也没机会自己更新，只能从浏览器下包手动覆盖安装。
- 没有定时的后台检查：一直不打开应用就不会发现新版。下载在离开很久以后才完成、当时又读不到清单的，下次打开再离开才装。
- 分屏或画中画状态下离开、之后才真正关掉界面的，这次不装，等下一次离开。
- 30 秒宽限期里进程若被系统冻结，这次不会装（推断，未验证）。
- GitHub 连不上时，系统下载器要先等到连接超时才报等重试，之后才轮到电脑。下得极慢但有进度的不换，只能接着等或取消。自动下载卡在这里时也不换，要先点一下取消，再点一下检查，才会从电脑拿。
- 电脑备用只在手机已连上该电脑的 T3 时可用；换成局域网 IP 或其他主机直连时，那台主机也得在同一 origin 的 `/apk` 下提供清单。电脑上的静态服务（总仓 `t3-cn-static`）不支持 Range 和 ETag，中断后要从头下。
- 系统下载器只在系统验证过能上网的网络上工作：只有局域网、没有外网时从电脑也下不了，页面显示「正在等待网络」。用 GitHub 清单、从电脑下包也一样。它以系统下载组件的身份联网，只对本应用生效的 VPN 或代理可能管不到它（推断，未验证）。
- 播放器暂停但仍占着音频时，不会自动安装。
- 设置文件的替换由 Expo 先删旧的再改名，正好在两步之间被杀，设置会丢，按首次安装处理：自动更新默认开，「试过」和「取消过」清零（看代码得出，未实测）。
- 设置文件整个损坏后，「试过」和「取消过」的记录也没了；用户重新打开开关后，同一版本可能再试一次免确认安装。
- 校验值和 APK 来自同一处，只能挡下载损坏和截断，挡不住发布内容被换；防冒名靠安卓安装器的签名校验。
- 首次安装时安卓会先要求「允许此来源安装未知应用」。没给这个权限时不会静默安装。
- 只接了 `apps/mobile`；`apps/mobile-nitro` 与设置搜索没有接入。
- 若 APK 签名与已装版本不同，系统安装器会拒绝，App 侧无法区分，只能看系统提示。
- 回退到更旧的包不走这里（versionCode 更低会显示已是最新），仍按 FORKS.md 的卸载重装办法。
- 下载、续传、免确认安装和退回手动安装只在安卓 16 模拟器上用测试签名包和本机测试服务验过；安卓 12 以下、小米 HyperOS 是否另外拦截后台安装或限制后台下载、真实 GitHub Release 和真实电脑静态服务的表现都还没验。

## 撤回

- **手机上临时停掉**：关掉「自动更新」开关，不用出包。
- **撤回静默更新**：`git revert` 引入它的提交，回到「点一下下载、系统界面确认安装」，再用更高的 versionCode 出包。已装过的手机上残留的状态文件无害。
- **只藏入口**：删掉 `SettingsAboutRouteScreen.tsx` 里的导入与 `<ApkUpdateRow />` 两行；自动更新仍在，要一起停还得删 `App.tsx` 那两行。
- **整个功能撤回**：删掉上面的 `.cn` 文件和 `t3-apk-update-cn` 模块、上表各上游接线、各语言里本功能的键、出包脚本里写 `latest.json` 的几行，然后重出包。出包目录里残留的 `latest.json` 无害，可手动删。
- 同步上游冲突时：上表文件取上游后重插这几行；`permissions` 若上游也新增了字段，合并成一个数组。
