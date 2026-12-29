import { useAtomValue } from "@effect/atom-react";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { useLocale, useMessages } from "gt-react";
import { use } from "react";

import { turnSpeedPref } from "../../cn/settings/displayPrefs.cn";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TimelineRowCtx } from "./timelineRowContext";
import { assistantTurnSpeedAtom, formatTurnSpeedCopy } from "./turnSpeed.cn";

export function AssistantTurnSpeed({
  projectedItem,
  streaming,
}: {
  readonly projectedItem?: OrchestrationV2ProjectedTurnItem | undefined;
  readonly streaming: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const locale = useLocale();
  const resolve = useMessages();
  const shown = turnSpeedPref.useValue();
  const threadRef = ctx?.threadRef ?? null;
  const speed = useAtomValue(
    assistantTurnSpeedAtom(
      shown && !streaming && threadRef !== null && projectedItem !== undefined
        ? {
            environmentId: threadRef.environmentId,
            threadId: projectedItem.sourceThreadId,
            providerTurnId: projectedItem.item.providerTurnId,
            runId: projectedItem.item.runId,
          }
        : null,
    ),
  );
  if (speed === null) return null;

  const copy = formatTurnSpeedCopy(speed, locale, resolve);

  return (
    <SharedTooltipTrigger
      render={<span className="text-muted-foreground text-xs tabular-nums" />}
      label={
        <div className="flex flex-col gap-0.5">
          <span className="text-foreground">{copy.title}</span>
          <span className="text-muted-foreground">{copy.detail}</span>
          {copy.modelLine ? <span className="text-muted-foreground">{copy.modelLine}</span> : null}
          <span className="text-muted-foreground">{copy.note}</span>
        </div>
      }
    >
      {copy.text}
    </SharedTooltipTrigger>
  );
}
