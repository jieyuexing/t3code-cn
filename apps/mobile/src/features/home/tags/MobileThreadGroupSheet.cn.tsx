/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { useAtomValue } from "@effect/atom-react";
import type { MenuAction } from "@react-native-menu/menu";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef, ThreadGroup } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import * as Crypto from "expo-crypto";
import * as Haptics from "expo-haptics";
import { useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import * as Dialog from "../../../components/ui/Dialog";
import { Sheet } from "../../../components/ui/Sheet";
import { cn } from "../../../lib/cn";
import { appAtomRegistry } from "../../../state/atom-registry";
import { serverEnvironment } from "../../../state/server";
import { threadEnvironment } from "../../../state/threads";
import { useAtomCommand } from "../../../state/use-atom-command";
import {
  buildGroupMembersChanges,
  collectMobileThreadGroupOptions,
  describeGroupUpdateError,
  findExistingGroupByName,
  normalizeGroupNameInput,
  type MobileThreadGroupChange,
} from "./threadGroups.cn";

export const MOBILE_MANAGE_GROUP_MENU_ID = "manage-group";

export const mobileManageGroupMenuAction = (): MenuAction => ({
  id: MOBILE_MANAGE_GROUP_MENU_ID,
  title: "分组",
  image: "folder",
});

export const mobileGroupEditorThreadAtom = Atom.make<ScopedThreadRef | null>(null).pipe(
  Atom.withLabel("mobile-cn:group-editor-thread"),
);

export function openMobileGroupEditor(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id">,
) {
  appAtomRegistry.set(mobileGroupEditorThreadAtom, scopeThreadRef(thread.environmentId, thread.id));
}

export function closeMobileGroupEditor() {
  appAtomRegistry.set(mobileGroupEditorThreadAtom, null);
}

const DISABLED_GROUP_ATOM = Atom.make(false).pipe(
  Atom.withLabel("mobile-cn:group-editor-disabled"),
);

export function MobileThreadGroupSheet(props: {
  readonly allThreads: ReadonlyArray<EnvironmentThreadShell>;
}) {
  const m = useMessages();
  const targetRef = useAtomValue(mobileGroupEditorThreadAtom);
  const executeSetGroup = useAtomCommand(threadEnvironment.setGroup, { reportFailure: false });
  const targetKey = targetRef === null ? null : scopedThreadKey(targetRef);
  const threadGroupsEnabled = useAtomValue(
    targetRef === null
      ? DISABLED_GROUP_ATOM
      : serverEnvironment.threadGroupsEnabledAtom(targetRef.environmentId),
  );

  const [state, setState] = useState<{
    readonly targetKey: string | null;
    readonly newName: string;
    readonly renameOpen: boolean;
    readonly renameValue: string;
    readonly error: string | null;
  }>({ targetKey, newName: "", renameOpen: false, renameValue: "", error: null });
  if (state.targetKey !== targetKey) {
    setState({ targetKey, newName: "", renameOpen: false, renameValue: "", error: null });
  }
  const [busy, setBusy] = useState(false);

  if (targetRef === null) return null;

  const thread =
    props.allThreads.find(
      (candidate) =>
        candidate.environmentId === targetRef.environmentId && candidate.id === targetRef.threadId,
    ) ?? null;

  if (thread === null) return null;

  const options = collectMobileThreadGroupOptions(props.allThreads);
  const currentGroup = thread.group ?? null;
  const currentGroupCount =
    currentGroup === null
      ? 0
      : (options.find((item) => item.group.id === currentGroup.id)?.count ?? 1);

  const applyChanges = async (
    changes: ReadonlyArray<MobileThreadGroupChange>,
    closeOnSuccess: boolean,
  ): Promise<boolean> => {
    if (busy || changes.length === 0) return false;
    setBusy(true);
    setState((prev) => ({ ...prev, error: null }));
    const results = await Promise.all(
      changes.map(({ thread: member, group }) =>
        executeSetGroup({
          environmentId: member.environmentId,
          input: {
            threadId: member.id,
            group,
            expectedGroup: member.group ?? null,
          },
        }).catch((error: unknown) => ({ _tag: "Thrown" as const, error })),
      ),
    );
    setBusy(false);

    for (const result of results) {
      if (result._tag === "Thrown") {
        setState((prev) => ({
          ...prev,
          error: describeGroupUpdateError(thrownErrorMessage(result.error, m)),
        }));
        return false;
      }
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        setState((prev) => ({
          ...prev,
          error: describeGroupUpdateError(thrownErrorMessage(squashAtomCommandFailure(result), m)),
        }));
        return false;
      }
    }

    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    if (closeOnSuccess) closeMobileGroupEditor();
    return true;
  };

  const handleJoinGroup = (group: ThreadGroup) => {
    if (currentGroup?.id === group.id) return;
    void applyChanges([{ thread, group }], true);
  };

  const handleLeaveGroup = () => {
    if (currentGroup === null) return;
    void applyChanges([{ thread, group: null }], true);
  };

  const handleCreateAndJoin = () => {
    const parsed = normalizeGroupNameInput(state.newName);
    if (!parsed.ok) {
      setState((prev) => ({ ...prev, error: parsed.error }));
      return;
    }
    const existing = findExistingGroupByName(options, parsed.value);
    const target: ThreadGroup = existing ?? { id: Crypto.randomUUID(), name: parsed.value };
    if (currentGroup?.id === target.id) {
      setState((prev) => ({ ...prev, error: "当前会话已在该分组中" }));
      return;
    }
    void applyChanges([{ thread, group: target }], true);
  };

  const handleRenameGroup = () => {
    if (currentGroup === null) return;
    const parsed = normalizeGroupNameInput(state.renameValue);
    if (!parsed.ok) {
      setState((prev) => ({ ...prev, error: parsed.error }));
      return;
    }
    if (parsed.value === currentGroup.name) {
      setState((prev) => ({ ...prev, renameOpen: false, error: null }));
      return;
    }
    const changes = buildGroupMembersChanges(props.allThreads, currentGroup.id, {
      id: currentGroup.id,
      name: parsed.value,
    });
    void applyChanges(changes, false).then((ok) => {
      if (ok) setState((prev) => ({ ...prev, renameOpen: false, error: null }));
    });
  };

  const handleDissolveGroup = () => {
    if (currentGroup === null) return;
    Dialog.confirm({
      title: `解散分组「${currentGroup.name}」？`,
      message: "分组内的所有会话都会保留，只是恢复为未分组状态。",
      confirmText: "解散分组",
      cancelText: "取消",
      destructive: true,
      onConfirm: () => {
        const changes = buildGroupMembersChanges(props.allThreads, currentGroup.id, null);
        void applyChanges(changes, true);
      },
    });
  };

  return (
    <Sheet title="管理会话分组" dismissDisabled={busy} onClose={closeMobileGroupEditor}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: 32,
          gap: 16,
        }}
      >
        <Text numberOfLines={2} className="text-sm text-foreground-muted">
          {thread.title}
        </Text>

        {!threadGroupsEnabled ? (
          <View className="rounded-xl border border-border bg-grouped-card p-3">
            <Text className="text-xs text-foreground-muted">
              当前环境尚未开启「会话分组」。请先在 设置 → 实验室 中打开该环境的 Thread groups。
            </Text>
          </View>
        ) : (
          <>
            {currentGroup !== null ? (
              <View className="gap-2.5 rounded-xl border border-border bg-grouped-card p-3">
                <View className="flex-row items-center justify-between gap-2">
                  <View className="min-w-0 flex-1">
                    <Text className="text-xs text-foreground-muted">当前所在分组</Text>
                    <Text
                      numberOfLines={1}
                      className="mt-0.5 text-sm font-semibold text-foreground"
                    >
                      {currentGroup.name}（{currentGroupCount}）
                    </Text>
                  </View>
                  <Pressable
                    disabled={busy}
                    accessibilityRole="button"
                    onPress={handleLeaveGroup}
                    className={cn(
                      "h-8 items-center justify-center rounded-lg border border-border bg-subtle px-3 active:opacity-75",
                      busy && "opacity-50",
                    )}
                  >
                    <Text className="text-xs font-medium text-foreground">移出分组</Text>
                  </Pressable>
                </View>

                {state.renameOpen ? (
                  <View className="flex-row items-center gap-2">
                    <AppTextInput
                      value={state.renameValue}
                      onChangeText={(renameValue) =>
                        setState((prev) => ({ ...prev, renameValue, error: null }))
                      }
                      placeholder="输入新分组名…"
                      returnKeyType="done"
                      onSubmitEditing={handleRenameGroup}
                      className="h-9 flex-1 rounded-lg border border-input-border bg-input px-3 text-sm text-foreground"
                    />
                    <Pressable
                      disabled={busy}
                      accessibilityRole="button"
                      onPress={handleRenameGroup}
                      className="h-9 items-center justify-center rounded-lg bg-primary px-3 active:opacity-80"
                    >
                      <Text className="text-xs font-medium text-primary-foreground">保存</Text>
                    </Pressable>
                    <Pressable
                      disabled={busy}
                      accessibilityRole="button"
                      onPress={() =>
                        setState((prev) => ({ ...prev, renameOpen: false, error: null }))
                      }
                      className="h-9 items-center justify-center rounded-lg border border-border bg-subtle px-2.5 active:opacity-75"
                    >
                      <Text className="text-xs text-foreground-muted">取消</Text>
                    </Pressable>
                  </View>
                ) : (
                  <View className="flex-row items-center gap-2">
                    <Pressable
                      disabled={busy}
                      accessibilityRole="button"
                      onPress={() =>
                        setState((prev) => ({
                          ...prev,
                          renameOpen: true,
                          renameValue: currentGroup.name,
                          error: null,
                        }))
                      }
                      className="h-8 items-center justify-center rounded-lg border border-border bg-subtle px-3 active:opacity-75"
                    >
                      <Text className="text-xs text-foreground">重命名分组</Text>
                    </Pressable>
                    <Pressable
                      disabled={busy}
                      accessibilityRole="button"
                      onPress={handleDissolveGroup}
                      className="h-8 items-center justify-center rounded-lg border border-danger-border bg-danger px-3 active:opacity-75"
                    >
                      <Text className="text-xs font-medium text-danger-foreground">解散分组</Text>
                    </Pressable>
                  </View>
                )}
              </View>
            ) : null}

            <View className="gap-2">
              <Text className="text-xs font-medium text-foreground-muted">新建分组并加入</Text>
              <View className="flex-row items-center gap-2">
                <AppTextInput
                  value={state.newName}
                  onChangeText={(newName) =>
                    setState((prev) => ({ ...prev, newName, error: null }))
                  }
                  placeholder="输入分组名称…"
                  returnKeyType="done"
                  onSubmitEditing={handleCreateAndJoin}
                  className="h-10 flex-1 rounded-lg border border-input-border bg-input px-3 text-sm text-foreground"
                />
                <Pressable
                  disabled={busy}
                  accessibilityRole="button"
                  onPress={handleCreateAndJoin}
                  className={cn(
                    "h-10 items-center justify-center rounded-lg bg-primary px-4 active:opacity-80",
                    busy && "opacity-50",
                  )}
                >
                  <Text className="text-sm font-medium text-primary-foreground">加入</Text>
                </Pressable>
              </View>
              {state.error ? (
                <Text className="text-xs text-danger-foreground">{state.error}</Text>
              ) : null}
            </View>

            <View className="gap-2">
              <Text className="text-xs font-medium text-foreground-muted">
                {currentGroup ? "切换到其他分组" : "加入已有分组"}
              </Text>
              {options.length === 0 ? (
                <Text className="text-xs text-foreground-tertiary">暂无已有分组</Text>
              ) : (
                <View className="flex-row flex-wrap gap-2">
                  {options.map((item) => {
                    const isCurrent = currentGroup?.id === item.group.id;
                    return (
                      <Pressable
                        key={item.group.id}
                        disabled={busy || isCurrent}
                        accessibilityRole="button"
                        accessibilityState={{ selected: isCurrent }}
                        onPress={() => handleJoinGroup(item.group)}
                        className={cn(
                          "h-9 flex-row items-center gap-1.5 rounded-full border px-3.5 active:opacity-75",
                          isCurrent ? "border-primary bg-primary" : "border-border bg-grouped-card",
                          busy && "opacity-50",
                        )}
                      >
                        <Text
                          className={cn(
                            "text-xs",
                            isCurrent ? "font-semibold text-primary-foreground" : "text-foreground",
                          )}
                        >
                          {isCurrent ? "✓ " : ""}
                          {item.group.name}
                        </Text>
                        <Text
                          className={cn(
                            "text-xs tabular-nums",
                            isCurrent ? "text-primary-foreground/80" : "text-foreground-muted",
                          )}
                        >
                          {item.count}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </View>
          </>
        )}
      </ScrollView>
    </Sheet>
  );
}
