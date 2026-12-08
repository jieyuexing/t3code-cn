/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type OrchestrationV2AppThreadLineage,
  type ThreadId,
} from "@t3tools/contracts";
import { CheckIcon, TagIcon, XIcon } from "lucide-react";
import { useState, type FormEvent } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { m } from "~/i18n/messages";
import { cn } from "~/lib/utils";

import { useServerAutoTagTitleRules } from "./autoTagRulesStore.cn";
import {
  collectTagSuggestions,
  findStoredAutoTagMarker,
  findStoredMatchingTag,
  findStoredSuppressionTag,
  getEffectiveThreadTags,
  getSuppressedAutoTagLabels,
  inferAutoThreadTags,
  makeAutoMarkerInternalTag,
  makeAutoUntagInternalTag,
  normalizeUserTagInput,
  threadHasEffectiveTag,
  type ThreadTagSource,
} from "./threadTags.logic";
import { useThreadTags } from "./useThreadTags";

export interface ThreadTagDialogThread extends ThreadTagSource {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly title: string;
  readonly archivedAt?: string | null | undefined;
  readonly deletedAt?: string | null | undefined;
  readonly lineage?: OrchestrationV2AppThreadLineage | undefined;
}

export interface ThreadTagsDialogProps<T extends ThreadTagDialogThread = ThreadTagDialogThread> {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly thread: T | null;
  readonly projectTitle?: string | null | undefined;
  readonly allThreads: ReadonlyArray<T>;
  readonly projectTitleOf?: ((thread: T) => string | null | undefined) | undefined;
}

export function ThreadTagsDialog<T extends ThreadTagDialogThread = ThreadTagDialogThread>(
  props: ThreadTagsDialogProps<T>,
) {
  const { open, onOpenChange, thread, projectTitle = null, allThreads, projectTitleOf } = props;
  const { setThreadTag } = useThreadTags();
  const serverAutoTagRules = useServerAutoTagTitleRules();
  const threadKey = thread
    ? scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
    : null;

  const [draftState, setDraftState] = useState<{
    readonly threadKey: string | null;
    readonly open: boolean;
    readonly value: string;
    readonly error: string | null;
  }>({
    threadKey,
    open,
    value: "",
    error: null,
  });
  if (draftState.threadKey !== threadKey || draftState.open !== open) {
    setDraftState({
      threadKey,
      open,
      value: "",
      error: null,
    });
  }

  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());

  const effectiveTags = thread
    ? getEffectiveThreadTags(thread, projectTitle, serverAutoTagRules)
    : [];
  const currentTags = effectiveTags.map((item) => item.tag);
  const autoTags = thread ? inferAutoThreadTags(thread, projectTitle, serverAutoTagRules) : [];
  const suppressedAutoTags = thread
    ? getSuppressedAutoTagLabels(thread, projectTitle, serverAutoTagRules)
    : [];
  const suggestions = collectTagSuggestions(
    allThreads,
    currentTags,
    projectTitleOf,
    serverAutoTagRules,
  );

  const findMatchingAutoTag = (tag: string): string | null => {
    const needle = tag.trim().toLowerCase();
    return autoTags.find((candidate) => candidate.toLowerCase() === needle) ?? null;
  };

  const isTagPending = (tag: string): boolean => {
    const key = tag.trim().toLowerCase();
    return (
      pendingKeys.has(key) ||
      pendingKeys.has(makeAutoMarkerInternalTag(tag)) ||
      pendingKeys.has(makeAutoUntagInternalTag(tag))
    );
  };

  const removePendingKey = (key: string) => {
    setPendingKeys((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  };

  const runTagMutation = async (tag: string, tagged: boolean): Promise<boolean> => {
    if (!thread) return false;
    const key = tag.trim().toLowerCase();
    if (pendingKeys.has(key)) return false;

    setPendingKeys((prev) => new Set([...prev, key]));
    const result = await setThreadTag(
      scopeThreadRef(thread.environmentId, thread.id),
      tag,
      tagged,
    ).catch((error: unknown) => {
      removePendingKey(key);
      const message = thrownErrorMessage(error, m) ?? "标签更新失败，请稍后重试";
      setDraftState((prev) => ({ ...prev, error: message }));
      return null;
    });
    removePendingKey(key);
    if (result === null) return false;
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const message =
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "标签更新失败，请稍后重试";
      setDraftState((prev) => ({ ...prev, error: message }));
      return false;
    }
    return result._tag === "Success";
  };

  const applyAddOrRestoreTag = async (tag: string): Promise<boolean> => {
    if (!thread) return false;
    const storedSuppression = findStoredSuppressionTag(thread, tag);
    if (storedSuppression !== null) {
      const ok = await runTagMutation(storedSuppression, false);
      if (!ok) return false;
    }
    const matchingAuto = findMatchingAutoTag(tag);
    if (matchingAuto === null || matchingAuto !== tag) {
      return runTagMutation(tag, true);
    }
    return true;
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!thread) return;
    const parsed = normalizeUserTagInput(draftState.value);
    if (!parsed.ok) {
      setDraftState((prev) => ({ ...prev, error: parsed.error }));
      return;
    }
    if (threadHasEffectiveTag(thread, parsed.value, projectTitle, serverAutoTagRules)) {
      setDraftState((prev) => ({ ...prev, error: "该标签已存在" }));
      return;
    }
    const ok = await applyAddOrRestoreTag(parsed.value);
    if (ok) {
      setDraftState((prev) => ({ ...prev, value: "", error: null }));
    }
  };

  const handleRemoveTag = async (tag: string) => {
    if (!thread) return;
    setDraftState((prev) => ({ ...prev, error: null }));
    const storedManual = findStoredMatchingTag(thread, tag);
    if (storedManual !== null) {
      const ok = await runTagMutation(storedManual, false);
      if (!ok) return;
    }
    const storedAutoMarker = findStoredAutoTagMarker(thread, tag);
    if (storedAutoMarker !== null) {
      const ok = await runTagMutation(storedAutoMarker, false);
      if (!ok) return;
    }
    if (
      (findMatchingAutoTag(tag) !== null || storedAutoMarker !== null) &&
      findStoredSuppressionTag(thread, tag) === null
    ) {
      await runTagMutation(makeAutoUntagInternalTag(tag), true);
    }
  };

  const handleToggleSuggestion = async (tag: string) => {
    if (!thread) return;
    setDraftState((prev) => ({ ...prev, error: null }));
    const active = threadHasEffectiveTag(thread, tag, projectTitle, serverAutoTagRules);
    if (active) {
      await handleRemoveTag(tag);
    } else {
      await applyAddOrRestoreTag(tag);
    }
  };

  const handleRestoreAutoTags = async () => {
    if (!thread || suppressedAutoTags.length === 0) return;
    setDraftState((prev) => ({ ...prev, error: null }));
    for (const autoTag of suppressedAutoTags) {
      const storedSuppression =
        findStoredSuppressionTag(thread, autoTag) ?? makeAutoUntagInternalTag(autoTag);
      const ok = await runTagMutation(storedSuppression, false);
      if (!ok) break;
      if (
        findMatchingAutoTag(autoTag) === null &&
        findStoredMatchingTag(thread, autoTag) === null
      ) {
        const addedTag = await runTagMutation(autoTag, true);
        if (!addedTag) break;
        if (findStoredAutoTagMarker(thread, autoTag) === null) {
          const addedMarker = await runTagMutation(makeAutoMarkerInternalTag(autoTag), true);
          if (!addedMarker) break;
        }
      }
    }
  };

  const normalizedDraft = draftState.value.trim().toLowerCase();
  const isSubmittingInput = normalizedDraft.length > 0 && pendingKeys.has(normalizedDraft);
  const isRestoringAuto = suppressedAutoTags.some((tag) =>
    pendingKeys.has(makeAutoUntagInternalTag(tag)),
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2 text-base">
              <TagIcon aria-hidden className="size-4 text-muted-foreground" />
              <span>管理会话标签</span>
            </span>
          </DialogTitle>
          <DialogDescription>
            <span className="block truncate">{thread?.title ?? ""}</span>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">当前标签</div>
            {effectiveTags.length === 0 ? (
              <p className="text-xs text-muted-foreground">暂无标签</p>
            ) : (
              <div data-thread-current-tags className="flex flex-wrap items-center gap-1.5">
                {effectiveTags.map(({ tag, source }) => {
                  const isPending = isTagPending(tag);
                  return (
                    <span
                      key={tag}
                      className="inline-flex h-6 items-center gap-1 rounded-full border border-border bg-muted/50 pl-2 pr-1 text-xs text-foreground"
                    >
                      <span>#{tag}</span>
                      {source === "auto" ? (
                        <span className="rounded-sm bg-background/80 px-1 text-3xs leading-4 text-muted-foreground">
                          自动
                        </span>
                      ) : null}
                      <button
                        type="button"
                        aria-label={`移除标签 ${tag}`}
                        disabled={isPending}
                        onClick={() => void handleRemoveTag(tag)}
                        className="inline-flex size-4 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                      >
                        <XIcon aria-hidden className="size-3" />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
            {suppressedAutoTags.length > 0 ? (
              <div
                data-thread-suppressed-auto-tags
                className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs text-muted-foreground"
              >
                <span>已隐藏自动标签：{suppressedAutoTags.map((tag) => `#${tag}`).join("、")}</span>
                <button
                  type="button"
                  disabled={isRestoringAuto}
                  onClick={() => void handleRestoreAutoTags()}
                  className="cursor-pointer font-medium text-primary underline-offset-2 hover:underline disabled:pointer-events-none disabled:opacity-50"
                >
                  恢复自动标签
                </button>
              </div>
            ) : null}
          </div>

          <form onSubmit={(event) => void handleSubmit(event)} className="space-y-1.5">
            <div className="flex items-center gap-2">
              <Input
                value={draftState.value}
                onChange={(event) =>
                  setDraftState((prev) => ({
                    ...prev,
                    value: event.target.value,
                    error: null,
                  }))
                }
                placeholder="输入新标签，回车添加…"
                aria-label="输入新标签"
                size="compact"
              />
              <Button type="submit" size="sm" disabled={isSubmittingInput}>
                添加
              </Button>
            </div>
            {draftState.error ? (
              <p role="alert" className="text-xs text-destructive">
                {draftState.error}
              </p>
            ) : null}
          </form>

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">常用与已有标签</div>
            <div data-thread-suggested-tags className="flex flex-wrap items-center gap-1.5">
              {suggestions.map((tag) => {
                const active = thread
                  ? threadHasEffectiveTag(thread, tag, projectTitle, serverAutoTagRules)
                  : false;
                const isPending = isTagPending(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    aria-pressed={active}
                    disabled={isPending}
                    onClick={() => void handleToggleSuggestion(tag)}
                    className={cn(
                      "inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-xs transition-colors outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
                      active
                        ? "border-primary/40 bg-primary/12 font-medium text-primary"
                        : "border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    {active ? <CheckIcon aria-hidden className="size-3" /> : null}
                    <span>{tag}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <p className="text-xs text-muted-foreground">
            系统会按标题自动打标签；你可以随时增删覆盖，修改会随会话持久保存。
          </p>
        </DialogPanel>

        <DialogFooter variant="bare">
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            完成
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
