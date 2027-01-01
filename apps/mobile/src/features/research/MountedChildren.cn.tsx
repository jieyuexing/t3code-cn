import { useAtomValue } from "@effect/atom-react";
import {
  childThreadCopy,
  mountedChildActivity,
  visibleMountedChildren,
} from "@t3tools/client-runtime/state/child-threads-cn";
import type { ThreadFamilyRead } from "@t3tools/client-runtime/state/threads";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListSection } from "../../components/ui/ListSection";
import { environmentThreadShells } from "../../state/threads";
import { CompanyProtectedTitle, useCompanyProtectionNotes } from "../threads/CompanyProtection.cn";

export function MountedChildren(props: {
  readonly threadRef: ScopedThreadRef;
  readonly read: ThreadFamilyRead;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  const resolve = useMessages();
  const copy = childThreadCopy(resolve);
  const threads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const listed = useAtomValue(environmentThreadShells.navigationThreadShellsAtom);
  const visible = useAtomValue(environmentThreadShells.visibleThreadShellsAtom);
  const protectionOf = useCompanyProtectionNotes();
  const children = visibleMountedChildren(props.threadRef, threads, listed);
  return (
    <View className="mb-4">
      <ListSection title={copy.mounted} footer={copy.mountedHelp} separated>
        {children.length === 0 ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            {props.read === "pending"
              ? copy.loading
              : props.read === "failed"
                ? copy.unavailable
                : copy.noMounted}
          </Text>
        ) : (
          children.map((child) => {
            const activity = mountedChildActivity(child, visible, resolve);
            return (
              <Pressable
                key={child.id}
                accessibilityRole="button"
                className="min-h-12 gap-1 px-4 py-3 active:opacity-70"
                onPress={() => props.onOpen(child.id)}
              >
                <CompanyProtectedTitle
                  note={protectionOf(child)}
                  tintColorClassName="accent-icon-subtle"
                >
                  <Text numberOfLines={2}>{child.title}</Text>
                </CompanyProtectedTitle>
                {activity ? (
                  <Text className="text-sm text-foreground-muted">{activity}</Text>
                ) : null}
              </Pressable>
            );
          })
        )}
      </ListSection>
    </View>
  );
}
