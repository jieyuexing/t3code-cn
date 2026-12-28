# 固定目录（网页和桌面侧栏）

用法见 [thread-sidebar.md](../docs/user/thread-sidebar.md) 的 “Fixed directory”。

## 现行规则

- 「设置 → 外观 → 侧栏会话行 → 列表与分组」里的「固定目录」，默认开，每台设备各自保存。
- 打开时没有「工作中」分区。会话开始、等待、结束、出错只改行尾状态，不改顺序和所在的组。手动拖动排序照旧。
- 列表面板里只对「工作中」起作用的开关在固定目录打开时置灰。
- 不改上游「工作中分组」设置的存值，只是打开固定目录时不读它。
- 项目文件夹视图里不再按发送时间或状态重排会话，只按手动顺序。
- 组内行缩进，并用一条 1px 的淡竖线连到组头：线对准组箭头中心，嵌套子组逐级缩进、逐级画线，研究线再缩一层。
- 组员标题左缘比没有图标的组名靠右 6px（默认界面字号）。组头有图标时组员不再右移，各组的组员左边缘一致。
- 最外层组连同子组只有一个项目时，组员行不画项目图标；跨项目时整棵树都保留，图标放在缩进位置，不占箭头那一列。
- 未分组的行、收起组头的状态显示沿用原样。

## 回退

关掉开关即回到原来的行为：「工作中」分区按「工作中分组」设置出现，组整组跟着走，没有竖线和缩进。开关存在浏览器本地键 `t3code.cn.sidebarListOptionsOff`（记的是被关掉的项，这里是 `fixedTree`）。

## 代码落点

- `apps/web/src/components/sidebar/sidebarFixedTree.cn.tsx`：缩进、竖线和项目图标的判定。
- `sidebar/sidebarListOptions.cn.ts`：开关。
- `Sidebar.tsx`、`sidebar/SidebarThreadRow.tsx`、`sidebar/SidebarThreadGroup.tsx`、`cn/researchThreads/ResearchThreadRows.cn.tsx` 只接线。
- 测试：`components/Sidebar.fixedTree.cn.browser.test.tsx`。
- 手机端和服务端没有改动。

## 同步上游时看这几处

- 组内行带 `content-visibility: auto`，会裁掉越出行框的内容。所以每行自己画一段线，并用 `-mb-px pb-px` 盖住下方 1px 的列表间隙；拖动时 `Sidebar.drag.ts` 的 `treeRows` 扣掉同样的 1px，两处要一起改。上游改列表间隙、行内边距或组头箭头尺寸时，要重新对位。
- 上游新增“按状态挪位置”的逻辑时，要在固定目录打开时一并停掉。现在停掉的入口是 `workingShelfEnabled` 和 `partitionSidebarThreads` 里的排序。
- 默认开固定目录后，上游假定有「工作中」分区的浏览器测试要先把 `fixedTree` 记进关闭项。
- 列表开关新增一项，数开关个数的测试要跟着改。

## 已知限制

- 项目文件夹视图里，文件夹本身的顺序仍跟「项目排序」设置；要固定得设为手动。
- 暂停中的会话因失败或提问醒来时，仍会回到 **Active**。
- 收起组头的状态不含研究线。
- 「设置 → 通用」里的「工作中分组」仍可点，但不生效，只在固定目录的说明里写明。
- 缩进按 rem 计，界面字号放大时标题与组名的偏移等比变大。

## 后续

- 收起派出任务的行。
- 去掉「研究线」标题行。
- 暂停的会话原位保留。
- 目录席位。
