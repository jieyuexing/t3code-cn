# 手机端拍照附件

手机端会话输入框的「+」附件菜单多一项「拍照」：调起系统相机拍一张，照片作为图片附件进当前草稿，和相册选图共用一条附件流水线：转 JPEG、10 MB 上限、每条消息的附件数量上限、持久化到草稿附件目录。上游讨论 pingdotgg/t3code discussions/7931 是同一需求。fork 先做，上游合入后退回上游版本，见下文「撤回」。

## 来源

上游开放 PR pingdotgg/t3code#48608（Theo 接手 #48030，标 `staged-for-store`，本文写成时 CONFLICTING 未合）是要保留的那版；#48986、#48309、#48030、#39748、#28390、#12108 均已关。fork 照搬它的做法与对外命名，取自头提交 `7499f742ee`，把逻辑挪进 `.cn.ts`：

- 名字逐字一致：`takeComposerPhoto`、`onTakeDraftPhoto`、`onTakePhoto`，菜单项 `{ id: "camera", title: msg("Take Photo"), image: "camera" }`，英文文案与 11 种语言译文从该 PR 原样摘取。
- 权限两步：先 `getCameraPermissionsAsync`。未授权且系统还能问，就 `requestCameraPermissionsAsync`。系统不再询问（`canAskAgain` 为 false）时弹「需要相机权限」，带「打开设置」。
- **与 #48608 唯一的行为差异**：#48608 在系统弹窗里当次点「拒绝」后静默返回；fork 按用户要求「被拒时给出提示」，当次拒绝也弹同一个「需要相机权限」窗。退回上游版本后这一条随上游变回静默。
- iOS 模拟器没有相机，UIKit 被要相机会直接结束进程，所以先用 `expo-device` 判模拟器，报「此设备上的相机不可用」。
- 相机抛错按报错文字分成「相机不可用」与「无法打开相机」两种提示。整段过程持有 `beginForegroundHandoff`（安卓权限弹窗和相机 intent 都会报后台），并有防连点标志。
- 拍到的原图和转出的 JPEG 都是临时文件，结束后删掉；草稿在拍照期间被丢弃（`acceptSelection` 为 false）时照片不入草稿。

## 文件

fork 自有：

- `apps/mobile/src/lib/composerCamera.cn.ts`：`takeComposerPhoto`。
- `apps/mobile/src/state/composerCameraAction.cn.ts`：`createTakeDraftPhoto`，用附件 hook 自己的 `withDraftOperation`、`append`、`report` 拼出 `onTakeDraftPhoto`，含永久拒绝时的设置引导。
- `apps/mobile/src/features/threads/composerAttachmentMenu.cn.ts`：菜单项排序，「拍照」排在「相册」后；服务端不支持文件时去掉「选择文件」。
- 三份 `.cn.test.ts`：拍照流程（`composerCamera.cn.test.ts`）、拒绝弹窗与「打开设置」（`composerCameraAction.cn.test.ts`）、菜单排序。

## 上游接线

| 文件                                                            | 改动                                                                                                                       |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `apps/mobile/app.config.ts`                                     | 抽 `CAMERA_PERMISSION`（扫配对码＋拍照附件），`expo-camera` 与 `expo-image-picker` 两个插件共用；+4/-1，与 #48608 逐字一致 |
| `apps/mobile/app.config.test.ts`                                | 两插件共用一条相机文案的断言；+21，与 #48608 逐字一致                                                                      |
| `apps/mobile/src/lib/composerImages.ts`                         | `ownedComposerImageAttachment` 加 `export`；+1/-1                                                                          |
| `apps/mobile/src/state/use-composer-attachment-actions.ts`      | 导入、一行 `createTakeDraftPhoto(...)`、返回值多 `onTakeDraftPhoto`；+3                                                    |
| `apps/mobile/src/state/use-thread-composer-state.ts`            | 解构与返回各多一项；+2                                                                                                     |
| `apps/mobile/src/features/threads/ThreadRouteScreen.tsx`        | 透传；+1                                                                                                                   |
| `apps/mobile/src/features/threads/ThreadDetailScreen.tsx`       | prop 类型与透传；+2                                                                                                        |
| `apps/mobile/src/features/threads/ThreadComposer.tsx`           | prop 类型与透传；+2                                                                                                        |
| `apps/mobile/src/features/threads/NewTaskDraftScreen.tsx`       | 新任务草稿解构与透传；+2                                                                                                   |
| `apps/mobile/src/features/threads/ComposerAttachmentButton.tsx` | 可选 `onTakePhoto`，菜单项改由 `composerAttachmentMenuActions` 给，只剩一项时点「+」直接开相册（与上游原行为一致）；+11/-3 |
| `apps/mobile/src/i18n/translations/*.json`                      | 4 个新键追加在末尾（另两条「需要相机权限」「…打开设置以启用」已存在）；各 +5/-1                                            |

`onTakePhoto` 在按钮上是可选的，没传的入口（问题回答附件 `QuestionAttachments`）保持上游原样。#48608 把按钮的这个 prop 设为必填，也给问题附件接了拍照。

## 原生配置

`app.config.ts` 改了相机用途说明，iOS `NSCameraUsageDescription` 与安卓原生指纹随之变化，**必须重出包**，OTA 不生效。`APP_VARIANT=production expo config --type introspect` 已核对：iOS 文案为新串；安卓权限含 `android.permission.CAMERA`（`expo-camera` 原本已声明），不在 `blockedPermissions` 里。没有新增权限，也没有新增 npm 依赖（`expo-image-picker`、`expo-camera`、`expo-device` 都是已装的）。

## 局限

- 只拍照，不录像。
- 问题回答附件（`QuestionAttachments`）没接，审阅评论附件、`apps/mobile-nitro` 也没接。
- 安卓拍照期间若系统回收了 App 进程，回来后照片会丢（没有处理 `getPendingResultAsync`），需要重拍。
- 服务端不支持文件附件时，「+」原本直接开相册，现在弹出「相册／拍照」两项菜单。
- 拒绝提示与「打开设置」的调用有单测；相机快门、系统权限弹窗、跳转设置后授权回来能否用，只有上游 PR 的模拟器记录，本 fork 未在真机实点。
- `docs/user/composer.md` 没跟着改（#48608 改了一行），随上游合入再说。

## 撤回

- **上游合入 #48608 后**：同步冲突时上表文件一律取上游，删掉三个 `.cn.ts` 与三份 `.cn.test.ts`，`ownedComposerImageAttachment` 的 `export` 随上游。译文键相同，冲突取上游即可。
- **只想先藏起入口**：`ThreadComposer.tsx` 不再给 `ComposerAttachmentButton` 传 `onTakePhoto`，菜单就回到上游两项。权限文案改动无害，可留。
- **整笔撤回**：`git revert` 本次提交。
