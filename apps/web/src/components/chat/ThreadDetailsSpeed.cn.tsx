import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useLocale, useMessages } from "gt-react";

import { turnSpeedPref } from "../../cn/settings/displayPrefs.cn";
import { useQuietThreadShell } from "../../state/entities";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { UsageRow } from "./ThreadDetailsUsage";
import { formatThreadSpeedCopy, threadSpeedSummaryAtom } from "./turnSpeed.cn";

export function ThreadDetailsSpeed({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const shell = useQuietThreadShell(threadRef);
  const shown = turnSpeedPref.useValue();
  const summary = useAtomValue(threadSpeedSummaryAtom(shown && shell !== null ? threadRef : null));
  const locale = useLocale();
  const resolve = useMessages();
  if (summary === null) return null;

  const copy = formatThreadSpeedCopy(summary, locale, resolve);

  return (
    <div
      data-thread-details-block
      className="border-border/65 [[data-thread-details-block]:not(:empty)~&]:border-t [[data-thread-details-unit]:has([data-thread-details-block]>*)~&]:border-t"
    >
      <ThreadDetailsSection
        headingId="thread-details-speed-heading"
        title={copy.sectionTitle}
        showHeading={false}
        separated={false}
      >
        <div className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 text-xs">
          <UsageRow
            label={copy.label}
            fill={null}
            tone={null}
            value={copy.value}
            ariaValue={copy.ariaValue}
            description={copy.description}
            opensUsage
            tooltip={
              <>
                <span className="text-foreground">{copy.latestTitle}</span>
                <span className="text-muted-foreground">{copy.latestDetail}</span>
                {copy.latestModelLine ? (
                  <span className="text-muted-foreground">{copy.latestModelLine}</span>
                ) : null}
                {copy.averageLine ? (
                  <span className="text-foreground">{copy.averageLine}</span>
                ) : null}
                <span className="text-muted-foreground">{copy.note}</span>
              </>
            }
          />
        </div>
      </ThreadDetailsSection>
    </div>
  );
}
