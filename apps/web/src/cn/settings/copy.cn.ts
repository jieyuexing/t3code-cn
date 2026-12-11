/* oxlint-disable t3code/no-untranslated-copy -- fork-only copy, kept out of upstream catalogs so syncs never conflict */
import { useLocale } from "gt-react";

import type { HakenStatus } from "../../browser/study/browserStudyStore.cn";

interface CnSettingsCopy {
  readonly on: string;
  readonly off: string;
  readonly loading: string;
  readonly unreachable: string;
  readonly desktopOnly: string;

  readonly turnSpeedTitle: string;
  readonly turnSpeedDescription: string;
  readonly liveStepDigestTitle: string;
  readonly liveStepDigestDescription: string;

  readonly promptSuggestionsNote: string;
  readonly advisorSectionTitle: string;
  readonly advisorSwitchTitle: string;
  readonly advisorSwitchDescription: string;
  readonly advisorSwitchSaveFailed: string;
  readonly idleCompactionAntigravityNote: string;

  readonly dispatchSectionTitle: string;
  readonly dispatchBalancerTitle: string;
  readonly dispatchBalancerDescription: (bridgeFile: string) => string;
  readonly dispatchNotConfigured: string;
  readonly dispatchConfigTitle: string;
  readonly dispatchConfigMissing: string;
  readonly dispatchLeadTitle: string;
  readonly dispatchLeadDescription: (tiers: string) => string;
  readonly dispatchLeadUnknown: string;
  readonly multiDeviceTitle: string;
  readonly multiDeviceDescription: (respects: boolean | null, clientOn: boolean) => string;
  readonly dispatchEventsNote: string;

  readonly studyTitle: string;
  readonly studyDescription: string;
  readonly studyBlockedTitle: string;
  readonly studyBlockedEmpty: string;
  readonly studyBlockedRemove: (host: string) => string;
  readonly extensionsTitle: string;
  readonly violentmonkey: (loaded: boolean) => string;
  readonly haken: (status: HakenStatus | null) => string;
  readonly translateScripts: (kiss: boolean, x: boolean) => string;

  readonly checkpointsTitle: string;
  readonly checkpointsOn: string;
  readonly checkpointsOff: string;
}

const EN: CnSettingsCopy = {
  on: "On",
  off: "Off",
  loading: "Loading…",
  unreachable: "Could not read this from the server.",
  desktopOnly: "Available in the desktop app.",

  turnSpeedTitle: "Show turn speed",
  turnSpeedDescription:
    "Show the measured output speed under each finished reply and in the thread details card.",
  liveStepDigestTitle: "Summarize steps while working",
  liveStepDigestDescription:
    "Under a running turn without a todo list, tally the tool calls since the last message, such as “Ran 2 commands”.",

  promptSuggestionsNote:
    "This turns each provider's own next-prompt prediction on or off. The context advisor has its own switch under Assistant. The composer's quick replies show while either one is on; Tab fills the first one.",
  advisorSectionTitle: "Context advisor",
  advisorSwitchTitle: "Run the context advisor",
  advisorSwitchDescription:
    "After every finished turn, a tier-1 model reads the conversation and suggests next steps as quick replies in the composer. Each run uses quota. While it runs, it replaces each provider's own prediction.",
  advisorSwitchSaveFailed: "Could not save the switch.",
  idleCompactionAntigravityNote:
    "Antigravity threads follow this too: unless it is Never, an idle Antigravity thread over 200,000 tokens is sent /compact 55–60 minutes after its last run, without asking when you return.",

  dispatchSectionTitle: "Dispatch and quota",
  dispatchBalancerTitle: "Model balancing",
  dispatchBalancerDescription: (bridgeFile) =>
    `Moves delegate_task and scheduled task targets to models with quota left, and checks dispatch tiers. Read from ${bridgeFile}, written by universe render.`,
  dispatchNotConfigured: "Not configured",
  dispatchConfigTitle: "Dispatch policy",
  dispatchConfigMissing: "No dispatch policy file.",
  dispatchLeadTitle: "Who may dispatch",
  dispatchLeadDescription: (tiers) =>
    `Only threads on ${tiers} models may call delegate_task, t3_thread_launch, or create_threads.`,
  dispatchLeadUnknown: "No lead tier in the policy, so every thread may dispatch.",
  multiDeviceTitle: "Spread across machines",
  multiDeviceDescription: (respects, clientOn) =>
    respects === null
      ? "Off in the dispatch policy."
      : respects
        ? `Follows the Load balancing switch in Connections, which is ${clientOn ? "on" : "off"}.`
        : "Runs regardless of the Load balancing switch in Connections.",
  dispatchEventsNote:
    "Why a dispatch was refused or moved shows only in that tool call's result; it is not kept here.",

  studyTitle: "Look up words while browsing",
  studyDescription:
    "Select an English word or phrase in the browser to look it up with haken and save it. Press ⌥E with text selected or a text field focused to write it in English.",
  studyBlockedTitle: "Sites without lookup",
  studyBlockedEmpty: "None. Turn lookup off for a site from the browser's AI menu.",
  studyBlockedRemove: (host) => `Look up words on ${host} again`,
  extensionsTitle: "Userscripts and translation bridge",
  violentmonkey: (loaded) =>
    loaded
      ? "Violentmonkey is loaded in browser tabs."
      : "Violentmonkey is not loaded in browser tabs yet.",
  haken: (status) =>
    status === "ok"
      ? "haken is ready for lookups and translation."
      : status === "haken_missing"
        ? "haken is not installed on this machine."
        : status === "haken_outdated"
          ? "haken is too old; update it."
          : "haken has not been checked yet.",
  translateScripts: (kiss, x) =>
    `Translation userscripts: kiss-translator ${kiss ? "served" : "missing"}, X translator ${x ? "served" : "missing"}.`,

  checkpointsTitle: "Checkpoints",
  checkpointsOn: "On. Each turn records a Git checkpoint for reverting and per-turn diffs.",
  checkpointsOff:
    "Off: this checkout's t3.json sets disableCheckpoints, so reverting to an earlier turn and per-turn diffs are unavailable. Edit the file to change it.",
};

const ZH: CnSettingsCopy = {
  on: "开",
  off: "关",
  loading: "读取中…",
  unreachable: "无法从服务端读取。",
  desktopOnly: "仅桌面版可用。",

  turnSpeedTitle: "显示回合速率",
  turnSpeedDescription: "在每条完成的回复下方和会话详情卡里，显示实测的输出速率。",
  liveStepDigestTitle: "进行中显示分段汇总",
  liveStepDigestDescription:
    "回合进行中、没有待办清单时，在实时行下汇总上一条消息之后的工具调用，例如“运行了 2 条命令”。",

  promptSuggestionsNote:
    "这一项只开关各 provider 自带的下一句预测。上下文顾问在「助手」页有自己的开关。两者任一打开，输入框都会显示快捷条，Tab 键填入第一项。",
  advisorSectionTitle: "上下文顾问",
  advisorSwitchTitle: "运行上下文顾问",
  advisorSwitchDescription:
    "每个回合结束后，用 T1 档模型读一遍对话，把下一步建议放进输入框快捷条。每次都耗额度。运行时会取代各 provider 自带的预测。",
  advisorSwitchSaveFailed: "开关没有保存成功。",
  idleCompactionAntigravityNote:
    "Antigravity 线程也跟这一项：只要不是「从不」，闲置的 Antigravity 线程超过 200,000 token 时，会在最后一次运行结束后第 55–60 分钟自动发送 /compact，回来时不会弹窗询问。",

  dispatchSectionTitle: "派活与额度",
  dispatchBalancerTitle: "模型均衡",
  dispatchBalancerDescription: (bridgeFile) =>
    `把 delegate_task 和定时任务的目标改派到还有额度的模型，并检查派活档位。读取 ${bridgeFile}，由 universe render 生成。`,
  dispatchNotConfigured: "未配置",
  dispatchConfigTitle: "派活策略",
  dispatchConfigMissing: "没有派活策略文件。",
  dispatchLeadTitle: "谁能派活",
  dispatchLeadDescription: (tiers) =>
    `只有使用 ${tiers} 档模型的会话能调用 delegate_task、t3_thread_launch、create_threads。`,
  dispatchLeadUnknown: "策略里没有主控档位，所有会话都能派活。",
  multiDeviceTitle: "跨机器分流",
  multiDeviceDescription: (respects, clientOn) =>
    respects === null
      ? "派活策略里已关闭。"
      : respects
        ? `跟随「连接」里的 Load balancing 开关，当前为${clientOn ? "开" : "关"}。`
        : "不看「连接」里的 Load balancing 开关，始终运行。",
  dispatchEventsNote: "派活被拒或被改派的原因只出现在那次工具调用的返回里，这里不留记录。",

  studyTitle: "划词学英语",
  studyDescription:
    "在浏览器里选中英文单词或短语，用 haken 查词并收进生词本。选中文字或点进输入框后按 ⌥E，可把内容写成英文。",
  studyBlockedTitle: "不弹划词的网站",
  studyBlockedEmpty: "暂无。可在浏览器 AI 菜单里勾选「此网站不弹」。",
  studyBlockedRemove: (host) => `在 ${host} 恢复划词`,
  extensionsTitle: "油猴脚本与翻译桥",
  violentmonkey: (loaded) =>
    loaded ? "Violentmonkey 已在浏览器标签页加载。" : "Violentmonkey 尚未在浏览器标签页加载。",
  haken: (status) =>
    status === "ok"
      ? "haken 可用，能查词和翻译。"
      : status === "haken_missing"
        ? "本机未装 haken。"
        : status === "haken_outdated"
          ? "haken 版本过旧，请更新。"
          : "还没检查 haken。",
  translateScripts: (kiss, x) =>
    `翻译脚本：kiss-translator ${kiss ? "已提供" : "缺失"}，X 翻译 ${x ? "已提供" : "缺失"}。`,

  checkpointsTitle: "检查点",
  checkpointsOn: "开。每个回合都会记录 Git 检查点，用于撤回和按回合对比改动。",
  checkpointsOff:
    "关：此检出的 t3.json 设置了 disableCheckpoints，不能撤回到之前的回合，也看不到按回合的改动对比。要改请编辑该文件。",
};

export function useCnSettingsCopy(): CnSettingsCopy {
  return useLocale()?.toLowerCase().startsWith("zh") ? ZH : EN;
}
