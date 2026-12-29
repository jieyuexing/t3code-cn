import { carriesCompanyData } from "@t3tools/contracts/threadTags";
import { T, useGT } from "gt-react";
import { ShieldCheckIcon } from "lucide-react";
import type { ReactNode, SyntheticEvent } from "react";

import { InlineButton } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";

interface CompanyShieldProps {
  /** 原始持久标签（`thread.source.tags`），旧标记和自动标记也算数。 */
  readonly tags: ReadonlyArray<string> | undefined;
  readonly className?: string | undefined;
}

// 弹层经 portal 渲染，React 事件仍会冒泡到会话行：点按不能顺带打开、拖动或改名。
const stop = (event: SyntheticEvent) => event.stopPropagation();

function ShieldGlyph() {
  return <ShieldCheckIcon aria-hidden className="size-3.5 shrink-0 text-info-foreground" />;
}

function ShieldText() {
  return (
    <span className="block max-w-56 text-left text-xs whitespace-normal">
      <span className="block font-medium text-foreground">
        <T>Company data protection is on</T>
      </span>
      <span className="block text-muted-foreground">
        <T>Model and device dispatch is restricted for this thread.</T>
      </span>
    </span>
  );
}

/** 标题旁的只读小盾牌。悬停和键盘聚焦出提示，点击、回车弹出同一段说明。 */
export function CompanyShield(props: CompanyShieldProps) {
  const gt = useGT();
  if (!carriesCompanyData(props.tags ?? [])) return null;
  return (
    <Popover>
      <SharedTooltipTrigger
        label={<ShieldText />}
        render={
          <PopoverTrigger
            render={<InlineButton />}
            data-company-shield
            aria-label={gt`Company data protection is on`}
            className={cn(
              "relative h-5 justify-center pointer-coarse:after:absolute pointer-coarse:after:-inset-2",
              props.className,
            )}
            onClick={stop}
            onDoubleClick={stop}
            onPointerDown={stop}
            // 行的悬停卡也听聚焦，不拦住会盖掉盾牌自己的提示。
            onFocus={stop}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") event.stopPropagation();
            }}
          />
        }
      >
        <ShieldGlyph />
      </SharedTooltipTrigger>
      <PopoverPopup tooltipStyle side="top">
        <span
          className="block"
          onClick={stop}
          onDoubleClick={stop}
          onPointerDown={stop}
          onContextMenu={stop}
          onKeyDown={stop}
        >
          <ShieldText />
        </span>
      </PopoverPopup>
    </Popover>
  );
}

/** 整行本身是按钮时只画图标，说明由 `CompanyShieldNote` 放进该行的悬停卡。 */
export function CompanyShieldMark(props: CompanyShieldProps) {
  const gt = useGT();
  if (!carriesCompanyData(props.tags ?? [])) return null;
  return (
    <span
      role="img"
      data-company-shield
      aria-label={gt`Company data protection is on`}
      className={cn("inline-flex shrink-0 items-center", props.className)}
    >
      <ShieldGlyph />
    </span>
  );
}

export function CompanyShieldNote(props: CompanyShieldProps): ReactNode {
  if (!carriesCompanyData(props.tags ?? [])) return null;
  return (
    <span data-company-shield-note className={cn("flex items-start gap-1.5", props.className)}>
      <ShieldGlyph />
      <ShieldText />
    </span>
  );
}
