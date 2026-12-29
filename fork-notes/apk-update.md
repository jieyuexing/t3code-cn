# 自建安卓版 App 内更新

设置 →「关于」的「App」分组末尾，只在安卓显示。按构建分两种：

| 构建                                     | 行名       | 来源                                                      |
| ---------------------------------------- | ---------- | --------------------------------------------------------- |
| 自建品牌版（`extra.brand` 为 `yuezhan`） | 检查更新   | GitHub Releases；读不到清单、或包下不来时改用已连接的电脑 |
| 其他安卓构建                             | 从电脑更新 | 只问已连接的电脑，从不请求 GitHub                         |

**只在用户点的时候检查和更新**（用户 12-29 定，取代 12-28 的自动更新）：不自动查新版、不自动开始下载、不静默安装，也没有开关。点过的下载在后台继续、能续传。公开版 26122907 带过自动更新，升级时的处理见「从 26122907 升级」。

品牌版在行下方另有声明：非官方独立版本，与 T3 Tools, Inc. 无关联、未获认可、不由其维护。

## 做法

### 用户点一下会发生什么

- **点「检查更新」**：读一次清单，有新版就直接开始下，可以用流量。清单请求 10 秒没结果就放弃，不带令牌和 cookie。
- **下载中**：离开「关于」页、切后台、锁屏、断网、应用被系统结束都不影响，回来看到的是真实进度。点一下是取消，已有进度会先确认；取消会删掉任务和已下的部分。
- **下完**：核对大小和 SHA-256。从点下去到下完一直留在本页，就直接打开系统安装器；中途离开过本页或切过后台，就算下完时已经回来，也只显示「已下载好，点一下安装」。装不装都由系统界面确认。
- **下好以后**：点这一行是安装，包坏了就重新下。下面多一行「重新检查新版本」：有新版就换，没变或读不到就保留原包，不弹安装器，GitHub 撤回了就清掉。不点它就一直是原来那个包。
- **重启应用**：只接回系统里用户点过的那个任务，或已下好的包，不读清单，不换成更新的版本。

### 下载

- **同一时间只追一个包**（目标）：版本、大小、SHA-256、来源、下载地址。状态都在 `apkUpdateController.cn.ts`，不随页面卸载。
- **交给系统 `DownloadManager`**（原生模块 `T3ApkUpdate`）：应用进程没了也继续，断网、重启手机后按 ETag 和 Range 续传。`WorkManager` 要自己写 Range 续传和前台任务，`expo-file-system` 的下载随进程结束。
- **能不能续传看来源**：GitHub 支持；电脑上的静态服务（总仓 `t3-cn-static`）不支持 Range 和 ETag，从电脑下到一半断了，系统会报失败，要再点一次从头下。
- **系统任务自己带身份**：描述里写着完整的目标，标题给人看（如「Yuezhan 26122801」）。启动时以系统任务为准对账：认得出的接回来，其余移除。身份格式变了要改 `JOB_TAG` 里的版本号。
- **失败不留任务**：网络下不来、本机错误（空间不足、复制失败）、内容不对，都先移除系统任务再返回。应用不在时就已经失败的，重启后回到空闲，不重下也不找电脑，不弹提示，等用户再点。连不上而系统在等重试时继续盯着，页面显示「正在等待网络」，可以取消。
- **GitHub 的包下不来时改从电脑下**：
  - 系统判定下载失败，或有网却一个字节都没下到、系统在等重试时，才去问已连接的电脑。只是断网、或已经下到一部分的，留着续传。重启后接回来、还没结束的任务也适用。
  - 电脑清单的版本要相同，摘要要相同或没写。换的只是下载地址：来源仍记 GitHub，下完按 GitHub 的大小和摘要核对。
  - 先移除旧任务再建新的。问过的电脑写在任务身份里，重启后接得回来，同一次点击里每台最多试一次。
  - 没有合适的电脑时：等重试的继续等，失败的照旧报失败。找电脑的那几秒里进程被杀，这次点击就没了，要再点一次。
- **下完**挪进应用缓存 `t3-apk-update/`（系统安装器只能读缓存里的副本）。文件名带大小和摘要，同版本重新发布时新旧两个包不会混用。
- **设置文件** `t3-apk-update.json` 只记已下好的目标。存不下时本次照常，只影响重启后的记忆。

### 从 26122907 升级

- **自动更新的开关、试过和取消过的版本**：一律不看，开着关着都一样，下次写设置文件时就没了。
- **自动开始、还没收下的下载**（任务身份里 `manual` 为假）：第一次启动时移除，已下的部分一起删。
- **用户点过的下载**：身份写法与它逐字相同（所以 `manual` 恒写真），接着原来的进度下。
- **它已经下好的包**：不论是不是自动下的都留着，等用户点安装。
- **静默安装中断留下的安装会话**：清理系统任务时一并放弃。

### 清单与发布

- **格式**：`{"file","versionCode","size","sha256"}`，`size` 是字节数，`sha256` 是小写 hex，`file` 只认不带路径的 `.apk` 文件名。GitHub 清单四项必填，`file` 必须是 `yuezhan-<versionCode>.apk`。电脑清单也接受只有前两项的旧格式，下载后不核对。
- **GitHub**：固定读 `https://github.com/jieyuexing/t3code-cn-build/releases/download/android-latest/latest.json`，APK 与它同目录。包名和签名要与已装版本一致，versionCode 与电脑出包共用一个递增序列。
- **电脑**：读已连接环境的 `<origin>/apk/latest.json`，跳过 relay。地址不写死在源码里（fork 是公开仓）。这依赖出包目录挂在 T3 服务端同一主机名的 `/apk` 下（见总仓 `host/docs/FORKS.md`「手机端自建安卓版」）。服务没开时回 502、HTML 或 404，都当作没有清单。
- **出包**：`scripts/build-android-apk-cn.sh` 在 `--out-dir` 写 `latest.json`（签名后文件的四项，versionCode 取自 APK 本身，先写临时文件再改名），目录里留最新两个 APK。不在 `main` 上出包时改出到 `<out-dir>/trial/`，App 读不到，经 `/apk/trial/<文件名>` 下载。
- **版本比较**：与 `Application.nativeBuildVersion` 按数值比，相同或更低显示「已是最新」，不会降级；本机读不出时当作可更新。

## 文件

fork 自有：

- `apps/mobile/src/features/settings/apkUpdate.cn.ts`：来源地址、清单获取与解析、目标的去留规则、身份标记和设置文件的读法、核对、调安装器（不依赖原生模块）。
- `apps/mobile/src/features/settings/apkUpdateController.cn.ts`：唯一的目标和它的下载，手机能力全部从参数传入。
- `apps/mobile/src/features/settings/apkUpdateRuntime.cn.ts`：接原生模块和设置文件，启动时接回没下完的任务。
- `apps/mobile/src/features/settings/ApkUpdateRow.cn.tsx`：更新行和安装前的「离开过没有」，非安卓渲染为空。
- `apps/mobile/src/features/settings/apkUpdate.cn.test.ts`、`apkUpdateController.cn.test.ts`：上述逻辑单测；后者末尾是随机事件顺序测试，失败时报出种子和步骤，同一种子可重放。
- `apps/mobile/modules/t3-apk-update-cn/`：系统下载和两项权限（读网络状态、不弹系统下载通知）。
- `scripts/build-android-apk-cn.sh`：多写 `latest.json`（含大小和摘要），文件名里的 versionCode 改为从 APK 读出（与之前传入的值相同）。

上游接线：

| 文件                                                             | 改动                                                      |
| ---------------------------------------------------------------- | --------------------------------------------------------- |
| `apps/mobile/app.config.ts`                                      | android `permissions` 加 `REQUEST_INSTALL_PACKAGES`；+2   |
| `apps/mobile/src/App.tsx`                                        | 导入并在应用级服务列表里启动 `installApkUpdateResume`；+2 |
| `apps/mobile/src/features/settings/SettingsAboutRouteScreen.tsx` | 导入并在「App」分组末尾放 `<ApkUpdateRow />`；+2          |
| `apps/mobile/src/i18n/translations-cn/*.json`（fork 自有）       | 本功能与品牌版回顾的键；中文手译，其他语言英文种子        |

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

- **范围**：Yuezhan 安卓包不带维护者自己的学习面板工具提示匹配和脚本标识；默认版、iOS、开发版不变。
- **做法**：这些值集中在 `apps/mobile/src/lib/ownerPresets.cn.ts`，品牌版安卓由 `metro-yuezhan.cn.cjs` 换成同目录的 `ownerPresets.public.cn.ts`。映射只认相对路径导入；新增个人数据放进这两个文件，不要散在功能代码里。
- **公开版的行为差异**：
  - 学习面板的工具故障提示写「查词工具」。
  - 配音脚本只认上游公开脚本的精确名称 `kiss-translator`，同前缀的其他脚本（含分支版本）在公开版不接配音。
- **保留的通用项**：KISS 字幕标签、GitHub 下载地址。
- **服务端兜底**：`apps/server/src/orchestration-v2/companyTagGuard.cn.ts` 在 `thread.tag.set` 写入时，添加可见受保护标签、或移除一个实际存在的受保护可见标签（不分大小写），同一次更新补 `cn:company`；普通标签和显式移除 `cn:company` 不受影响。`Orchestrator.ts` 接线是一行导入和该分支一行调用。不新增协议，不迁移旧数据。
- **数据**：不迁移、不删除任何本机存储或服务端数据。
- **不覆盖**：只管打进安卓包的内容，源码仓里仍有这些预设。
- **复验**：
  - 在 `apps/mobile` 运行 `vp test run src/lib/brand.cn.test.ts src/features/xPanel src/features/threads/threadRowCompanyProtection.cn.test.tsx`；映射丢失或公开版行为变化会失败。
  - 在 `apps/server` 运行 `vp test run src/orchestration-v2/autoTagReactor.cn.test.ts`，覆盖服务端兜底。
  - 出包后解包，按 `ownerPresets.cn.ts` 里的字面量逐项搜 `assets/index.android.bundle`，应为 0。它是 Hermes 字节码，含中文的字符串按 UTF-16LE 存放，要按 UTF-8 和 UTF-16LE 两种编码搜。先拿旧包确认搜得出，再认新包的 0。
- **撤回**：删掉 `metro-yuezhan.cn.cjs` 里 `ownerPresets` 那一条映射，同步调整 `brand.cn.test.ts` 的断言，重出包。
- **单独撤回服务端兜底**：`Orchestrator.ts` 的 `thread.tag.set` 换回单纯增删，删掉 `companyTagGuard.cn.ts` 和它的用例，常量放回 `autoTagReactor.cn.ts`；手机端只读盾牌不受影响，已补的 `cn:company` 保留。

## 会话分类标签与公司资料保护

- **手机没有会话分类标签功能**（`apps/mobile` 和 `apps/mobile-nitro`）：不显示标签、不打标、不按标题推断、没有标签过滤条，长按菜单没有管理入口。过滤条连同它在本机记下的「长按排除」一并停用。
- **隐私过滤照旧**：「录屏时隐藏带标签的会话」（网页设置）读会话上已保存的标签，`apps/mobile` 的主列表、搜索、归档和子会话弹窗都按它隐藏。`apps/mobile-nitro` 只有子会话的候选、挂载提示按它排除，主列表和归档没有接这项设置。
- **只读盾牌**：`@t3tools/contracts/threadTags` 的 `carriesCompanyData` 认到会话上保存的标记（含旧 `ETECH` 和自动组合）时，列表行、会话页、归档、子会话弹窗和子智能体列表的子行在标题旁显示小盾牌，跨机只读页显示在头部；点开说明「公司资料保护已启用」、模型与设备派发受限；读屏可从行操作或多选提示里听到。只看那条会话自己的持久标记，不看分组、标题、项目或父会话，读不到标记就不画；它不是开关，手机不改这个标记。普通会话不占位。
- **多选时**：点盾牌只弹说明，点别处只切换勾选。`apps/mobile-nitro` 的受保护行为此改成整行按压目标（和普通行打开会话同一套嵌套），行内其他按钮不接触摸，读屏的勾选按钮收到左侧勾选框一带。
- **没画盾牌的地方**：子智能体列表的工作流成员和待交付项、时间线里的子智能体卡片、排列会话、分组编辑、命令面板。
- **复验**：在 `apps/mobile` 运行 `vp test run src/state/threadTagPrivacy.cn.test.tsx src/features/threads/threadRowCompanyProtection.cn.test.tsx src/features/research/researchHostCompanyProtection.cn.test.tsx src/components/ui/TreeRow.cn.test.tsx`；在 `apps/mobile-nitro` 运行 `vp test run src/features/thread/companyProtection.cn.test.ts src/features/thread/companyShieldSurfaces.cn.test.ts src/features/home/threadRowSelectionShield.cn.test.ts src/state/researchVisibility.cn.test.ts`。

## 原生配置

加了权限和原生模块，**必须重出包**，OTA 不生效（fork 本来就关了 OTA）。

## 局限

- 不打开「关于」点检查，就不会知道有新版。
- 仍停在 26122907 的手机会按旧规则自动更新，直到装上不带自动更新的版本：要停掉它，只能在那台手机上关开关或升级。
- GitHub 连不上时，系统下载器要先等到连接超时才报等重试，之后才轮到电脑。下得极慢但有进度的不换，只能接着等或取消。
- 电脑备用只在手机已连上该电脑的 T3 时可用；换成局域网 IP 或其他主机直连时，那台主机也得在同一 origin 的 `/apk` 下提供清单。
- 系统下载器只在系统验证过能上网的网络上工作：只有局域网、没有外网时从电脑也下不了，页面显示「正在等待网络」。用 GitHub 清单、从电脑下包也一样。它以系统下载组件的身份联网，只对本应用生效的 VPN 或代理可能管不到它（推断，未验证）。
- 设置文件的替换由 Expo 先删旧的再改名，正好在两步之间被杀，会忘掉已下好的包，要再点一次检查重新下（看代码得出，未实测）。
- 校验值和 APK 来自同一处，只能挡下载损坏和截断，挡不住发布内容被换；防冒名靠安卓安装器的签名校验。
- 首次安装时安卓会先要求「允许此来源安装未知应用」。
- 只接了 `apps/mobile`；`apps/mobile-nitro` 与设置搜索没有接入。
- 若 APK 签名与已装版本不同，系统安装器会拒绝，App 侧无法区分，只能看系统提示。
- 回退到更旧的包不走这里（versionCode 更低会显示已是最新），仍按 FORKS.md 的卸载重装办法。
- 系统下载、断网续传和重启接回，只在上一版用安卓 16 模拟器验过；改成手动之后只有项目测试和原生构建，没有再上模拟器或真机。安卓 12 以下、小米 HyperOS 是否限制后台下载、真实 GitHub Release 和真实电脑静态服务的表现都还没验。

## 撤回

- **恢复自动更新**：`git revert` 去掉它的提交，再用更高的 versionCode 出包。恢复后，写过新设置文件的手机里没有开关记录，按关处理；没有设置文件的默认开。
- **只藏入口**：删掉 `SettingsAboutRouteScreen.tsx` 里的导入与 `<ApkUpdateRow />` 两行。
- **整个功能撤回**：删掉上面的 `.cn` 文件和 `t3-apk-update-cn` 模块、上表各上游接线、各语言里本功能的键、出包脚本里写 `latest.json` 的几行，然后重出包。出包目录里残留的 `latest.json` 无害，可手动删。
- 同步上游冲突时：上表文件取上游后重插这几行；`permissions` 若上游也新增了字段，合并成一个数组。
