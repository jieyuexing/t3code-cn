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

import {
  collectTagSuggestions,
  findStoredMatchingTag,
  getUserThreadTags,
  normalizeUserTagInput,
  threadHasUserTag,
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

export interface ThreadTagsDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly thread: ThreadTagDialogThread | null;
  readonly allThreads: ReadonlyArray<ThreadTagDialogThread>;
}

export function ThreadTagsDialog(props: ThreadTagsDialogProps) {
  const { open, onOpenChange, thread, allThreads } = props;
  const { setThreadTag } = useThreadTags();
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

  const currentTags = thread ? getUserThreadTags(thread) : [];
  const suggestions = collectTagSuggestions(allThreads, currentTags);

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

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!thread) return;
    const parsed = normalizeUserTagInput(draftState.value);
    if (!parsed.ok) {
      setDraftState((prev) => ({ ...prev, error: parsed.error }));
      return;
    }
    if (threadHasUserTag(thread, parsed.value)) {
      setDraftState((prev) => ({ ...prev, error: "该标签已存在" }));
      return;
    }
    const ok = await runTagMutation(parsed.value, true);
    if (ok) {
      setDraftState((prev) => ({ ...prev, value: "", error: null }));
    }
  };

  const handleRemoveTag = async (tag: string) => {
    if (!thread) return;
    const stored = findStoredMatchingTag(thread, tag) ?? tag;
    setDraftState((prev) => ({ ...prev, error: null }));
    await runTagMutation(stored, false);
  };

  const handleToggleSuggestion = async (tag: string) => {
    if (!thread) return;
    setDraftState((prev) => ({ ...prev, error: null }));
    const active = threadHasUserTag(thread, tag);
    if (active) {
      const stored = findStoredMatchingTag(thread, tag) ?? tag;
      await runTagMutation(stored, false);
    } else {
      await runTagMutation(tag, true);
    }
  };

  const normalizedDraft = draftState.value.trim().toLowerCase();
  const isSubmittingInput = normalizedDraft.length > 0 && pendingKeys.has(normalizedDraft);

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
            {currentTags.length === 0 ? (
              <p className="text-xs text-muted-foreground">暂无标签</p>
            ) : (
              <div data-thread-current-tags className="flex flex-wrap items-center gap-1.5">
                {currentTags.map((tag) => {
                  const isPending = pendingKeys.has(tag.toLowerCase());
                  return (
                    <span
                      key={tag}
                      className="inline-flex h-6 items-center gap-1 rounded-full border border-border bg-muted/50 pl-2 pr-1 text-xs text-foreground"
                    >
                      <span>#{tag}</span>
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
                const active = thread ? threadHasUserTag(thread, tag) : false;
                const isPending = pendingKeys.has(tag.toLowerCase());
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
            打上 ETECH 标签会自动归入左侧 ETECH 分桶；标签随会话持久化保存。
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
