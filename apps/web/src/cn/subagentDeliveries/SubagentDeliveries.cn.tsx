import {
  deriveSubagentDeliveries,
  type SubagentDelivery,
} from "@t3tools/client-runtime/state/subagent-deliveries-cn";
import type { ThreadSubagentOverviewRow } from "@t3tools/client-runtime/state/thread-subagents";
import { type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, ChevronDownIcon } from "lucide-react";
import { useId, useState } from "react";

import { InlineButton } from "~/components/ui/button";
import { useLocalStorage, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";

const seenSchema = Schema.Record(Schema.String, Schema.String);
const emptySeen: typeof seenSchema.Type = {};
function useDeliveryCopy() {
  const gt = useGT();
  return {
    title: gt`Deliveries`,
    pending: (count: number) => gt`${{ count }} to review`,
    thread: gt`Source thread`,
    markSeen: gt`Mark as seen`,
    seen: gt`Seen`,
    restore: gt`Mark as pending review`,
  };
}

interface Props {
  readonly threadRef: ScopedThreadRef;
  readonly rows: readonly ThreadSubagentOverviewRow[];
  readonly onOpen: (id: ThreadId) => void;
}

function SubagentDeliveryList({
  deliveries,
  copy,
  isSeen,
  toggleSeen,
  onOpen,
}: {
  readonly deliveries: readonly SubagentDelivery[];
  readonly copy: ReturnType<typeof useDeliveryCopy>;
  readonly isSeen: (delivery: SubagentDelivery) => boolean;
  readonly toggleSeen: (delivery: SubagentDelivery) => void;
  readonly onOpen: Props["onOpen"];
}) {
  return (
    <ul className="min-w-0 divide-y divide-border/50">
      {deliveries.map((delivery) => {
        const seen = isSeen(delivery);
        const title = delivery.title || copy.thread;
        return (
          <li key={delivery.childThreadId} className="min-w-0 space-y-0.5 px-2 py-1.5">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2">
              <InlineButton
                className="min-w-0 max-w-full"
                title={title}
                onClick={() => onOpen(delivery.childThreadId)}
              >
                <span dir={textDirection(title)} className="min-w-0 truncate">
                  {title}
                </span>
                <ArrowUpRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
              </InlineButton>
              <InlineButton tone="muted" onClick={() => toggleSeen(delivery)}>
                {seen ? `${copy.seen} · ${copy.restore}` : copy.markSeen}
              </InlineButton>
            </div>
            <p dir="auto" className="line-clamp-2 [overflow-wrap:anywhere] text-muted-foreground">
              {delivery.summary}
            </p>
            {delivery.references.length > 0 ? (
              <ul className="flex min-w-0 flex-wrap gap-x-2 text-muted-foreground">
                {delivery.references.map((reference) => (
                  <li
                    key={reference}
                    dir="ltr"
                    className="max-w-full font-mono [overflow-wrap:anywhere]"
                  >
                    {reference}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function SubagentDeliveries({ threadRef, rows, onOpen }: Props) {
  const copy = useDeliveryCopy();
  const key = `t3code:subagent-deliveries:seen:v1:${JSON.stringify([threadRef.environmentId, threadRef.threadId])}`;
  const [storedSeen] = useLocalStorage(key, emptySeen, seenSchema);
  const [temporarySeen, setTemporarySeen] = useState<ReadonlyMap<ThreadId, string>>(
    () => new Map(),
  );
  const [open, setOpen] = useState(false);
  const id = useId();
  const deliveries = deriveSubagentDeliveries(rows);
  if (deliveries.length === 0) return null;

  const isSeen = ({ childThreadId, version, temporaryKey }: SubagentDelivery) =>
    version
      ? storedSeen[childThreadId] === version
      : temporarySeen.get(childThreadId) === temporaryKey;
  const toggleSeen = ({ childThreadId, version, temporaryKey }: SubagentDelivery) => {
    if (version) {
      writeLocalStorageValue(
        key,
        (current) => {
          if (current[childThreadId] !== version) return { ...current, [childThreadId]: version };
          const next = { ...current };
          delete next[childThreadId];
          return next;
        },
        emptySeen,
        seenSchema,
        { keepRejected: true },
      );
    } else {
      const next = new Map(temporarySeen);
      if (next.get(childThreadId) === temporaryKey) next.delete(childThreadId);
      else next.set(childThreadId, temporaryKey);
      setTemporarySeen(next);
    }
  };
  const pending = deliveries.filter((delivery) => !isSeen(delivery)).length;

  return (
    <section
      data-subagent-deliveries=""
      className="mb-1 min-w-0 border-b border-border/60 pb-1 text-xs"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        className="flex min-h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-start hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        onClick={() => setOpen(!open)}
      >
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-muted-foreground",
            !open && "-rotate-90 rtl:rotate-90",
          )}
        />
        <span className="min-w-0 truncate font-medium">{copy.title}</span>
        <span className="ms-auto shrink-0 whitespace-nowrap text-muted-foreground tabular-nums">
          {copy.pending(pending)}
        </span>
      </button>
      <div id={id} hidden={!open}>
        {open ? (
          <SubagentDeliveryList
            deliveries={deliveries}
            copy={copy}
            isSeen={isSeen}
            toggleSeen={toggleSeen}
            onOpen={onOpen}
          />
        ) : null}
      </div>
    </section>
  );
}
