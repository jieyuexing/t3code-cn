// 自用版预设。Yuezhan 公开安卓包在 Metro 解析阶段整文件换成 ownerPresets.public.cn.ts（见
// metro-yuezhan.cn.cjs），这里的内容不会进那个包；引用方只能用相对路径导入。

import type { MessageResolver } from "../i18n/messages";

export interface OwnerPresets {
  /** 把提示文字里的 `{tool}` 换成电脑端查词工具的称呼。 */
  readonly studyText: (text: string, resolve: MessageResolver) => string;
  /** 查词工具本身出错的错误码，第一个捕获组是故障种类。 */
  readonly studyFaultPattern: RegExp;
  /** 允许调用本机配音桥的网页脚本 id。 */
  readonly dubScriptPattern: RegExp;
}

export const ownerPresets: OwnerPresets = {
  studyText: (text) => text.replace("{tool}", "haken"),
  studyFaultPattern: /^haken_(missing|outdated|timeout)$/,
  dubScriptPattern: /^kiss-translator-haken$/,
};
