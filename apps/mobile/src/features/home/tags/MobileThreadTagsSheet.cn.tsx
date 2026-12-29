import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import * as Haptics from "expo-haptics";
import { msg, T, useGT, useMessages, type M } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import type { MenuAction } from "@react-native-menu/menu";
import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Sheet } from "../../../components/ui/Sheet";
import { cn } from "../../../lib/cn";
import { appAtomRegistry } from "../../../state/atom-registry";
import { threadEnvironment } from "../../../state/threads";
import { useAtomCommand } from "../../../state/use-atom-command";
import { fetchTargetAutoTagRules } from "./autoTagRules.cn";
import {
  collectMobileTagSuggestions,
  getEffectiveMobileThreadTags,
  getSuppressedAutoTagLabels,
  hasAutoVisibleMarker,
  inferMobileAutoTags,
  isSameTag,
  isTagInList,
  normalizeUserTagInput,
  planThreadTagEdit,
  protectedTagOf,
  resolveTagEditRules,
  type ServerAutoTagTitleRule,
} from "./threadTags.cn";

export const MOBILE_MANAGE_TAGS_MENU_ID = "manage-tags";

export const mobileManageTagsMenuAction = (resolve: M): MenuAction => ({
  id: MOBILE_MANAGE_TAGS_MENU_ID,
  title: resolve(msg("Tags")),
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
  const gt = useGT();
  const m = useMessages();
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
  const activeEdits = useRef(new Set<string>());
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

  const pendingKey = (tag: string) => `${targetKey}\0${tag.trim().toLowerCase()}`;
  const isPending = (tag: string) => pendingKeys.has(pendingKey(tag));

  const reportError = (message: string) => {
    setDraft((prev) => (prev.targetKey === targetKey ? { ...prev, error: message } : prev));
  };

  const writeTag = async (tag: string, tagged: boolean): Promise<boolean> => {
    const result = await executeSetTag({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, tag, tagged },
    }).catch((error: unknown) => {
      reportError(thrownErrorMessage(error, m) ?? gt`Couldn’t update tags. Try again later.`);
      return null;
    });
    if (result === null) return false;
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          gt`Couldn’t update tags. Try again later.`,
      );
    }
    return result._tag === "Success";
  };

  const editTag = async (tag: string, tagged: boolean) => {
    const key = pendingKey(tag);
    if (activeEdits.current.has(key)) return false;
    activeEdits.current.add(key);
    setPendingKeys((prev) => new Set([...prev, key]));
    setDraft((prev) => ({ ...prev, error: null }));

    const rules = await resolveTagEditRules(thread, tagged, props.serverRules, () =>
      fetchTargetAutoTagRules(thread.environmentId),
    );
    if (rules === null) {
      reportError(
        gt`Couldn’t read the computer’s tag rules. The tag is still in place to preserve its protection. Check the connection and try again.`,
      );
    }
    const changes =
      rules === null ? [] : planThreadTagEdit(thread, tag, tagged, findMatchingAutoTag(tag), rules);
    let ok = rules !== null;
    for (const change of changes) {
      ok = await writeTag(change.tag, change.tagged);
      if (!ok) break;
    }
    activeEdits.current.delete(key);
    setPendingKeys((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    return ok;
  };

  const parsedDraft = normalizeUserTagInput(draft.value, props.serverRules);
  const isSubmitting = parsedDraft.ok && isPending(parsedDraft.value);

  const handleAddInput = async () => {
    if (!parsedDraft.ok) {
      setDraft((prev) => ({ ...prev, error: m(parsedDraft.error) }));
      return;
    }
    if (isSubmitting) return;
    const protectedTag = protectedTagOf(props.serverRules);
    const promoteProtected =
      hasAutoVisibleMarker(thread, parsedDraft.value) ||
      (protectedTag !== null &&
        isSameTag(parsedDraft.value, protectedTag) &&
        effectiveTags.some((item) => item.source === "auto" && isSameTag(item.tag, protectedTag)));
    if (!promoteProtected && isTagInList(currentNames, parsedDraft.value)) {
      setDraft((prev) => ({ ...prev, error: gt`This tag already exists` }));
      return;
    }
    if (await editTag(parsedDraft.value, true)) {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      setDraft((prev) =>
        prev.targetKey === targetKey && prev.value === draft.value
          ? { ...prev, value: "", error: null }
          : prev,
      );
    }
  };

  const handleToggleSuggestion = async (tag: string, active: boolean) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    await editTag(tag, !active);
  };

  return (
    <Sheet title={gt`Manage thread tags`} onClose={closeMobileTagEditor}>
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
              placeholder={gt`Enter a new tag name…`}
              returnKeyType="done"
              onSubmitEditing={() => void handleAddInput()}
              className="h-10 flex-1 rounded-lg border border-input-border bg-input px-3 text-sm text-foreground"
            />
            <Pressable
              accessibilityRole="button"
              disabled={isSubmitting}
              onPress={() => void handleAddInput()}
              className="h-10 items-center justify-center rounded-lg bg-primary px-4 active:opacity-80"
            >
              <Text className="text-sm font-medium text-primary-foreground">
                <T>Add</T>
              </Text>
            </Pressable>
          </View>
          {draft.error ? (
            <Text className="text-xs text-danger-foreground">{draft.error}</Text>
          ) : null}
        </View>

        <View className="gap-2">
          <Text className="text-xs font-medium text-foreground-muted">
            <T>Current tags (tap to remove)</T>
          </Text>
          {effectiveTags.length === 0 ? (
            <Text className="text-xs text-foreground-tertiary">
              <T>No tags</T>
            </Text>
          ) : (
            <View className="flex-row flex-wrap gap-2">
              {effectiveTags.map((item) => {
                const busy = isPending(item.tag);
                return (
                  <Pressable
                    key={item.tag.toLowerCase()}
                    disabled={busy}
                    accessibilityRole="button"
                    accessibilityLabel={gt`Remove tag ${{ tag: item.tag }}`}
                    onPress={() => void editTag(item.tag, false)}
                    className={cn(
                      "h-8 flex-row items-center gap-1.5 rounded-full border border-primary bg-primary px-3 active:opacity-75",
                      busy && "opacity-50",
                    )}
                  >
                    <Text className="text-xs font-medium text-primary-foreground">#{item.tag}</Text>
                    {item.source === "auto" ? (
                      <Text className="text-2xs text-primary-foreground/80">
                        <T>Auto</T>
                      </Text>
                    ) : null}
                    <Text className="text-xs text-primary-foreground/80">×</Text>
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>

        <View className="gap-2">
          <Text className="text-xs font-medium text-foreground-muted">
            <T>Suggested tags (tap to toggle)</T>
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {suggestions.map((tag) => {
              const active = isTagInList(currentNames, tag);
              const busy = isPending(tag);
              return (
                <Pressable
                  key={tag.toLowerCase()}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => void handleToggleSuggestion(tag, active)}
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
              <T>Removed automatic tags (tap to restore)</T>
            </Text>
            <View className="flex-row flex-wrap gap-2">
              {suppressedTags.map((tag) => {
                const busy = isPending(tag);
                return (
                  <Pressable
                    key={tag.toLowerCase()}
                    disabled={busy}
                    accessibilityRole="button"
                    onPress={() => void editTag(tag, true)}
                    className={cn(
                      "h-8 flex-row items-center gap-1 rounded-full border border-dashed border-border bg-grouped-card px-3 active:opacity-75",
                      busy && "opacity-50",
                    )}
                  >
                    <Text className="text-xs text-foreground-muted">{gt`+ Restore #${{ tag }}`}</Text>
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
