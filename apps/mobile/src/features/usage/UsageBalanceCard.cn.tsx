import {
  deepSeekHarnessBalanceIconUrl,
  usageBalanceRows,
} from "@t3tools/client-runtime/state/usage-balances";
import { useLocale, useMessages } from "gt-react-native";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";

import { ProviderIcon } from "../../components/ProviderIcon";

export function UsageBalanceCard(props: {
  readonly account: Parameters<typeof usageBalanceRows>[0];
}) {
  const { account } = props;
  const m = useMessages();
  const locale = useLocale();
  return (
    <View className="gap-2 rounded-[24px] bg-grouped-card p-4">
      <View className="flex-row items-center gap-2">
        <ProviderIcon provider="acpRegistry" iconUrl={deepSeekHarnessBalanceIconUrl} size={20} />
        <Text className="shrink text-base font-t3-medium text-foreground">{account.name}</Text>
      </View>
      <Text className="text-xs text-foreground-muted">{account.environments.join(", ")}</Text>
      {usageBalanceRows(account, m, locale).map(({ key, label, value }) => (
        <View key={key} className="flex-row justify-between gap-3">
          <Text className="shrink text-sm text-foreground-muted">{label}</Text>
          <Text className="shrink text-right text-sm text-foreground">{value}</Text>
        </View>
      ))}
    </View>
  );
}
