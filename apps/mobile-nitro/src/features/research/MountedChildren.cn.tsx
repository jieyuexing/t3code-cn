import { useAtomValue } from "@effect/atom-react";
import {
  childThreadCopy,
  mountedChildActivity,
  visibleMountedChildren,
} from "@t3tools/client-runtime/state/child-threads-cn";
import type { ThreadFamilyRead } from "@t3tools/client-runtime/state/threads";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { researchHiddenKeysAtom, researchListedAtom } from "../../state/researchVisibility.cn.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { useTheme } from "../../ui/theme.ts";
import { TreeCard, TreeRow } from "../../ui/TreeRow.tsx";
import { CompanyProtectionBadge, companyProtectionNote } from "../thread/CompanyProtection.cn.tsx";
import { withoutResearchHidden } from "@t3tools/client-runtime/mobile-research/threads";

export function MountedChildren(props: {
  readonly threadRef: ScopedThreadRef;
  readonly read: ThreadFamilyRead;
  readonly onOpen: (threadId: ThreadId, title: string) => void;
}) {
  const theme = useTheme();
  const resolve = useMessages();
  const copy = childThreadCopy(resolve);
  const threads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const listed = useAtomValue(researchListedAtom);
  const hidden = useAtomValue(researchHiddenKeysAtom);
  const children = visibleMountedChildren(props.threadRef, threads, listed);
  const visible = withoutResearchHidden(threads, hidden);
  return (
    <View layout={{ gap: 4, paddingBottom: 16 }}>
      <Text fontSize={14} fontWeight="medium">
        {copy.mounted}
      </Text>
      {children.length === 0 ? (
        <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
          {props.read === "pending"
            ? copy.loading
            : props.read === "failed"
              ? copy.unavailable
              : copy.noMounted}
        </Text>
      ) : (
        <TreeCard>
          {children.map((child) => {
            const activity = mountedChildActivity(child, visible, resolve);
            const protection = companyProtectionNote(child, resolve);
            return (
              <TreeRow
                key={child.id}
                level={0}
                leading={null}
                title={child.title}
                titleAccessory={
                  protection === null ? null : (
                    <CompanyProtectionBadge note={protection} color={theme.tertiary} />
                  )
                }
                footer={
                  activity ? (
                    <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                      {activity}
                    </Text>
                  ) : null
                }
                onPress={() => props.onOpen(child.id, child.title)}
              />
            );
          })}
        </TreeCard>
      )}
      <Text fontSize={13} color={theme.muted} numberOfLines={0}>
        {copy.mountedHelp}
      </Text>
    </View>
  );
}
