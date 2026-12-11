# fork 定制在设置页的露出

用户 12-11「我希望这些定制化的功能在这个面板里都能有体现 而不是我们私自修改藏起来」。fork 扩大了含义或默认就开的行为，在设置页都要看得到。

## 放在哪

| 定制                                      | 位置                                                                | 形态                                    |
| ----------------------------------------- | ------------------------------------------------------------------- | --------------------------------------- |
| Prompt suggestions 还管上下文顾问与快捷条 | 该开关下方（`status` 槽）；`/settings/assistant` 顶部「顾问总开关」 | 说明；当前值只读                        |
| 派活均衡、派活档位、跨机器分流            | `/settings/assistant`「派活与额度」                                 | 只读，读 `GET /api/cn/status`           |
| 划词学英语                                | 浏览器 › Browsing                                                   | 开关、可逐个移除的屏蔽网站清单、⌥E 说明 |
| 油猴与 haken 翻译桥                       | 浏览器 › Browsing                                                   | 只读状态，仅桌面版                      |
| Prompt Refiner                            | 键位 › `composer.refine`                                            | 可改键，默认 `mod+shift+y`              |
| Antigravity 闲置压缩                      | Compact idle threads 下方（`status` 槽）                            | 说明                                    |
| 回合速率                                  | 通用 › Display                                                      | 开关，默认开                            |
| 实时分段汇总                              | 聊天 › Activity                                                     | 开关，默认开                            |
| `t3.json` 的 `disableCheckpoints`         | 项目页「检查点」                                                    | 只读，按检出显示                        |

## 口径

- 组件、文案与本机开关在 `apps/web/src/cn/settings/`。文案按 `useLocale()` 切中英，放 `copy.cn.ts`，不进上游词表；只有键位标签和 refiner 提示两条进了 11 份上游词表。
- 来源是 `universe render` 生成的文件或 `t3.json` 的项只读，不做开关。服务端状态由 `apps/server/src/http/cnStatusHttp.cn.ts` 提供，需 `diagnostics:read`。
- 显示类开关存本机 `localStorage`（`t3code-cn:show-turn-speed:v1`、`t3code-cn:show-live-step-digest:v1`），默认开，关掉即上游原样。
- 说明挂在 `SettingsRow` 的 `status` 槽，不改上游 description 原文，避免改动词表键。

## 同步上游时

- 上游接线都是 1 行挂载或 1 行 import：`SettingsPanels.tsx`（`CnSlots.*`）、`LabsSettingsPanel.tsx`、`IntegrationsSettings.tsx`、`ProjectSettingsPanel.tsx`、`TimelineWorkGroupRows.tsx`（开关 hook 和条件各 1 处），键位三处见 `prompt-assistant.md`。
- 上游 #53066 把 Prompt suggestions 挪到 Threads 并默认开：冲突时取上游，把 `status={<PromptSuggestionsNote />}` 挂到新位置；文案没写它在哪个页面，不用改。
- 派活被拒或改派的原因只在工具返回里，没有落盘，所以设置页不显示最近事件。
