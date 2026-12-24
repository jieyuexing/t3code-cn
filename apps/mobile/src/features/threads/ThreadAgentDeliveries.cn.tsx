import { deriveSubagentDeliveries } from "@t3tools/client-runtime/state/subagent-deliveries-cn";
import type {
  SubagentThreadTarget,
  ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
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
const pendingRemovals = new Map<string, Promise<void>>();

function removeSeenVersion(key: string): Promise<void> {
  // 关闭列表再打开时，也要等删除结束才能读取或写入同一个键。
  const removal = SecureStore.deleteItemAsync(key, deviceOnly)
    .catch(() => undefined)
    .finally(() => {
      pendingRemovals.delete(key);
    });
  pendingRemovals.set(key, removal);
  return removal;
}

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
    key: `t3code.cn.delivery-seen.${canonicalJsonDigest([environmentId, threadId, delivery.childThreadId])}`,
  }));
  const storageKeys = entries
    .filter(({ delivery }) => delivery.version !== "")
    .map(({ key }) => key)
    .join("\n");
  const [expanded, setExpanded] = useState(false);
  const [persisted, setPersisted] = useState<ReadonlyMap<string, string | null | undefined>>(
    () => new Map(),
  );
  const [temporarySeen, setTemporarySeen] = useState<ReadonlyMap<string, string>>(() => new Map());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 读取当前交付版本的设备偏好。
  useEffect(() => {
    if (storageKeys === "") return;
    let current = true;
    void Promise.all(
      storageKeys.split("\n").map(async (key) => {
        await pendingRemovals.get(key);
        const version = await SecureStore.getItemAsync(key, deviceOnly).catch(() => null);
        return [key, version] as const;
      }),
    ).then((loaded) => {
      if (current) setPersisted((previous) => new Map([...loaded, ...previous]));
    });
    return () => {
      current = false;
    };
  }, [storageKeys]);

  if (entries.length === 0) return null;

  const reviewEntries = entries.map(({ delivery, key }) => {
    const savedVersion = persisted.get(key);
    const seen =
      delivery.version === ""
        ? temporarySeen.get(key) === delivery.temporaryKey
        : savedVersion === undefined
          ? undefined
          : savedVersion === delivery.version;
    return { delivery, key, seen };
  });
  const pending = reviewEntries.some(({ seen }) => seen === undefined)
    ? null
    : reviewEntries.filter(({ seen }) => !seen).length;
  const title = m(msg("Deliveries"));

  return (
    <View className="mb-4">
      <ListSection>
        <TreeRow
          level={0}
          leading={<SymbolView name="archivebox" size={16} tintColorClassName="accent-icon" />}
          title={title}
          meta={
            pending === null ? undefined : (
              <Text textRole="label" className="text-foreground-muted">
                {m(msg`${{ count: pending }} to review`)}
              </Text>
            )
          }
          disclosure={expanded ? "chevron.up" : "chevron.down"}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={
            pending === null ? title : m(msg`Deliveries, ${{ count: pending }} to review`)
          }
          onPress={() => setExpanded(!expanded)}
        />
        {expanded
          ? reviewEntries.map(({ delivery, key, seen }) => {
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
                      seen === undefined ? undefined : (
                        <Text textRole="label" className="text-foreground-muted">
                          {seen ? m(msg("Seen")) : m(msg("Pending review"))}
                        </Text>
                      )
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
                    {seen === undefined ? null : (
                      <RowPressable
                        accessibilityRole="button"
                        className="min-h-11 justify-center self-start"
                        onPress={() => {
                          if (delivery.version === "") {
                            setTemporarySeen((previous) => {
                              const next = new Map(previous);
                              if (next.get(key) === delivery.temporaryKey) next.delete(key);
                              else next.set(key, delivery.temporaryKey);
                              return next;
                            });
                            return;
                          }
                          if (pendingRemovals.has(key)) return;
                          if (seen) {
                            const removal = removeSeenVersion(key);
                            setPersisted((previous) => new Map(previous).set(key, undefined));
                            void removal.then(() => {
                              setPersisted((previous) => new Map(previous).set(key, null));
                            });
                            return;
                          }
                          try {
                            SecureStore.setItem(key, delivery.version, deviceOnly);
                          } catch {
                            // 设备存储不可用时，标记仅在当前页面有效。
                          }
                          setPersisted((previous) => new Map(previous).set(key, delivery.version));
                        }}
                      >
                        <Text textRole="label" className="font-t3-medium text-foreground">
                          {action}
                        </Text>
                      </RowPressable>
                    )}
                  </View>
                </View>
              );
            })
          : null}
      </ListSection>
    </View>
  );
}
