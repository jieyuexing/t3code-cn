# macOS 会议与翻译

在 T3 桌面版打开「设置 → 会议与翻译」（`/settings/haken`）。「会议」按需读取录制状态、逐字稿和纪要，「翻译」支持中英互译，「系统工具」打开本机设置与划词工具。独立签名的 `app.haken.menu` 承载 T3 菜单栏托盘、采集权限和录制控制。单独退出或重启 T3 主窗口不应中断录制。

## 数据边界

- 五个桌面调用沿用 `DesktopIpc.layer` 的主窗口和主框架校验，仅在 macOS 下执行。没有给服务端、Agent 或手机增加接口。T3 不保存会议正文和译文，不轮询会议。若用户启用「自定义前端」并信任某个远端地址，该页面运行在主窗口内，同样可调用这组桌面 IPC（参见 `docs/user/custom-frontends.md`）。
- 列表和详情通过本机 `haken --caller t3-desktop meeting list|get` 读取，沿用已有读取开关和审计。返回 `read_denied` 时清空列表和正文。拒读清理只在下一次读取或离开页面时触发；仅在 haken 侧关闭开关时，页面上已显示的内容会保留至下次操作或离开页面。录制状态单独使用 `meeting status`，不带 `--caller`。录制、音源与字幕在托盘中操作。
- 逐字稿直接显示受控返回的 `body`。`structured` 是采集信息，不作为纪要解析。模型纪要从 `body` 按 `summary.schema.json` 解析 `summary`、`topics`、`decisions`、`action_items`、`open_questions`、`key_statements` 和可选 `terms`，主进程仅返回字段键并由渲染层本地化标题。出现未知非空字段或无法解析的内容时始终显示提示，不向界面传递原始 JSON。遇到退出码 4（`store_migration_required`）时提示升级或迁移，不自动执行迁移。
- 识别旧版 haken 时，除退出码 3 与已知版本错误码外，退出码 2 也会检查 `haken --json` 输出到 stdout JSON 的 `error`（不回显原文）。
- 用户点「翻译」后，文本通过标准输入交给本机 `haken study compose --json` 或 `haken study lookup --json`，具体模型和网络请求取决于本机 haken 配置。中转英用 `mode: "to_en"`（按口语 X 帖子口吻输出，可选原文栏用于填入正在回复或引用的帖子），英转中用 `record: false`。不将语气标签当作译文。手动翻译同一时间最多运行一条；改动输入、上下文或方向即清空旧结果并丢弃在途响应，切页保留草稿与忙碌状态。浏览器划词和脚本设置仍由 `/settings/browser` 管理。
- 系统工具只允许 `packages/contracts/src/hakenDesktop.cn.ts` 列举的四个设置页和八个工具页。拒绝额外路径、查询、片段、录制命令和安装操作。旧版 haken 不响应 `haken://settings/*` 设置链接（系统接受链接后会被忽略且不报错），原生组件必须先或同步部署后再开放本页；仍可从菜单栏进入对应工具。

## 上游挂载点

- `packages/contracts/package.json`（新增 `./hakenDesktop.cn` 子路径导出）
- `packages/contracts/src/ipc.ts`（`DesktopBridge` 新增可选 `haken?`）
- `apps/desktop/src/ipc/channels.ts`、`apps/desktop/src/ipc/DesktopIpcHandlers.ts`、`apps/desktop/src/preload.ts`
- `apps/web/src/components/settings/{SettingsSidebarNav.tsx,settingsSearch.ts}`、`apps/web/src/routeTree.gen.ts`
- `fork-notes/settings-panels.md`
