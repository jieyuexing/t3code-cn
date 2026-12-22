# 左侧定时任务面板

桌面端左侧栏头部的日历时钟图标（`CalendarClockIcon`，SSH 图标右边）打开一个面板，列出本机主环境的全部定时任务，包括没绑线程的。数据只来自 `serverEnvironment.scheduledTasksLive` 订阅，服务端有变化就推送，不轮询、没有刷新按钮。只列本机主环境，不汇总关联机器，不做手机端。

## 现行形态

- **入口与返回**：头部图标打开面板。面板标题行（返回、标题、「管理定时任务」跳设置页）放在侧栏固定头部里，列表滚动时不动；定时面板打开时固定头部只留这一行，其余子项隐藏。打开状态只在内存，刷新页面后回到会话列表。打开前先关掉 SSH 面板；SSH 面板打开时固定头部整体隐藏。
- **滚动位置**：面板和会话列表共用侧栏同一个滚动容器。打开时记下列表的 `scrollTop`，面板从顶部开始；关闭后下一帧还原。会话列表只加 `hidden`、不卸载。
- **红点**：头部图标右上角的 6px 红点表示已启用任务里有异常。异常 = 上次运行 `failed`，或带 `blockedByPolicy`。门控脚本没通过、错过时间点这类跳过，服务端只写日志不改状态，所以认不出来，也不算；运行本身没有超时状态。
- **分块**：只有「已启用」「已停用」。已启用里异常置顶，其余按 `nextRunAt` 升序，没有下次时间的排最后。已停用默认折叠，折叠状态只在内存；某块为 0 条时不显示。
- **状态点**：失败或被策略禁止红（已停用的任务也一样）；运行中蓝（`motion-safe` 呼吸）；排队中琥珀；成功绿；从未运行灰；已停用空心灰圈。颜色复用 `ThreadAutomationsPanel` 的 `STATUS_DOT_CLASS`（该文件只多了一个 `export`）。
- **第二行**：依次是「上次失败」（红）、策略原因（红）、「运行中 / 排队中」，再接周期；已启用、没被策略禁止且有下次时间时补「下次 …」；没绑线程补「未绑线程」。
- **点任务行**：已绑线程且本机读得到线程 → 跳该线程，面板保持打开；未绑线程或读不到 → 打开设置页该任务的编辑态。
- **行内操作**：悬停或键盘聚焦时才出现「立即运行」和启停开关，命令、权限、忙碌保护、失败 toast 与线程详情卡里的 Automations 一致（toast 标题沿用其上游词条）。Webhook 任务没有「立即运行」；运行中或排队中时「立即运行」禁用。
- **空、加载、失败**：没有数据时「正在读取…」；0 条任务时「还没有定时任务，去设置页新建」；订阅报错且没有数据时显示错误原文；有数据时照常显示列表。

## 挂载点

`apps/web/src/cn/scheduledTasks/` 放全部实现。`apps/web/src/components/Sidebar.tsx` 只有挂载点：三条 `cn/scheduledTasks` 导入、`scheduledOpen` 读取、头部 `SshSidebarToggle` 右边的 `ScheduledTasksSidebarToggle`、固定头部里的 `ScheduledTasksSidebarHeader` 与该 `SidebarGroup` 的隐藏类、会话列表 `hidden` 条件里的 `|| scheduledOpen`、面板渲染 `sshOpen ? SSH 面板 : scheduledOpen ? 定时面板 : null`。

## 验收

```sh
cd apps/web
vp test run src/cn/scheduledTasks
```

纯逻辑单测覆盖异常判定、排序和跳转目标。面板的尺寸、浅深色外观、悬停操作和实际跳转需要在真实桌面端核对。

## 撤回

1. 删除 `apps/web/src/cn/scheduledTasks/`。
2. 还原 `Sidebar.tsx` 里上述挂载点。
3. 还原 `ThreadAutomationsPanel.tsx` 里 `STATUS_DOT_CLASS` 的 `export`。
4. 删除本文件。
