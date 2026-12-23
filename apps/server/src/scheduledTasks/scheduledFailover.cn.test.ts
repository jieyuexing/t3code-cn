import { describe, expect, it } from "@effect/vitest";

import { isScheduledFailureEchoCn, isScheduledProviderFailureCn } from "./scheduledFailover.cn.ts";

describe("isScheduledFailureEchoCn", () => {
  const claude = {
    class: "usage_limit",
    message: "Claude API rate limit reached. Try again later.",
    code: "api_error_429",
    retryable: true,
  } as const;
  const quota = {
    class: "usage_limit",
    message: "You have reached your Antigravity quota for this period.",
    code: "RESOURCE_EXHAUSTED",
    retryable: true,
  } as const;
  const missing = {
    class: "provider_error",
    message: "Requested entity was not found.",
    code: "NOT_FOUND",
    retryable: false,
  } as const;

  it.each([
    ["claudeAgent", claude, "You've hit your session limit · resets 10:40am (Asia/Taipei)"],
    ["claudeAgent", claude, "You've hit your weekly limit · resets 7pm (Asia/Shanghai)"],
    ["claudeAgent", claude, "You've hit your 5-hour limit · resets 10:30pm (Asia/Shanghai)"],
    [
      "antigravity",
      quota,
      "\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 47h59m59s.\n",
    ],
    ["antigravity", missing, "\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n"],
    [
      "antigravity",
      { ...missing, code: "402", message: "insufficient credit balance, add credits to continue" },
      "⚠ 402 (code 402): insufficient credit balance, add credits to continue",
    ],
  ] as const)("recognizes only a complete %s warning (%#)", (driver, failure, echo) => {
    expect(isScheduledFailureEchoCn(echo, failure, driver)).toBe(true);
    expect(isScheduledFailureEchoCn(echo, failure, "codex")).toBe(false);
    expect(isScheduledFailureEchoCn(echo, { ...failure, code: null }, driver)).toBe(false);
    expect(isScheduledFailureEchoCn("Sent.\n" + echo, failure, driver)).toBe(false);
    expect(isScheduledFailureEchoCn(echo + "\nSent.", failure, driver)).toBe(false);
  });
});

describe("isScheduledProviderFailureCn", () => {
  it.each([
    [
      "Claude subscription ended",
      "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing",
    ],
    ["subscription plan past due", "Your subscription plan is past due."],
    ["plan expired", "Your plan has expired."],
    ["active subscription ended", "Your active subscription has ended."],
    ["no active subscription", "No active subscription found for this account."],
    [
      "Antigravity subscription required",
      "Google requires an eligible Antigravity subscription for this account.",
    ],
    ["SUBSCRIPTION_REQUIRED code", "Error 403: SUBSCRIPTION_REQUIRED"],
    [
      "Claude usage limit",
      "Claude usage limit reached. Send the message again once the limit resets.",
    ],
    [
      "OpenCode free usage limit",
      "OpenCode's free usage limit was reached. Connect a provider in OpenCode or switch models.",
    ],
    ["Codex hit usage limit", "You've hit your usage limit. Try again later."],
    ["Antigravity quota reached", "You have reached your Antigravity quota for this period."],
    ["QUOTA_EXHAUSTED", '{"error":{"details":[{"reason":"QUOTA_EXHAUSTED"}]}}'],
    ["insufficient_quota", "API error: insufficient_quota"],
    ["credit balance too low", "Your credit balance is too low to access the API."],
    ["Antigravity empty balance", "insufficient credit balance, add credits to continue"],
    ["OpenCode empty balance", "Insufficient account funds"],
    ["out of credits", "Account is out of credits."],
    ["billing hard limit", "Billing hard limit has been reached."],
    [
      "Subscription Sharing usage limit",
      "subscription_sharing_workplace_individual_usage_limit_exceeded",
    ],
    [
      "Antigravity model unavailable",
      "Antigravity model 'gemini-4-neon' is unavailable for this Google account. Select an available model.",
    ],
    [
      "Kiro model not available",
      "The model 'claude-opus' is not available. Please select a different model and try again.",
    ],
    ["OpenCode selected model", "The selected model is not available. Choose another model."],
    ["ACP requested model", "The requested model is not available in this session."],
    ["model does not exist", "The model `gpt-99` does not exist or you do not have access to it."],
    ["model_not_found", "Error: model_not_found"],
    ["model_unavailable", "provider failed: model_unavailable"],
    [
      "Codex unsupported model for ChatGPT account",
      "The 'gpt-5-codex' model is not supported when using Codex with a ChatGPT account.",
    ],
    [
      "Muse subscription quota exhausted",
      "API error 429: Subscription quota exhausted. Your usage window resets soon. (rate_limit_error)",
    ],
    [
      "ChatGPT workspace limit",
      "You reached your workspace's limit for using ChatGPT in other apps. Ask your workspace admin to increase it.",
    ],
    ["T3 unadvertised model", "Model gpt-6.3-astra is not advertised by provider codex."],
    ["bare error model unavailable", "Error: model unavailable"],
  ])("recognizes %s", (_label, message) => {
    expect(isScheduledProviderFailureCn(message)).toBe(true);
  });

  it.each([
    ["empty string", ""],
    ["whitespace", "   \n\t  "],
    ["ordinary test failure", "AssertionError: expected 1 to equal 2"],
    ["typecheck failure", "TS2322: Type 'string' is not assignable to type 'number'."],
    ["data model business error", "data model not found in database"],
    ["domain model unavailable", "domain model is unavailable"],
    ["tool execution error", "Bash command exited with code 1"],
    ["file not found", "ENOENT: no such file or directory, open '/tmp/foo'"],
    ["permission denied", "Permission denied (publickey)."],
    ["EPERM", "EPERM: Operation not permitted"],
    ["bare 403", "HTTP 403 Forbidden"],
    ["bare 401", "401 Unauthorized"],
    ["bare 402", "402 Payment Required"],
    ["ordinary checkout", "Payment failed: insufficient funds"],
    ["tool account balance", "Tool error: Insufficient account funds"],
    ["user cancellation", "AbortError: The operation was aborted by user."],
    ["turn cancelled", "Turn canceled"],
    ["network reset", "ECONNRESET: connection reset by peer"],
    ["timeout", "ETIMEDOUT: request timed out"],
    ["fetch failed", "TypeError: fetch failed"],
    ["502 bad gateway", "502 Bad Gateway"],
    ["503 service unavailable", "503 Service Unavailable"],
    ["stream idle timeout", "request failed: stream idle timeout"],
    ["RPC subscription ended", "Durable RPC subscription stream ended; resubscribing."],
    ["config subscription ended", "local config subscription ended."],
    ["disk quota exceeded", "ENOSPC: disk quota exceeded while writing output"],
    ["reached disk quota", "Error: You have reached your disk quota"],
    ["business payment past due", "Order #1234 payment is past due, cannot ship item."],
    ["tool error github quota", "Tool error: GitHub API quota exceeded"],
    ["tool error plan expired", "Tool error: Your plan has expired."],
    ["bare rate limit", "HTTP 429 Too Many Requests"],
  ])("rejects %s", (_label, message) => {
    expect(isScheduledProviderFailureCn(message)).toBe(false);
  });
});
