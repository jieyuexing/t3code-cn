/* oxlint-disable t3code/no-untranslated-copy -- fork-only browser companion UI */
import { ArrowLeft, Bookmark, BookmarkCheck, ChevronDown, Maximize2, Rows2, X } from "lucide-react";

import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

import { deriveDefaultPattern } from "./companionRules.cn";
import type { CompanionNarrowMode } from "./companionStore.cn";
import {
  companionTargetKey,
  type AvailableCompanionTarget,
  type CompanionRule,
  type CompanionTarget,
} from "./types.cn";

function targetLabel(
  target: CompanionTarget | null,
  available: ReadonlyArray<AvailableCompanionTarget>,
) {
  if (target === null) return "选择侧栏";
  const key = companionTargetKey(target);
  const match = available.find((candidate) => companionTargetKey(candidate.target) === key);
  if (match) return match.label;
  return target.kind === "plugin-view" ? (target.title ?? target.viewId) : "未知侧栏";
}

function IconAction(props: {
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly children: React.ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant="ghost"
          size="icon-xs"
          type="button"
          aria-label={props.label}
          disabled={props.disabled}
          onClick={props.onClick}
        />
      }
      label={props.label}
    >
      {props.children}
    </SharedTooltipTrigger>
  );
}

export function CompanionHeader(props: {
  readonly url: string;
  readonly target: CompanionTarget | null;
  readonly available: ReadonlyArray<AvailableCompanionTarget>;
  readonly rules: ReadonlyArray<CompanionRule>;
  readonly matchedRule: CompanionRule | null;
  readonly narrow: boolean;
  readonly narrowMode: CompanionNarrowMode;
  readonly onPick: (target: CompanionTarget) => void;
  readonly onRemember: (urlPattern: string) => void;
  readonly onForget: (id: string) => void;
  readonly onNarrowMode: (mode: CompanionNarrowMode) => void;
  readonly onBackToPage: () => void;
  readonly onClose: () => void;
}) {
  const pattern = deriveDefaultPattern(props.url);
  return (
    <div
      data-companion-header
      className="flex h-8 shrink-0 items-center justify-between gap-1 border-b px-1.5"
    >
      <Menu>
        <MenuTrigger
          render={<Button variant="ghost" size="xs" type="button" className="min-w-0 max-w-48" />}
        >
          <span className="truncate">{targetLabel(props.target, props.available)}</span>
          <ChevronDown />
        </MenuTrigger>
        <MenuPopup align="start">
          <MenuGroup>
            <MenuGroupLabel>叠加的侧栏</MenuGroupLabel>
            {props.available.length === 0 ? (
              <MenuItem disabled>没有可用的插件视图</MenuItem>
            ) : (
              props.available.map((entry) => (
                <MenuItem
                  key={companionTargetKey(entry.target)}
                  onClick={() => props.onPick(entry.target)}
                >
                  {entry.label}
                </MenuItem>
              ))
            )}
          </MenuGroup>
          {props.rules.length > 0 ? (
            <>
              <MenuSeparator />
              <MenuGroup>
                <MenuGroupLabel>已记住的页面</MenuGroupLabel>
                {props.rules.map((rule) => (
                  <MenuItem key={rule.id} onClick={() => props.onForget(rule.id)}>
                    <span className="truncate">取消记住：{rule.title}</span>
                  </MenuItem>
                ))}
              </MenuGroup>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
      <div className="flex shrink-0 items-center gap-0.5">
        {props.matchedRule ? (
          <IconAction
            label="已记住此页，点击取消"
            onClick={() => props.onForget(props.matchedRule!.id)}
          >
            <BookmarkCheck />
          </IconAction>
        ) : (
          <IconAction
            label="记住此页：下次打开自动展开此侧栏"
            disabled={pattern === "" || props.target === null}
            onClick={() => props.onRemember(pattern)}
          >
            <Bookmark />
          </IconAction>
        )}
        {props.narrow ? (
          <IconAction
            label={props.narrowMode === "swap" ? "改为上下分屏" : "改为整页切换"}
            onClick={() => props.onNarrowMode(props.narrowMode === "swap" ? "split" : "swap")}
          >
            {props.narrowMode === "swap" ? <Rows2 /> : <Maximize2 />}
          </IconAction>
        ) : null}
        {props.narrow && props.narrowMode === "swap" ? (
          <Button variant="outline" size="xs" type="button" onClick={props.onBackToPage}>
            <ArrowLeft />
            返回网页
          </Button>
        ) : null}
        <IconAction label="关闭伴随侧栏" onClick={props.onClose}>
          <X />
        </IconAction>
      </div>
    </div>
  );
}
