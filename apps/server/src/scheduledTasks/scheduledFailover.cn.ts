// 工具输出自带的错误前缀直接排除，避免工具里的配额/过期字样触发换号。
const TOOL_ERROR_PREFIX_RE =
  /^(?:tool\s+(?:error|call\s+failed)|bash\s+command|command\s+(?:failed|exited)|mcp\s+tool)\b/i;

// 订阅失效或未开通（避开 RPC/webhook 流订阅断开与普通账单逾期报错）
const SUBSCRIPTION_FAILURE_RE = [
  /(?:can't|cannot)\s+use\s+your\s+(?:[a-z0-9_-]+\s+)?subscription\b/i,
  /\b(?:your|active|paid|claude|codex|chatgpt|antigravity|google|account)\s+(?:subscription(?:\s+plan)?|plan)\s+(?:has\s+)?(?:ended|expired|lapsed|been\s+(?:canceled|cancelled)|is\s+(?:inactive|suspended|past\s+due))\b/i,
  /\b(?:no\s+active\s+subscription|requires?\s+an?\s+(?:eligible|active)\s+(?:[a-z0-9._-]+\s+)?subscription)\b/i,
  /\bSUBSCRIPTION_REQUIRED\b/,
];

// 额度或余额耗尽（排除磁盘/存储配额和裸 429 瞬时限流）
const NON_PROVIDER_QUOTA_RE =
  /\b(?:disk|storage|file(?:system)?|inode|mailbox|bucket|table|drive)\s+quota\b/i;
const QUOTA_FAILURE_RE = [
  /\b(?:insufficient_quota|quotaExceeded|subscription_sharing_(?:workplace_individual_)?usage_limit_exceeded)\b/i,
  /\bQUOTA_EXHAUSTED\b/,
  /\bsubscription\s+quota\s+(?:has\s+been\s+)?(?:exhausted|exceeded)\b/i,
  /\bexceeded\s+(?:your\s+)?(?:current\s+)?(?:api\s+)?quota\b/i,
  /(?:^|[:\n]\s*|\b(?:api|account|provider|google|antigravity|claude|codex|openai|anthropic|error)\s*[:=-]?\s*)quota\s+(?:has\s+been\s+)?exceeded\b/i,
  /\b(?:reached|hit)\s+(?:your\s+|the\s+|their\s+)?(?:[a-z0-9._'-]+\s+){0,3}(?:usage\s+limit|quota)\b/i,
  /\breached\s+your\s+workspace['’]s\s+limit\s+for\s+using\s+chatgpt\b/i,
  /\b(?:usage|spending|billing(?:\s+hard)?|credit)\s+limit\s+(?:was\s+|has\s+been\s+)?(?:reached|exceeded|hit)\b/i,
  /\b(?:out\s+of\s+credits|credit\s+balance\s+is\s+too\s+low|insufficient\s+credits)\b/i,
  /^insufficient (?:credit balance, add credits to continue|account funds)\.?$/i,
];

// 模型不可用或不存在（避开 data/domain model 等业务报错）
const MODEL_UNAVAILABLE_STATUS_RE =
  "(?:is\\s+(?:currently\\s+)?(?:unavailable|not\\s+available|no\\s+longer\\s+available|not\\s+supported)|does\\s+not\\s+exist|(?:is|was)\\s+not\\s+found)";
const MODEL_UNAVAILABLE_RE = [
  /\b(?:model_not_found|model_unavailable)\b/i,
  /\bmodel\s+\S{1,120}\s+is\s+not\s+advertised\s+by\s+provider\b/i,
  new RegExp(
    `\\b(?:the\\s+)?(?:selected|requested|configured|antigravity|claude|codex|openai|anthropic|gemini|cursor|kiro|opencode|muse)\\s+model\\b(?:\\s+['"\`]?[^'"\`\\s,.;:!?]{1,120}['"\`]?)?\\s+${MODEL_UNAVAILABLE_STATUS_RE}\\b`,
    "i",
  ),
  new RegExp(
    `\\b(?:the\\s+(?:['"\`][^'"\`\\n]{1,120}['"\`]\\s+)?model(?:\\s+['"\`][^'"\`\\n]{1,120}['"\`])?|model\\s+['"\`][^'"\`\\n]{1,120}['"\`])\\s+${MODEL_UNAVAILABLE_STATUS_RE}\\b`,
    "i",
  ),
  /(?:^|[:\n]\s*|\b(?:provider|error|status)\s*[:=-]?\s*)model\s+(?:is\s+)?(?:unavailable|not\s+available)\b/i,
];

/** 保守判定是否触发定时任务换号续跑，误报会把普通业务/工具/权限/取消/泛网络错误切到别的账号。 */
export function isScheduledProviderFailureCn(message: string): boolean {
  const trimmed = message.trim();
  if (trimmed.length === 0 || TOOL_ERROR_PREFIX_RE.test(trimmed)) return false;
  if (SUBSCRIPTION_FAILURE_RE.some((pattern) => pattern.test(trimmed))) return true;
  if (
    !NON_PROVIDER_QUOTA_RE.test(trimmed) &&
    QUOTA_FAILURE_RE.some((pattern) => pattern.test(trimmed))
  ) {
    return true;
  }
  return MODEL_UNAVAILABLE_RE.some((pattern) => pattern.test(trimmed));
}
