import { useAtomValue } from "@effect/atom-react";
import {
  childThreadCopy,
  mountedChildActivity,
  visibleMountedChildren,
} from "@t3tools/client-runtime/state/child-threads-cn";
import type { ThreadFamilyRead } from "@t3tools/client-runtime/state/threads";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";

import { CompanyShieldMark } from "~/cn/companyShield/CompanyShield.cn";
import { InlineButton } from "~/components/ui/button";
import { environmentThreadShells } from "~/state/threads";

export function MountedChildren(props: {
  readonly threadRef: ScopedThreadRef;
  readonly read: ThreadFamilyRead;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  const resolve = useMessages();
  const copy = childThreadCopy(resolve);
  const threads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const visible = useAtomValue(environmentThreadShells.visibleThreadShellsAtom);
  const children = visibleMountedChildren(props.threadRef, threads, visible);
  return (
    <section className="mb-2 border-b border-border/60 px-2 pb-2 text-xs">
      <h3 className="font-medium">{copy.mounted}</h3>
      <p className="mb-1 text-muted-foreground">{copy.mountedHelp}</p>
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
