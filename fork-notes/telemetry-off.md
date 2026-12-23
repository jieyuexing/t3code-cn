# 默认关闭产品使用数据上报

fork 构建默认不向官方 `ingest.t3.codes` 发产品使用事件（用户 11-19 选“默认关”，12-23 上游改成三档后再次确认“继续默认关”）。想开时在「设置 → 通用 → 隐私与遥测」选精简或完整。README 的 “cn build” 段对外写明。

## 做法

- 上游自 #56412 起有三档：关闭、精简（上游默认）、完整。fork 只改一处：`packages/contracts/src/settings.ts` 的 `DEFAULT_TELEMETRY_TIER` 由 `"minimal"` 改为 `"off"`。服务端、桌面、网页都从这个常量取默认值。
- 没存过选择的设置文件按关闭处理；已在设置里选过的档位照用。
- 环境变量优先级沿用上游：`T3CODE_TELEMETRY_TIER` 与 `T3CODE_TELEMETRY_ENABLED=true` 仍可开启，后者把关闭变成精简；`DO_NOT_TRACK` 与 `T3CODE_TELEMETRY_ENABLED=false` 会锁成关闭。
- 欢迎页说明在自有文件 `apps/web/src/state/telemetryNotice.cn.ts`。
- 同步冲突时：取上游，再保住这个常量；上游测试里断言默认为精简的几处（`AnalyticsService.test.ts` 的测试台、`serverSettings.test.ts` 的首次运行）跟着改。
- 测试在 `apps/server/src/telemetry/AnalyticsService.cn.test.ts`：默认不发、设置选精简后发、环境变量显式开启仍发、桌面登录 shell 答复里没有变量时保持关闭。

## 盘点（会向官方发使用数据的路径）

- 服务端 `AnalyticsService`（经 `ingest.t3.codes`）与桌面、网页的错误和性能上报：都看档位，默认关闭。
- 中继连接追踪（服务端 `apps/server/src/cloud/publicConfig.ts`、桌面 `apps/desktop/src/ipc/methods/window.ts`、网页 `apps/web/src/cloud/publicConfig.ts`）：档位为关闭时不发；另外要构建时烘进 Axiom 令牌才会发，fork 的构建仓 `build.yml` 不设。
- 手机端没有档位，用量事件由所连电脑按那台的档位发。手机自己的崩溃与连接追踪另有开关（设置 → 关于 → 诊断），fork 没改。
- 桌面端 `DesktopTelemetryPublisher` 等是本机主机采样，不出本机。
