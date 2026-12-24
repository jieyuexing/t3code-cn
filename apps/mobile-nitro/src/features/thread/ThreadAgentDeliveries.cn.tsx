import { deriveSubagentDeliveries } from "@t3tools/client-runtime/state/subagent-deliveries-cn";
import type {
  SubagentThreadTarget,
  ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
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
    key: `t3code.cn.delivery-seen.${canonicalJsonDigest([environmentId, threadId, delivery.childThreadId])}`,
  }));
  const storageKeys = entries
    .filter(({ delivery }) => delivery.version !== "")
    .map(({ key }) => key)
    .join("\n");
  const [expanded, setExpanded] = useState(false);
  const [persisted, setPersisted] = useState<ReadonlyMap<string, string | null>>(() => new Map());
  const [temporarySeen, setTemporarySeen] = useState<ReadonlyMap<string, string>>(() => new Map());

  useEffect(() => {
    if (storageKeys === "") return;
    let current = true;
    void Promise.resolve().then(() => {
      if (!current) return;
      const loaded = storageKeys.split("\n").map((key) => {
        try {
          return [key, t3Platform().getSecureItem(key) ?? null] as const;
        } catch {
          return [key, null] as const;
        }
      });
      setPersisted((previous) => new Map([...loaded, ...previous]));
    });
    return () => {
      current = false;
    };
  }, [storageKeys]);

  return {
    environmentId,
    expanded,
    toggleExpanded: () => setExpanded(!expanded),
    entries: entries.map(({ delivery, key }) => {
      const savedVersion = persisted.get(key);
      const seen =
        delivery.version === ""
          ? temporarySeen.get(key) === delivery.temporaryKey
          : savedVersion === undefined
            ? undefined
            : savedVersion === delivery.version;
      return {
        delivery,
        seen,
        toggleSeen: () => {
          if (delivery.version === "") {
            setTemporarySeen((previous) => {
              const next = new Map(previous);
              if (next.get(key) === delivery.temporaryKey) next.delete(key);
              else next.set(key, delivery.temporaryKey);
              return next;
            });
            return;
          }
          const version = seen ? null : delivery.version;
          try {
            if (version === null) t3Platform().removeSecureItem(key);
            else t3Platform().setSecureItem(key, version);
          } catch {
            // 设备存储不可用时，标记仅在当前页面有效。
          }
          setPersisted((previous) => new Map(previous).set(key, version));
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
  const pending = entries.some(({ seen }) => seen === undefined)
    ? null
    : entries.filter(({ seen }) => !seen).length;

  return (
    <View layout={{ paddingBottom: 16 }}>
      <TreeCard>
        <TreeRow
          level={0}
          leading={<Icon name="archivebox" size={16} color={theme.icon} />}
          title={m(msg("Deliveries"))}
          meta={
            pending === null ? undefined : (
              <MetaText>{m(msg`${{ count: pending }} to review`)}</MetaText>
            )
          }
          disclosure={expanded ? "chevron.up" : "chevron.down"}
          onPress={toggleExpanded}
        />
        {expanded
          ? entries.map(({ delivery, seen, toggleSeen }) => {
              const title = delivery.title || m(msg("Source thread"));
              return (
                <View key={delivery.childThreadId}>
                  <View layout={{ height: 1 }} style={{ background: theme.separator }} />
                  <TreeRow
                    level={0}
                    leading={<Icon name="doc.text" size={14} color={theme.icon} />}
                    title={title}
                    meta={
                      seen === undefined ? undefined : (
                        <MetaText>{seen ? m(msg("Seen")) : m(msg("Pending review"))}</MetaText>
                      )
                    }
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
                    {seen === undefined ? null : (
                      <Pressable
                        onPress={toggleSeen}
                        layout={{
                          minHeight: 44,
                          alignSelf: "flex-start",
                          justifyContent: "center",
                        }}
                      >
                        <Text fontSize={13} color={theme.foreground} fontWeight="medium">
                          {seen ? m(msg("Mark as pending review")) : m(msg("Mark as seen"))}
                        </Text>
                      </Pressable>
                    )}
                  </View>
                </View>
              );
            })
          : null}
      </TreeCard>
    </View>
  );
}
