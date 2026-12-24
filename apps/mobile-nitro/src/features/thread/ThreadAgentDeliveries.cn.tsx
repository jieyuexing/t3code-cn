import { deriveSubagentDeliveries } from "@t3tools/client-runtime/state/subagent-deliveries-cn";
import type {
  SubagentThreadTarget,
  ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import { canonicalJsonDigest, type ScopedThreadRef, type ThreadId } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useEffect, useMemo, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { TREE_TEXT_INSET, TreeCard, TreeRow } from "../../ui/TreeRow.tsx";
import { MetaText } from "./SubagentMeta.tsx";

export function useThreadAgentDeliveries(
  target: ScopedThreadRef,
  rows: readonly ThreadSubagentOverviewRow[],
) {
  const { environmentId, threadId } = target;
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

  useEffect(() => {
    if (storageKeys === "") return;
    let current = true;
    void Promise.resolve().then(() => {
      if (!current) return;
      const loaded = storageKeys.split("\n").map((key) => {
        try {
          return [key, t3Platform().getSecureItem(key) === "1"] as const;
        } catch {
          return [key, false] as const;
        }
      });
      setPersisted((previous) => new Map([...loaded, ...previous]));
    });
    return () => {
      current = false;
    };
  }, [storageKeys]);

  const temporarySeen = temporary?.deliveries === deliveries ? temporary.seen : undefined;
  return {
    environmentId,
    expanded,
    toggleExpanded: () => setExpanded(!expanded),
    entries: entries.map(({ delivery, storageKey }) => {
      const seen =
        storageKey === null
          ? temporarySeen?.has(delivery.childThreadId) === true
          : persisted.get(storageKey) === true;
      return {
        delivery,
        seen,
        ready: storageKey === null || persisted.has(storageKey),
        toggleSeen: () => {
          if (storageKey === null) {
            const next = new Set(temporarySeen);
            if (seen) next.delete(delivery.childThreadId);
            else next.add(delivery.childThreadId);
            setTemporary({ deliveries, seen: next });
            return;
          }
          const storedValue = seen ? "0" : "1";
          try {
            t3Platform().setSecureItem(storageKey, storedValue);
          } catch {
            // 设备存储不可用时，标记仅在当前页面有效。
          }
          setPersisted((previous) => new Map(previous).set(storageKey, !seen));
        },
      };
    }),
  };
}

export function ThreadAgentDeliveries(props: {
  readonly state: ReturnType<typeof useThreadAgentDeliveries>;
  readonly onOpen: (target: SubagentThreadTarget, title: string) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { environmentId, expanded, toggleExpanded, entries } = props.state;
  const pending = entries.filter((entry) => !entry.seen).length;

  return (
    <View layout={{ paddingBottom: 16 }}>
      <TreeCard>
        <TreeRow
          level={0}
          leading={<Icon name="archivebox" size={16} color={theme.icon} />}
          title={m(msg("Deliveries"))}
          meta={<MetaText>{m(msg`${{ count: pending }} to review`)}</MetaText>}
          disclosure={expanded ? "chevron.up" : "chevron.down"}
          onPress={toggleExpanded}
        />
        {expanded
          ? entries.map(({ delivery, seen, ready, toggleSeen }) => {
              const title = delivery.title || m(msg("Source thread"));
              return (
                <View key={delivery.childThreadId}>
                  <View layout={{ height: 1 }} style={{ background: theme.separator }} />
                  <TreeRow
                    level={0}
                    leading={<Icon name="doc.text" size={14} color={theme.icon} />}
                    title={title}
                    meta={<MetaText>{seen ? m(msg("Seen")) : m(msg("Pending review"))}</MetaText>}
                    onPress={() =>
                      props.onOpen({ environmentId, threadId: delivery.childThreadId }, title)
                    }
                  />
                  <View
                    layout={{
                      paddingLeft: TREE_TEXT_INSET,
                      paddingRight: 16,
                      paddingBottom: 8,
                      gap: 4,
                    }}
                  >
                    <Text fontSize={13} color={theme.muted}>
                      {delivery.summary}
                    </Text>
                    {delivery.references.map((reference) => (
                      <Text key={reference} fontSize={13} color={theme.muted}>
                        {reference}
                      </Text>
                    ))}
                    <Pressable
                      disabled={!ready}
                      onPress={toggleSeen}
                      layout={{ minHeight: 44, alignSelf: "flex-start", justifyContent: "center" }}
                    >
                      <Text fontSize={13} color={theme.foreground} fontWeight="medium">
                        {seen ? m(msg("Mark as pending review")) : m(msg("Mark as seen"))}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              );
            })
          : null}
      </TreeCard>
    </View>
  );
}
