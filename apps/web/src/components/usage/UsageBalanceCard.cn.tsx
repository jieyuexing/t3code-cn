import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  DEEPSEEK_HARNESS_AGENT_ID,
  DEEPSEEK_HARNESS_NAME,
  usageBalanceRows,
} from "@t3tools/client-runtime/state/usage-balances";
import { useLocale, useMessages } from "gt-react";

import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";

export function DeepSeekHarnessMark({ className }: { readonly className: string }) {
  return (
    <ProviderInstanceIcon
      driverKind={ProviderDriverKind.make("acpRegistry")}
      displayName={DEEPSEEK_HARNESS_NAME}
      acpRegistryAgentId={DEEPSEEK_HARNESS_AGENT_ID}
      iconClassName={className}
    />
  );
}

export function UsageBalanceCard(props: {
  readonly account: Parameters<typeof usageBalanceRows>[0];
}) {
  const { account } = props;
  const m = useMessages();
  const locale = useLocale();
  const rows = usageBalanceRows(account, m, locale);
  const amounts = rows.filter((row) => row.key !== "status" && row.key !== "updated");
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground">
          <DeepSeekHarnessMark className="size-4 text-foreground/80" />
          <span className="wrap-anywhere">{account.name}</span>
        </h2>
        <span className="text-xs wrap-anywhere text-muted-foreground">
          {account.environments.join(", ")}
        </span>
      </div>
      <div className="@container/balance rounded-lg border border-border/60 p-4">
        {amounts.length > 0 ? (
          <dl className="grid grid-cols-2 items-baseline gap-x-5 gap-y-3 @xl/balance:grid-cols-[1.4fr_1fr_1fr]">
            {amounts.map(({ key, label, value }) => {
              const total = key.endsWith(":total");
              return (
                <div key={key} className={total ? "col-span-2 @xl/balance:col-span-1" : "min-w-0"}>
                  <dt className={total ? "text-sm font-medium" : "text-sm text-muted-foreground"}>
                    {label}
                  </dt>
                  <dd
                    className={
                      total
                        ? "mt-1 text-2xl font-semibold wrap-anywhere tabular-nums @xl/balance:text-3xl"
                        : "mt-1 text-base font-medium wrap-anywhere tabular-nums"
                    }
                  >
                    {value}
                  </dd>
                </div>
              );
            })}
          </dl>
        ) : null}
        <dl
          className={
            amounts.length > 0
              ? "mt-3 flex flex-wrap justify-between gap-2 border-t border-border/60 pt-3 text-xs"
              : "flex flex-wrap justify-between gap-2 text-sm"
          }
        >
          {rows
            .filter((row) => row.key === "status" || row.key === "updated")
            .map(({ key, label, value }) => (
              <div key={key} className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
                <dt>{label}</dt>
                <dd className={key === "status" ? "font-medium text-foreground" : "tabular-nums"}>
                  {value}
                </dd>
              </div>
            ))}
        </dl>
      </div>
    </section>
  );
}
