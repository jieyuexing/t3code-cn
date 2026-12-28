import type { OwnerPresets } from "./ownerPresets.cn";

// Yuezhan 公开安卓包用的预设：不内置任何分类规则或私有工具名，只留通用行为。
export const ownerPresets: OwnerPresets = {
  protectedTag: null,
  suggestedTags: ["紧急"],
  autoTagRules: [],
  rootProjectPattern: null,
  studyText: (text) => text.replace(/ ?\{tool\} ?/, "查词工具"),
  // 讲解、改写、翻译各有自己的超时提示，不能当成工具故障。
  studyFaultPattern: /^(?!explain_|compose_|translation_)[a-z]+_(missing|outdated|timeout)$/,
  // 只认上游公开脚本的精确名称，同前缀的其他脚本不放行。
  dubScriptPattern: /^kiss-translator$/,
};
