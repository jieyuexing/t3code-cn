// 自用版预设。Yuezhan 公开安卓包在 Metro 解析阶段整文件换成 ownerPresets.public.cn.ts（见
// metro-yuezhan.cn.cjs），这里的内容不会进那个包；引用方只能用相对路径导入。

import type { MessageResolver } from "../i18n/messages";

export interface OwnerPresets {
  /** 移除后仍要保留后台公司资料保护的标签；null 表示以服务端下发的无匹配规则项为准。 */
  readonly protectedTag: string | null;
  readonly suggestedTags: ReadonlyArray<string>;
  readonly autoTagRules: ReadonlyArray<{
    readonly tag: string;
    readonly pattern: RegExp;
    readonly scope: "title" | "project" | "titleAndProject" | "titleProjectAndPr";
  }>;
  /** 匹配到的项目是总工作区，不拿它的名字打标签。 */
  readonly rootProjectPattern: RegExp | null;
  /** 把提示文字里的 `{tool}` 换成电脑端查词工具的称呼。 */
  readonly studyText: (text: string, resolve: MessageResolver) => string;
  /** 查词工具本身出错的错误码，第一个捕获组是故障种类。 */
  readonly studyFaultPattern: RegExp;
  /** 允许调用本机配音桥的网页脚本 id。 */
  readonly dubScriptPattern: RegExp;
}

export const ownerPresets: OwnerPresets = {
  protectedTag: "ETECH",
  suggestedTags: ["ETECH", "T3", "总仓", "定时", "开源", "游戏", "写作", "紧急"],
  autoTagRules: [
    {
      tag: "T3",
      scope: "titleProjectAndPr",
      pattern: /(?<![a-z0-9])(?:t3|t3code|pluginradar)(?![a-z0-9])|t3\s+code/i,
    },
    {
      tag: "总仓",
      scope: "title",
      pattern: /(?<![a-z0-9])(?:universe|workspaces)(?![a-z0-9])|总仓|台式机|多机/i,
    },
    {
      tag: "定时",
      scope: "title",
      pattern:
        /定时任务|定时会话|每日同步|巡检|周检|日检|[（(](?:每[天日周月]|工作日)|一次性[）)]|(?<![a-z0-9])cron(?![a-z0-9])/i,
    },
    {
      tag: "开源",
      scope: "titleAndProject",
      pattern:
        /(?<![a-z0-9])(?:haken|modelpace|inline-brief|page-imagery|fork-guard|pluginradar)(?![a-z0-9])|开源/i,
    },
    {
      tag: "游戏",
      scope: "titleAndProject",
      pattern: /(?<![a-z0-9])(?:game-planet|party-play)(?![a-z0-9])|游戏|汴梁|像素/i,
    },
    {
      tag: "写作",
      scope: "titleAndProject",
      pattern: /(?<![a-z0-9])writing(?![a-z0-9])|写作|读书|博客|X\s*运营/i,
    },
  ],
  rootProjectPattern: /(?<![a-z0-9])(?:jieyuexing-universe|universe)(?![a-z0-9])/i,
  studyText: (text) => text.replace("{tool}", "haken"),
  studyFaultPattern: /^haken_(missing|outdated|timeout)$/,
  dubScriptPattern: /^kiss-translator-haken$/,
};
