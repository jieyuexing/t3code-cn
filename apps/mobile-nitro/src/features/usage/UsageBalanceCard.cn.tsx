import {
  deepSeekHarnessBalanceIconUrl,
  usageBalanceRows,
} from "@t3tools/client-runtime/state/usage-balances";
import { Text, View } from "nitro-ui-renderer";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { useTheme } from "../../ui/theme.ts";
import { ProviderIcon } from "../modelPicker/ProviderIcon.tsx";

export function UsageBalanceCard(props: {
  readonly account: Parameters<typeof usageBalanceRows>[0];
}) {
  const { account } = props;
  const theme = useTheme();
  const m = useMessages();
  const locale = useFormattingLocale();
  return (
    <View layout={{ paddingTop: 12 }}>
      <View
        layout={{ gap: 8, padding: 16 }}
        style={{ background: theme.groupedCard, cornerRadius: 24 }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <ProviderIcon driver="acpRegistry" iconUrl={deepSeekHarnessBalanceIconUrl} size={20} />
          <Text fontSize={16} fontWeight="medium" color={theme.foreground} numberOfLines={0}>
            {account.name}
          </Text>
        </View>
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {account.environments.join(", ")}
        </Text>
        {usageBalanceRows(account, m, locale).map(({ key, label, value }) => (
          <View
            key={key}
            layout={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}
          >
            <Text
              fontSize={14}
              color={theme.secondary}
              layout={{ flexShrink: 1 }}
              numberOfLines={0}
            >
              {label}
            </Text>
            <Text
              fontSize={14}
              color={theme.foreground}
              layout={{ flexShrink: 1 }}
              numberOfLines={0}
            >
              {value}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}
