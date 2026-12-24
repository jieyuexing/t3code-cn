import { deriveSubagentDeliveries } from "@t3tools/client-runtime/state/subagent-deliveries-cn";
import type {
  SubagentThreadTarget,
  ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import { canonicalJsonDigest, type ScopedThreadRef, type ThreadId } from "@t3tools/contracts";
import * as SecureStore from "expo-secure-store";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ListSection } from "../../components/ui/ListSection";
import { RowPressable } from "../../components/ui/RowPressable";
import { TREE_TEXT_INSET, TreeRow } from "../../components/ui/TreeRow";

const deviceOnly = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

export function ThreadAgentDeliveries(props: {
  readonly target: ScopedThreadRef;
  readonly rows: readonly ThreadSubagentOverviewRow[];
  readonly onOpen: (target: SubagentThreadTarget, title: string) => void;
}) {
  const m = useMessages();
  const { environmentId, threadId } = props.target;
  const { rows } = props;
  const deliveries = useMemo(() => deriveSubagentDeliveries(rows), [rows]);
  const entries = deliveries.map((delivery) => ({
    delivery,
    storageKey:
      delivery.version === ""
        ? null
        : `t3code.cn.delivery-seen.${canonicalJsonDigest([
            environmentId,
            threadId,
            delivery.childThreadId,
            delivery.version,
          ])}`,
  }));
  const storageKeys = entries.flatMap(({ storageKey }) => storageKey ?? []).join("\n");
  const [expanded, setExpanded] = useState(false);
  const [persisted, setPersisted] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [temporary, setTemporary] = useState<{
    readonly deliveries: typeof deliveries;
    readonly seen: ReadonlySet<ThreadId>;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 读取当前交付版本的设备偏好。
  useEffect(() => {
    if (storageKeys === "") return;
    let current = true;
    void Promise.all(
      storageKeys.split("\n").map(async (key) => {
        const stored = await SecureStore.getItemAsync(key, deviceOnly).catch(() => null);
        return [key, stored === "1"] as const;
      }),
    ).then((loaded) => {
      if (current) setPersisted((previous) => new Map([...loaded, ...previous]));
    });
    return () => {
      current = false;
    };
  }, [storageKeys]);

  if (entries.length === 0) return null;

  const temporarySeen = temporary?.deliveries === deliveries ? temporary.seen : undefined;
  const isSeen = (entry: (typeof entries)[number]) =>
    entry.storageKey === null
      ? temporarySeen?.has(entry.delivery.childThreadId) === true
      : persisted.get(entry.storageKey) === true;
  const pending = entries.filter((entry) => !isSeen(entry)).length;
  const title = m(msg("Deliveries"));
  const countLabel = m(msg`${{ count: pending }} to review`);

  return (
    <View className="mb-4">
      <ListSection>
        <TreeRow
          level={0}
          leading={<SymbolView name="archivebox" size={16} tintColorClassName="accent-icon" />}
          title={title}
          meta={
            <Text textRole="label" className="text-foreground-muted">
              {countLabel}
            </Text>
          }
          disclosure={expanded ? "chevron.up" : "chevron.down"}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={m(msg`Deliveries, ${{ count: pending }} to review`)}
          onPress={() => setExpanded(!expanded)}
        />
        {expanded
          ? entries.map((entry) => {
              const { delivery, storageKey } = entry;
              const seen = isSeen(entry);
              const ready = storageKey === null || persisted.has(storageKey);
              const sourceTitle = delivery.title || m(msg("Source thread"));
              const action = seen ? m(msg("Mark as pending review")) : m(msg("Mark as seen"));
              return (
                <View
                  key={delivery.childThreadId}
                  className="border-border"
                  style={{ borderTopWidth: StyleSheet.hairlineWidth }}
                >
                  <TreeRow
                    level={0}
                    leading={
                      <SymbolView name="doc.text" size={14} tintColorClassName="accent-icon" />
                    }
                    title={sourceTitle}
                    meta={
                      <Text textRole="label" className="text-foreground-muted">
                        {seen ? m(msg("Seen")) : m(msg("Pending review"))}
                      </Text>
                    }
                    accessibilityHint={m(msg("Opens this agent's thread"))}
                    onPress={() =>
                      props.onOpen({ environmentId, threadId: delivery.childThreadId }, sourceTitle)
                    }
                  />
                  <View className="gap-1 pr-4 pb-2" style={{ paddingLeft: TREE_TEXT_INSET }}>
                    <Text textRole="label" className="text-foreground-muted">
                      {delivery.summary}
                    </Text>
                    {delivery.references.map((reference) => (
                      <Text key={reference} textRole="label" className="text-foreground-muted">
                        {reference}
                      </Text>
                    ))}
                    <RowPressable
                      accessibilityRole="button"
                      accessibilityState={{ disabled: !ready }}
                      disabled={!ready}
                      className="min-h-11 justify-center self-start"
                      onPress={() => {
                        if (storageKey === null) {
                          const next = new Set(temporarySeen);
                          if (seen) next.delete(delivery.childThreadId);
                          else next.add(delivery.childThreadId);
                          setTemporary({ deliveries, seen: next });
                          return;
                        }
                        const storedValue = seen ? "0" : "1";
                        try {
                          SecureStore.setItem(storageKey, storedValue, deviceOnly);
                        } catch {
                          // 设备存储不可用时，标记仅在当前页面有效。
                        }
                        setPersisted((previous) => new Map(previous).set(storageKey, !seen));
                      }}
                    >
                      <Text textRole="label" className="font-t3-medium text-foreground">
                        {action}
                      </Text>
                    </RowPressable>
                  </View>
                </View>
              );
            })
          : null}
      </ListSection>
    </View>
  );
}
