/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import type { MenuAction } from "@react-native-menu/menu";
import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Sheet } from "../../../components/ui/Sheet";
import { m } from "../../../i18n/messages";
import { cn } from "../../../lib/cn";
import { appAtomRegistry } from "../../../state/atom-registry";
import { threadEnvironment } from "../../../state/threads";
import { useAtomCommand } from "../../../state/use-atom-command";
import {
  collectMobileTagSuggestions,
  findStoredAutoTagMarker,
  findStoredMatchingTag,
  findStoredSuppressionTag,
  getEffectiveMobileThreadTags,
  getSuppressedAutoTagLabels,
  inferMobileAutoTags,
  isSameTag,
  makeAutoMarkerInternalTag,
  makeAutoUntagInternalTag,
  normalizeUserTagInput,
  type ServerAutoTagTitleRule,
} from "./threadTags.cn";

export const MOBILE_MANAGE_TAGS_MENU_ID = "manage-tags";

export const mobileManageTagsMenuAction = (): MenuAction => ({
  id: MOBILE_MANAGE_TAGS_MENU_ID,
  title: "标签",
  image: "tag",
});

export const mobileTagEditorThreadAtom = Atom.make<ScopedThreadRef | null>(null).pipe(
  Atom.withLabel("mobile-cn:tag-editor-thread"),
);

export function openMobileTagEditor(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) {
  appAtomRegistry.set(mobileTagEditorThreadAtom, scopeThreadRef(thread.environmentId, thread.id));
}

export function closeMobileTagEditor() {
  appAtomRegistry.set(mobileTagEditorThreadAtom, null);
}

export function MobileThreadTagsSheet(props: {
  readonly allThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projectTitleByKey: ReadonlyMap<string, string>;
  readonly serverRules: ReadonlyArray<ServerAutoTagTitleRule>;
}) {
  const targetRef = useAtomValue(mobileTagEditorThreadAtom);
  const executeSetTag = useAtomCommand(threadEnvironment.setTag, { reportFailure: false });
  const targetKey = targetRef === null ? null : scopedThreadKey(targetRef);

  const [draft, setDraft] = useState<{
    readonly targetKey: string | null;
    readonly value: string;
    readonly error: string | null;
  }>({ targetKey, value: "", error: null });
  if (draft.targetKey !== targetKey) {
    setDraft({ targetKey, value: "", error: null });
  }
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());

  if (targetRef === null) return null;

  const thread =
    props.allThreads.find(
      (candidate) =>
        candidate.environmentId === targetRef.environmentId && candidate.id === targetRef.threadId,
    ) ?? null;

  if (thread === null) return null;

  const projectTitleOf = (candidate: EnvironmentThreadShell) =>
    props.projectTitleByKey.get(`${candidate.environmentId}:${candidate.projectId}`) ?? null;
  const projectTitle = projectTitleOf(thread);

  const effectiveTags = getEffectiveMobileThreadTags(thread, projectTitle, props.serverRules);
  const currentNames = effectiveTags.map((item) => item.tag);
  const autoTags = inferMobileAutoTags(thread, projectTitle, props.serverRules);
  const suppressedTags = getSuppressedAutoTagLabels(thread, projectTitle, props.serverRules);
  const suggestions = collectMobileTagSuggestions(
    props.allThreads,
    currentNames,
    projectTitleOf,
    props.serverRules,
  );

  const findMatchingAutoTag = (tag: string): string | null =>
    autoTags.find((candidate) => isSameTag(candidate, tag)) ?? null;

  const isPending = (tag: string): boolean => {
    const key = tag.trim().toLowerCase();
    return (
      pendingKeys.has(key) ||
      pendingKeys.has(makeAutoMarkerInternalTag(tag)) ||
      pendingKeys.has(makeAutoUntagInternalTag(tag))
    );
  };

  const dropPendingKey = (key: string) => {
    setPendingKeys((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  };

  const runSetTag = async (tag: string, tagged: boolean): Promise<boolean> => {
    const key = tag.trim().toLowerCase();
    if (pendingKeys.has(key)) return false;
    setPendingKeys((prev) => new Set([...prev, key]));
    const result = await executeSetTag({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, tag, tagged },
    }).catch((error: unknown) => {
      dropPendingKey(key);
      const message = thrownErrorMessage(error, m) ?? "标签更新失败，请稍后重试";
      setDraft((prev) => ({ ...prev, error: message }));
      return null;
    });
    dropPendingKey(key);
    if (result === null) return false;
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const message =
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "标签更新失败，请稍后重试";
      setDraft((prev) => ({ ...prev, error: message }));
      return false;
    }
    return result._tag === "Success";
  };

  const addOrRestoreTag = async (tag: string): Promise<boolean> => {
    const storedSuppression = findStoredSuppressionTag(thread, tag);
    if (storedSuppression !== null) {
      const ok = await runSetTag(storedSuppression, false);
      if (!ok) return false;
    }
    const matchingAuto = findMatchingAutoTag(tag);
    if (matchingAuto === null || matchingAuto !== tag) {
      return runSetTag(tag, true);
    }
    return true;
  };

  const removeTag = async (tag: string) => {
    setDraft((prev) => ({ ...prev, error: null }));
    const storedManual = findStoredMatchingTag(thread, tag);
    if (storedManual !== null) {
      const ok = await runSetTag(storedManual, false);
      if (!ok) return;
    }
    const storedAutoMarker = findStoredAutoTagMarker(thread, tag);
    if (storedAutoMarker !== null) {
      const ok = await runSetTag(storedAutoMarker, false);
      if (!ok) return;
    }
    if (
      (findMatchingAutoTag(tag) !== null || storedAutoMarker !== null) &&
      findStoredSuppressionTag(thread, tag) === null
    ) {
      await runSetTag(makeAutoUntagInternalTag(tag), true);
    }
  };

  const handleAddInput = async () => {
    const parsed = normalizeUserTagInput(draft.value);
    if (!parsed.ok) {
      setDraft((prev) => ({ ...prev, error: parsed.error }));
      return;
    }
    if (currentNames.some((candidate) => isSameTag(candidate, parsed.value))) {
      setDraft((prev) => ({ ...prev, error: "该标签已存在" }));
      return;
    }
    setDraft((prev) => ({ ...prev, error: null }));
    const ok = await addOrRestoreTag(parsed.value);
    if (ok) {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      setDraft((prev) => ({ ...prev, value: "", error: null }));
    }
  };

  const handleToggleSuggestion = async (tag: string) => {
    setDraft((prev) => ({ ...prev, error: null }));
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    if (currentNames.some((candidate) => isSameTag(candidate, tag))) {
      await removeTag(tag);
    } else {
      await addOrRestoreTag(tag);
    }
  };

  return (
    <Sheet title="管理会话标签" onClose={closeMobileTagEditor}>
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

        <View className="gap-2">
          <View className="flex-row items-center gap-2">
            <AppTextInput
              value={draft.value}
              onChangeText={(value) => setDraft((prev) => ({ ...prev, value, error: null }))}
              placeholder="输入新标签名…"
              returnKeyType="done"
              onSubmitEditing={() => void handleAddInput()}
              className="h-10 flex-1 rounded-lg border border-input-border bg-input px-3 text-sm text-foreground"
            />
            <Pressable
              accessibilityRole="button"
              onPress={() => void handleAddInput()}
              className="h-10 items-center justify-center rounded-lg bg-primary px-4 active:opacity-80"
            >
              <Text className="text-sm font-medium text-primary-foreground">添加</Text>
            </Pressable>
          </View>
          {draft.error ? (
            <Text className="text-xs text-danger-foreground">{draft.error}</Text>
          ) : null}
        </View>

        <View className="gap-2">
          <Text className="text-xs font-medium text-foreground-muted">当前标签（点按移除）</Text>
          {effectiveTags.length === 0 ? (
            <Text className="text-xs text-foreground-tertiary">暂无标签</Text>
          ) : (
            <View className="flex-row flex-wrap gap-2">
              {effectiveTags.map((item) => {
                const busy = isPending(item.tag);
                return (
                  <Pressable
                    key={item.tag.toLowerCase()}
                    disabled={busy}
                    accessibilityRole="button"
                    accessibilityLabel={`移除标签 ${item.tag}`}
                    onPress={() => void removeTag(item.tag)}
                    className={cn(
                      "h-8 flex-row items-center gap-1.5 rounded-full border border-primary bg-primary px-3 active:opacity-75",
                      busy && "opacity-50",
                    )}
                  >
                    <Text className="text-xs font-medium text-primary-foreground">#{item.tag}</Text>
                    {item.source === "auto" ? (
                      <Text className="text-2xs text-primary-foreground/80">自动</Text>
                    ) : null}
                    <Text className="text-xs text-primary-foreground/80">×</Text>
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>

        <View className="gap-2">
          <Text className="text-xs font-medium text-foreground-muted">常用标签（点按切换）</Text>
          <View className="flex-row flex-wrap gap-2">
            {suggestions.map((tag) => {
              const active = currentNames.some((candidate) => isSameTag(candidate, tag));
              const busy = isPending(tag);
              return (
                <Pressable
                  key={tag.toLowerCase()}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => void handleToggleSuggestion(tag)}
                  className={cn(
                    "h-8 flex-row items-center gap-1 rounded-full border px-3 active:opacity-75",
                    active ? "border-primary bg-primary" : "border-border bg-grouped-card",
                    busy && "opacity-50",
                  )}
                >
                  <Text
                    className={cn(
                      "text-xs",
                      active ? "font-semibold text-primary-foreground" : "text-foreground",
                    )}
                  >
                    {active ? "✓ " : ""}#{tag}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {suppressedTags.length > 0 ? (
          <View className="gap-2">
            <Text className="text-xs font-medium text-foreground-muted">
              已移除的自动标签（点按恢复）
            </Text>
            <View className="flex-row flex-wrap gap-2">
              {suppressedTags.map((tag) => {
                const busy = isPending(tag);
                return (
                  <Pressable
                    key={tag.toLowerCase()}
                    disabled={busy}
                    accessibilityRole="button"
                    onPress={() => void addOrRestoreTag(tag)}
                    className={cn(
                      "h-8 flex-row items-center gap-1 rounded-full border border-dashed border-border bg-grouped-card px-3 active:opacity-75",
                      busy && "opacity-50",
                    )}
                  >
                    <Text className="text-xs text-foreground-muted">+ 恢复 #{tag}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}
