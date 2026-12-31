import { officialAcpRegistryIconUrlForAgentId } from "@t3tools/contracts/acpRegistry";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import { isProviderAvailable } from "@t3tools/contracts/server";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";
import { type M, msg } from "gt-i18n";

export const DEEPSEEK_HARNESS_NAME = "DeepSeek Harness";
export const DEEPSEEK_HARNESS_AGENT_ID = "deepseek-harness";
export const deepSeekHarnessBalanceIconUrl =
  officialAcpRegistryIconUrlForAgentId(DEEPSEEK_HARNESS_AGENT_ID);

type ApiBalance = NonNullable<ServerProviderUsageLimits["apiBalance"]>;

interface UsageBalanceAccount {
  readonly key: string;
  readonly name: string;
  readonly environments: readonly string[];
  readonly checkedAt: string;
  readonly balance: ApiBalance;
}

/** 同一密钥跨环境或跨驱动只出一张卡。实际金额和状态取最近的成功回执。 */
export function collectUsageBalanceAccounts(presentations: LimitPresentations) {
  const accounts = new Map<string, UsageBalanceAccount>();
  for (const [environmentId, presentation] of presentations) {
    for (const provider of presentation.serverConfig?.providers ?? []) {
      const limits = provider.usageLimits;
      if (!provider.enabled || !isProviderAvailable(provider) || !limits?.apiBalance) continue;
      const instanceKey = `${environmentId}:${provider.instanceId}`;
      const identity = limits.credentialFingerprint ?? instanceKey;
      const previous = accounts.get(identity);
      const next = {
        key: previous?.key ?? instanceKey,
        name:
          provider.displayName?.trim() ||
          (provider.driver === "acpRegistry" ? DEEPSEEK_HARNESS_NAME : "OpenCode"),
        environments: [
          ...new Set([...(previous?.environments ?? []), presentation.entry.target.label]),
        ],
        checkedAt: limits.checkedAt,
        balance: limits.apiBalance,
      };
      const preferPrevious =
        previous &&
        (previous.balance.status !== next.balance.status
          ? previous.balance.status === "reported"
          : Date.parse(previous.checkedAt) >= Date.parse(next.checkedAt));
      accounts.set(
        identity,
        preferPrevious ? { ...previous, environments: next.environments } : next,
      );
    }
  }
  return [...accounts.values()];
}

export function usageBalanceRows(account: UsageBalanceAccount, m: M, locale: string) {
  const { balance } = account;
  const updated = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(Date.parse(account.checkedAt));
  const updateRow = { key: "updated", label: m(msg("Last updated")), value: updated };
  if (balance.status === "failed") {
    return [
      {
        key: "status",
        label: m(msg("Account status")),
        value: m(msg("Could not read API balance")),
      },
      updateRow,
    ];
  }

  return [
    ...balance.balances.flatMap(({ currency, total, toppedUp, granted }) => [
      {
        key: `${currency}:total`,
        label: m(msg("Total API balance")),
        value: `${currency} ${total}`,
      },
      {
        key: `${currency}:toppedUp`,
        label: m(msg("Top-up balance")),
        value: `${currency} ${toppedUp}`,
      },
      {
        key: `${currency}:granted`,
        label: m(msg("Granted balance")),
        value: `${currency} ${granted}`,
      },
    ]),
    {
      key: "status",
      label: m(msg("Account status")),
      value: balance.available ? m(msg("Available")) : m(msg("Unavailable")),
    },
    updateRow,
  ];
}
