import { useAtomValue } from "@effect/atom-react";
import {
  childThreadCopy,
  mountedChildActivity,
  createVisibleMountedChildrenAtom,
} from "@t3tools/client-runtime/state/child-threads-cn";
import type { ThreadFamilyRead } from "@t3tools/client-runtime/state/threads";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";

import { CompanyShieldMark } from "~/cn/companyShield/CompanyShield.cn";
import { InlineButton } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { environmentThreadShells } from "~/state/threads";

const mountedChildrenAtom = createVisibleMountedChildrenAtom(
  environmentThreadShells.threadShellsAtom,
  environmentThreadShells.visibleThreadShellsAtom,
);

export function useMountedChildren(ref: ScopedThreadRef) {
  return useAtomValue(mountedChildrenAtom(ref));
}

export function MountedChildren(props: {
  readonly threadRef: ScopedThreadRef;
  readonly read: ThreadFamilyRead;
  readonly onOpen: (threadId: ThreadId) => void;
  readonly note?: string | null;
  readonly className?: string;
}) {
  const resolve = useMessages();
  const copy = childThreadCopy(resolve);
  const visible = useAtomValue(environmentThreadShells.visibleThreadShellsAtom);
  const children = useMountedChildren(props.threadRef);
  return (
    <section
      data-testid="mounted-children"
      className={cn("mb-2 border-b border-border/60 px-2 pb-2 text-xs", props.className)}
    >
      <h3 className="font-medium">{copy.mounted}</h3>
      <p className="mb-1 text-muted-foreground">{props.note ?? copy.mountedHelp}</p>
      {children.length === 0 ? (
        <p className="text-muted-foreground">
          {props.read === "pending"
            ? copy.loading
            : props.read === "failed"
              ? copy.unavailable
              : copy.noMounted}
        </p>
      ) : (
        <ul className="divide-y divide-border/50">
          {children.map((child) => {
            const activity = mountedChildActivity(child, visible, resolve);
            return (
              <li key={child.id} className="py-1">
                <InlineButton className="max-w-full" onClick={() => props.onOpen(child.id)}>
                  <span dir="auto" className="truncate">
                    {child.title}
                  </span>
                  <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
                </InlineButton>
                <CompanyShieldMark tags={child.source.tags} />
                {activity ? <p className="text-muted-foreground">{activity}</p> : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
