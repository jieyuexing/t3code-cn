# 浏览器扩展与本机 haken 翻译桥（Violentmonkey v2.50.0 + KISS 桥）

在 T3 Code 桌面内置浏览器中托管装载开源油猴扩展 Violentmonkey v2.50.0（MV2）并提供本机 loopback HTTP 翻译／生词桥，供 KISS Translator (haken 版) 油猴脚本通过 `GM_xmlhttpRequest` 调用本机 `haken`。接口契约见总仓 `.local/tmp/t3code-cn/1210-browser-extensions/CONTRACT.md`。

## 现行形态

- **托管扩展与来源锁定**：
  - 解压目录：`apps/desktop/resources/browser-extensions/violentmonkey-2.50.0/`（由 `.gitignore` 忽略、不提交进 Git 仓，避免触发第三方扩展内置 OAuth 串的 GitHub Secret Scanning 拦截）；来源与校验哈希锁定在 `apps/desktop/resources/browser-extensions/violentmonkey.lock.json`（源自 `violentmonkey/violentmonkey` release `v2.50.0` 的 `Violentmonkey-webext-v2.50.0.zip`，压缩包 SHA-256 `ef9c61a6ef9c975d4823c26b493d2017464f240bba39c476da1cd7795382d8b1`，`manifest.json` SHA-256 `1855602ed9d3b69e60bb3dc6218527befc1d13c7ee7352b36aac49d3c5cbdcb8`），由 `scripts/fetch-violentmonkey-cn.mjs` 在 `scripts/build-desktop-cn.mjs` 打包前或开发态按需下载校验解压。
  - 打包策略：`scripts/build-desktop-artifact.ts` 的 `DESKTOP_EXTRA_RESOURCES` 将 `apps/desktop/resources/browser-extensions` 与 `apps/desktop/dist-electron/violentmonkey-api-shim.cn.cjs` 作为 `extraResources` 放进 `Contents/Resources/browser-extensions/`（非 ASAR 真实目录，满足 Chromium 扩展加载器与 `registerPreloadScript` 要求）；开发态直接回退读源码资源与 `dist-electron/`。
- **MV2 兼容垫片与按账号加载**：
  - `apps/desktop/src/violentmonkey-api-shim.cn.ts`（核心在 `apps/desktop/src/preview/extensions/violentmonkeyApiShim.cn.ts`）以 `type: "frame"` 注册到每个持久化 `BrowserSession`。背景页无 `contextIsolation` 时直接补齐 `chrome.{windows,browserAction,contextMenus,commands,notifications}` 与 `chrome.extension.isAllowedFileSchemeAccess`；`<webview>` 扩展页开启 `contextIsolation` 时通过 `contextBridge.executeInMainWorld` 同步注入到主世界（只对 `homepage_url === "https://violentmonkey.github.io/"` 生效，普通网页零副作用）。
  - `apps/desktop/src/preview/extensions/BrowserExtensions.cn.ts` 在持久化分区首次 `BrowserSession.getSession` 时幂等加载 Violentmonkey（`allowFileAccess: false`）；每个持久化账号各自按需加载；无痕／内存分区（`!persistent`、分区不以 `persist:` 开头或 `!session.isPersistent()`）一律跳过且不抛错。
- **定向放行 `chrome-extension://<loadedVmId>/*`**：
  - 仅放行本进程通过 `loadExtension` 校验加载的 Violentmonkey 扩展 ID（32 位 `[a-p]`），未知 `chrome-extension://` 与其他非 Web 协议一律维持上游拒绝边界。
  - `Manager.navigate` 经 `normalizeDesktopPreviewUrl` 放行已加载的 Violentmonkey URL，`packages/shared/src/preview.ts` 与服务端 `normalizePreviewUrl` 保持不动；`Manager.ts` 的 `setWindowOpenHandler` 与 `DesktopWindow.ts` 的 `will-attach-webview` 显式拒绝未知 `chrome-extension://`。
- **本机翻译与生词桥（`apps/desktop/src/preview/extensions/BrowserTranslateBridge.cn.ts`）**：
  - 仅监听 `127.0.0.1`，优先复用桌面状态目录 `cn-browser-bridge.json` 里记的上次端口（已装脚本里写死的是安装时的桥地址，换端口就连不上），被占用才退回随机端口并改写记录；内存生成 32 字节随机 hex `bridgeToken`（每次启动都换，但脚本不持有令牌，由下条的请求头注入补上，跨重启无需持久化），所有接口通过 `timingSafeEqual` 校验 `x-t3-bridge-token`；失败一律返回 `403 {"schema_version":1,"status":"error","code":"forbidden","message":"仅允许内置油猴扩展调用"}`（且不返回宽松 CORS 头）。
  - 合并进 `BrowserSession.ts` 的单一 `onBeforeSendHeaders` 监听（保留既有 `sec-ch-ua` 与 `BrowserPrivacy.requestHeaders`）：针对本机桥 URL 先剥离来路伪造的 `x-t3-bridge-token`，仅在 Electron 44 `details.initiatorOrigin`（兼容 `details.initiator`）等于当前会话已加载的 `chrome-extension://<vmId>`，或浏览器主动 `mainFrame` 导航到 `/scripts/kiss-translator-haken.user.js` 时注入令牌；普通网页请求一律不注入并返回 403。
  - `DesktopWindow.ts` 的 `will-attach-webview` 仅向持久化分区追加 `--t3code-cn-bridge-url=http://127.0.0.1:<port>`，由 `apps/desktop/src/preview/extensions/BridgeUrlPreload.cn.ts` 经 `contextBridge.exposeInMainWorld` 只读暴露 `globalThis.__T3_CN_BRIDGE_URL__`（绝不含令牌）。
  - 实现 `GET /v1/health`（15s 配置缓存；`capabilities.transcribe` 只在 haken 与转写助手 `haken-transcribe` 都找得到时为 `true`，查找顺序同 haken `docs/CLI.md`「Standalone transcription」）、`POST /v1/translate`（KISS→haken 语言码规范化；主 provider 25s 超时，整体失败或部分段失败按 `fallback_provider` 15s 兜底；文本请求带 `contentType: "subtitle"` 且候选为 `desktop_translate`/`lms_gemma` 时，按 Electron `powerMonitor.isOnBatteryPower()` 与直接探测缓存 8s 排序——插电且 M3 在跑先走 `lms_gemma`，插电且 M3 未跑或电池且台式机可达先走 `desktop_translate`，电池且台式机不可达而 M3 在跑先走 `lms_gemma`，其余照配置顺序，跳过热态记忆避免断连 `rc=0` 误记，网页请求与其它组合维持原行为）、`GET /v1/vocab`（30s 缓存）、`GET /scripts/kiss-translator-haken.user.js` 与 `GET /scripts/x-native-translator.user.js`（均依次查对应 `T3CODE_CN_*_SCRIPT_PATH` → 内置资源 → `~/.local/share/t3code-cn/browser-scripts/` → `<stateDir>/cn-browser-extensions/scripts/`；KISS 脚本自动替换 `__T3_CN_DEFAULT_BRIDGE_URL__` 占位符，两份托管脚本均不入 MIT 公开仓）。
  - `POST /v1/transcribe`（KISS 无字幕视频本机转写）：请求体 `{format:"wav",language,pageUrl,pageTitle?,audio(base64)}` 上限 2 MiB（超限 413），先过同一套内网／公司站屏蔽（命中返回 200 `skipped` 且 `segments:[]`），再写入系统临时目录下 `0600` 的 wav，调用 `haken --caller kiss-translator transcribe --file <wav> --language <auto|zh|en|ja|ko|yue，缺省 en> --json`，返回 `{segments:[{start,end,text}]}`（秒）；临时目录成败都删。同一时间只跑一个，忙时 429 `transcribe_busy`；超时 120s 先 SIGTERM（让 haken 转发给助手、释放 ASR 租约）再 5s 后 SIGKILL，504 `transcribe_timeout`；haken 未装 503 `haken_missing`，haken 非零退出 503 并透传其 `error_code`（如语音开关关闭的 `read_denied`，否则 `transcribe_failed`），输出不是含 `segments` 的 JSON 时 502 `haken_bad_output`。音频只在本机临时文件和本机 haken 之间流转。
  - `POST /v1/dub`（KISS 中文配音）：与手机桥同形，`{text,voice}` → `{audio: base64 wav}`，`voice` 忽略（本机只有一个音色），请求体 ≤ 8 KiB、文本 1～800 字，整个请求限 30 秒，页面放弃（断开连接）即中止对本机服务的请求并归还名额；本进程最多两句在途，超出的先等名额 2 秒再回 429。经与手机路由共用的 `packages/shared/src/browserDubTts.cn.ts` 调本机 `127.0.0.1:8017`：连接被拒才执行一次 `~/.local/bin/dub-tts start`，失败后冷却 60 秒；命令不存在 503 `dub_not_configured`。只有带令牌且带正文的请求会拉起服务，`/v1/health` 与脚本接口不会。
  - 复用 `browserStudyHttp.cn.ts` 同款 `haken` 可执行文件查找顺序（`T3CODE_CN_HAKEN_BIN` → `~/.local/bin/haken` → `PATH`）与内网／`ETECH` 公司站点屏蔽逻辑（只读 `<stateDir>/cn-auto-tags.json`，不写 `~/.t3/userdata`）。
- **工具栏入口与仪表盘集成**：
  - `apps/web/src/browser/extensions/BrowserExtensionsMenu.cn.tsx` 挂在 `apps/web/src/browser/companion/MoreMenu.cn.tsx`（未改上游 `PreviewView.tsx`），为单击拼图图标按钮：持久化账号单击直开（或切回已开的）Violentmonkey 仪表盘，无痕标签置灰并提示「无痕模式不支持扩展」。
  - `violentmonkeyApiShim.cn.ts` 在 Violentmonkey 仪表盘（`options/index.html`）的「已安装脚本」页顶部自动注入「本地脚本库」面板，调用本机桥 `GET /v1/scripts` 动态扫描 `~/.local/share/t3code-cn/browser-scripts/*.user.js`，并与 `GetData` 返回的已装脚本实时比对版本（展示「安装 / 更新 / 重装」按钮，点按即触发 Violentmonkey 原生 `ConfirmInstall` 安装确认页）。

## 上游挂载点

| 文件                                         | 改动                                                                             | 增删   |
| -------------------------------------------- | -------------------------------------------------------------------------------- | ------ |
| `packages/contracts/src/index.ts`            | 导出 `browserExtensions.cn.ts`                                                   | +1     |
| `packages/contracts/src/ipc.ts`              | 导入并在 `DesktopPreviewWebviewConfig` 增加可选 `extensionsCn`                   | +6     |
| `apps/desktop/src/preview/BrowserSession.ts` | 合并桥鉴权头进 `onBeforeSendHeaders`；`getSession` 挂载 `attachToSession`        | +9/-1  |
| `apps/desktop/src/preview/Manager.ts`        | 配置运行时路径；`navigate` 走定向放行；`setWindowOpenHandler` 拒绝未知扩展源     | +4/-2  |
| `apps/desktop/src/window/DesktopWindow.ts`   | `will-attach-webview` 拦截未知扩展源并为持久化分区传入 `--t3code-cn-bridge-url=` | +10/-1 |
| `apps/desktop/src/ipc/methods/preview.ts`    | `getPreviewConfig` 附带 `extensionsCn` 状态                                      | +2     |
| `apps/desktop/src/preview-pick-preload.ts`   | 导入 `BridgeUrlPreload.cn.ts`                                                    | +1     |
| `apps/desktop/vite.config.ts`                | 打包入口新增 `src/violentmonkey-api-shim.cn.ts`                                  | +8     |
| `scripts/build-desktop-artifact.ts`          | `DESKTOP_EXTRA_RESOURCES` 加入 `browser-extensions` 与 shim 文件                 | +8     |
| `vite.config.ts`                             | `fmt`/`lint` 忽略解压的 `violentmonkey-2.50.0/**` 第三方资源                     | +2     |
| `knip.jsonc`                                 | `apps/desktop` 登记 shim 入口并忽略 `violentmonkey-2.50.0/**`                    | +2     |

另有 fork 文件改动：`apps/web/src/browser/companion/MoreMenu.cn.tsx`（+2）。未触碰 `PreviewView.tsx`、`preload.ts`、`channels.ts`、`DesktopIpcHandlers.ts`、`packages/shared/src/preview.ts` 与 `apps/server/`。

## 撤回方式

- 整笔撤回：`git revert <本提交>`。
- 手工撤回：
  1. 删除 `apps/desktop/resources/browser-extensions/`、`apps/desktop/src/violentmonkey-api-shim.cn.ts`、`apps/desktop/src/preview/extensions/`、`apps/web/src/browser/extensions/`、`packages/contracts/src/browserExtensions.cn.ts`、`fork-notes/browser-extensions.cn.md`。
  2. 将上表 11 个上游文件及 `apps/web/src/browser/companion/MoreMenu.cn.tsx` 恢复至父提交版本。

## 同步上游时

- `BrowserSession.ts` 的 `onBeforeSendHeaders` 冲突取上游，再包一层 `BrowserExtensions.decorateBridgeRequestHeaders(...)`。
- `Manager.ts` 的 `navigate` 若更改 URL 校验入口，保持 `normalizeDesktopPreviewUrl` 仅放行已加载的 Violentmonkey ID。
- 回归命令：`vp test run apps/desktop/src/preview/extensions apps/desktop/src/preview/BrowserSession.test.ts apps/desktop/src/window/DesktopWindow.test.ts apps/web/src/browser/extensions`。

## 未覆盖与局限

- **完整打包版 DMG／App 内真机点击未验**：本轮仅完成单测、桌面 `vp pack` 产物校验、以及独立 Electron 44.10.1 临时 `userData` 实机探针（真实加载 Violentmonkey v2.50.0 + shim、打开 `options/index.html`、扩展背景页经本机桥调真实 `haken`、普通网页直连得 403）；打包后 `.app` 内从工具栏菜单点击安装 KISS `.user.js` 触发 Violentmonkey `confirm/index.html` 弹窗与跨页实际翻译高亮待打包联调验收。
- **远端环境（`tunnelLoopback === true`）**：当会话属于远端环境且开启 loopback 隧道时，浏览器分区的 `127.0.0.1` 流量会经 `LoopbackTunnel` 转发到远端，可能无法直达本机 `127.0.0.1:<bridgePort>`；当前方案面向本机桌面浏览（与划词学英语同边界）。
- **服务端无头标签与移动端**：工具栏入口仅在桌面原生 `<webview>` 标签显示；服务端推流标签与移动端不支持扩展。
- **扩展存储隔离**：Violentmonkey 的脚本与设置随 Electron 分区存储在各自账号的 `Partitions/<partition>/` 中，不同账号的已装油猴脚本互相独立；无痕模式不加载扩展。
- **转写首个分片可能超时**：冷加载 SenseVoice 实测约 100 秒，而 KISS 端单请求超时 60 秒，首个分片可能在 KISS 侧失败；桥会继续跑完并清理，期间 KISS 后续分片收到 429，模型热起来后单片一秒内返回。
- **转写能力探测只看文件**：health 的 `capabilities.transcribe` 不检查模型文件是否齐全，也不读 haken 的语音开关；开关关闭时 health 仍为 `true`，转写返回 503 `read_denied`。隐私屏蔽命中时 KISS 只拿到空 `segments`，看不到跳过原因。
- **MV2 生命周期**：Electron 44.10.1 加载 MV2 扩展会输出上游 Chromium 的 deprecation warning，但不影响加载与运行；未来 Electron 主版本若移除 MV2 需升级到 MV3 版本或评估兼容方案。

## 本地固化与持续维护

托管脚本库统一由总仓 `host/t3/userscripts/` 维护（`manifest.json`、`local/*.user.js`、`sync.mjs`），同步后落在 `~/.local/share/t3code-cn/browser-scripts/`（自动留最近 5 份 `.backups/` 备份），Violentmonkey 仪表盘内的「本地脚本库」面板会自动扫描该目录，新增或更新脚本无需重新打包 T3：

- 查状态：`node host/t3/userscripts/sync.mjs --status`
- 同步全部或单个脚本：`node host/t3/userscripts/sync.mjs --apply [id]`
- 查第三方锁定脚本上游更新：`node host/t3/userscripts/sync.mjs --check-upstream`
- 秒退某个脚本：`node host/t3/userscripts/sync.mjs --rollback <id>`

## 手机端

安卓浏览器面板经 `/api/cn/browser/userscripts` 取同一份脚本库，用轻量 GM 垫片注入，kiss 的翻译经 `/api/cn/browser/translate` 走电脑上的 haken，见 [x-panel.md](x-panel.md)。
