import { useGT } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Marks a heading whose saved parent is inside the group itself, so it lists at the top level. */
export function SidebarGroupConflict() {
  const gt = useGT();
  const label = gt`Two devices moved these groups into each other. To fix it, move one of them again.`;
  return (
    <SharedTooltipTrigger
      render={<span role="img" aria-label={label} className="shrink-0 text-warning-foreground" />}
      label={label}
      align="start"
    >
      <TriangleAlertIcon aria-hidden className="size-3.5" />
    </SharedTooltipTrigger>
  );
}
