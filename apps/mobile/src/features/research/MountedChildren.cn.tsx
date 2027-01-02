import { useAtomValue } from "@effect/atom-react";
import {
  childThreadCopy,
  mountedChildActivity,
  createVisibleMountedChildrenAtom,
} from "@t3tools/client-runtime/state/child-threads-cn";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ThreadFamilyRead } from "@t3tools/client-runtime/state/threads";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListSection } from "../../components/ui/ListSection";
import { environmentThreadShells } from "../../state/threads";
import { CompanyProtectedTitle, useCompanyProtectionNotes } from "../threads/CompanyProtection.cn";

const mountedChildrenAtom = createVisibleMountedChildrenAtom(
  environmentThreadShells.threadShellsAtom,
  environmentThreadShells.navigationThreadShellsAtom,
);
const hasMounts = (mounts: readonly EnvironmentThreadShell[]) => mounts.length > 0;

export function useHasMountedChildren(ref: ScopedThreadRef | null): boolean {
  return useAtomValue(mountedChildrenAtom(ref), hasMounts);
}

export function useMountedChildren(ref: ScopedThreadRef) {
  return useAtomValue(mountedChildrenAtom(ref));
}

export function MountedChildren(props: {
  readonly mounts: readonly EnvironmentThreadShell[];
  readonly read: ThreadFamilyRead;
  readonly onOpen: (threadId: ThreadId) => void;
  readonly note?: string | null;
}) {
  const resolve = useMessages();
  const copy = childThreadCopy(resolve);
  const { mounts } = props;
  const visible = useAtomValue(environmentThreadShells.visibleThreadShellsAtom);
  const protectionOf = useCompanyProtectionNotes();
  const footer = props.note ?? copy.mountedHelp;
  return (
    <View className="mb-4">
      <ListSection title={copy.mounted} footer={footer} separated>
        {mounts.length === 0 ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            {props.read === "pending"
              ? copy.loading
              : props.read === "failed"
                ? copy.unavailable
                : copy.noMounted}
          </Text>
        ) : (
          mounts.map((child) => {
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
