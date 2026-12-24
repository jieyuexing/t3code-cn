/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2AppThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { useMessages } from "gt-react";
import { CheckIcon, TagIcon, XIcon } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";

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
  isTagInList,
  makeAutoMarkerInternalTag,
  makeAutoUntagInternalTag,
  normalizeUserTagInput,
  planThreadTagEdit,
  type ThreadTagChange,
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
  const { setThreadTag } = useThreadTags();
  return <ThreadTagsDialogView {...props} setThreadTag={setThreadTag} />;
}

export function ThreadTagsDialogView<T extends ThreadTagDialogThread>(
  props: ThreadTagsDialogProps<T> & ReturnType<typeof useThreadTags>,
) {
  const {
    open,
    onOpenChange,
    thread,
    projectTitle = null,
    allThreads,
    projectTitleOf,
    setThreadTag,
  } = props;
  const m = useMessages();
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

  const activeEdits = useRef(new Set<string>());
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

  const pendingKey = (tag: string) => `${threadKey}\0${tag.trim().toLowerCase()}`;
  const isTagPending = (tag: string): boolean => pendingKeys.has(pendingKey(tag));

  const writeTag = async (tag: string, tagged: boolean): Promise<boolean> => {
    if (!thread) return false;
    const reportError = (message: string) => {
      setDraftState((prev) => (prev.threadKey === threadKey ? { ...prev, error: message } : prev));
    };
    const result = await setThreadTag(
      scopeThreadRef(thread.environmentId, thread.id),
      tag,
      tagged,
    ).catch((error: unknown) => {
      reportError(thrownErrorMessage(error, m) ?? "标签更新失败，请稍后重试");
      return null;
    });
    if (result === null) return false;
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "标签更新失败，请稍后重试",
      );
    }
    return result._tag === "Success";
  };

  const runTagEdit = async (tag: string, changes: ReadonlyArray<ThreadTagChange>) => {
    const key = pendingKey(tag);
    if (activeEdits.current.has(key)) return false;
    activeEdits.current.add(key);
    setPendingKeys((prev) => new Set([...prev, key]));

    let ok = true;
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

  const editTag = async (tag: string, tagged: boolean) => {
    if (!thread) return false;
    setDraftState((prev) => ({ ...prev, error: null }));
    return runTagEdit(tag, planThreadTagEdit(thread, tag, tagged, findMatchingAutoTag(tag)));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!thread) return;
    const parsed = normalizeUserTagInput(draftState.value);
    if (!parsed.ok) {
      setDraftState((prev) => ({ ...prev, error: parsed.error }));
      return;
    }
    if (isTagPending(parsed.value)) return;
    const promoteEtech =
      parsed.value.toUpperCase() === "ETECH" &&
      effectiveTags.some((item) => item.source === "auto" && item.tag.toUpperCase() === "ETECH");
    if (!promoteEtech && isTagInList(currentTags, parsed.value)) {
      setDraftState((prev) => ({ ...prev, error: "该标签已存在" }));
      return;
    }
    if (await editTag(parsed.value, true)) {
      setDraftState((prev) =>
        prev.threadKey === threadKey && prev.value === draftState.value
          ? { ...prev, value: "", error: null }
          : prev,
      );
    }
  };

  const handleRestoreAutoTags = async () => {
    if (!thread || suppressedAutoTags.length === 0) return;
    setDraftState((prev) => ({ ...prev, error: null }));
    for (const tag of suppressedAutoTags) {
      const suppression = findStoredSuppressionTag(thread, tag) ?? makeAutoUntagInternalTag(tag);
      const changes: ThreadTagChange[] = [{ tag: suppression, tagged: false }];
      if (findMatchingAutoTag(tag) === null && findStoredMatchingTag(thread, tag) === null) {
        changes.push({ tag, tagged: true });
        if (findStoredAutoTagMarker(thread, tag) === null) {
          changes.push({ tag: makeAutoMarkerInternalTag(tag), tagged: true });
        }
      }
      if (!(await runTagEdit(tag, changes))) break;
    }
  };

  const parsedDraft = normalizeUserTagInput(draftState.value);
  const isSubmittingInput = parsedDraft.ok && isTagPending(parsedDraft.value);
  const isRestoringAuto = suppressedAutoTags.some(isTagPending);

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
                        onClick={() => void editTag(tag, false)}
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
                const active = isTagInList(currentTags, tag);
                const isPending = isTagPending(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    aria-pressed={active}
                    disabled={isPending}
                    onClick={() => void editTag(tag, !active)}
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
            点常用标签即可添加或移除，修改自动保存。手动移除 ETECH 后，本会话不会再自动加回。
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
