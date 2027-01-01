import { MACHINE_SYMBOLS } from "@t3tools/client-runtime/machine-symbols";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ThreadRowProviderInstance } from "@t3tools/client-runtime/state/thread-provider-instance";
import {
  resolveSidebarRowLines,
  splitThreadRowTitleLine,
  type SidebarRowLayout,
  type SidebarRowToken,
} from "@t3tools/client-runtime/thread-row-layout";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import {
  findSearchTokenRanges,
  splitSearchText,
  type SearchTextPart,
} from "@t3tools/shared/paletteSearch";
import { msg } from "gt-i18n";
import type { ReactNode } from "react";
import { Platform } from "nitro-ui-core";
import { Text, View } from "nitro-ui-renderer";

import {
  CompanyProtectedTitle,
  type CompanyProtectionNote,
} from "../thread/CompanyProtection.cn.tsx";
import { m as mNow, useMessages, type MessageResolver } from "../../i18n/messages.ts";
import type { LeadTitleWeight } from "../../state/preferences.logic.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ProjectFavicon, type ProjectFaviconSource } from "../../ui/ProjectFavicon.tsx";
import { type Theme, useTheme } from "../../ui/theme.ts";
import { ProviderIcon, ProviderInstanceIcon } from "../modelPicker/ProviderIcon.tsx";

const METADATA_LINE_HEIGHT = 17;
const PROJECT_ICON_SIZE = 20;
const BELOW_TITLE_INSET_LAYOUT = { paddingLeft: PROJECT_ICON_SIZE + 8 } as const;

/** fork: group leads, mounted children and everyone else, as apps/mobile sizes their titles. */
export type ThreadRowRole = "lead" | "member" | "child";

function makeTitleRole(fontSize: number, lineHeight: number, lift: number) {
  return {
    fontSize,
    lineHeight,
    // UIKit puts a tall line's extra leading above its text and apps/mobile splits it, so the
    // title drew lower than there. The margins cancel, so the row keeps its height.
    textLayout: Platform.OS === "ios" ? { marginTop: -lift, marginBottom: lift } : undefined,
    trailingLayout: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 6,
      minHeight: lineHeight,
      // apps/mobile's 17 pt label line sits 1 pt above the title line's center.
      paddingBottom: lift,
    },
    // Title lines use flex-start so wrapped titles stay anchored; center sibling items on line 1.
    shrinkLayout: { flexShrink: 1, minHeight: lineHeight, justifyContent: "center" as const },
    noneLayout: { flexShrink: 0, minHeight: lineHeight, justifyContent: "center" as const },
  };
}

export const TITLE_ROLES = {
  lead: makeTitleRole(16, 23, 2),
  member: makeTitleRole(14, 19, 1),
  child: makeTitleRole(13, 17, 0),
} as const;

export const titleWeight = (
  role: ThreadRowRole,
  recede: boolean,
  leadWeight: LeadTitleWeight = "semibold",
) => (role === "lead" ? leadWeight : role === "child" || recede ? "regular" : "medium");

// One object per shape, so a re-rendered row hands the native view the layout it already has.
const lineLayouts = new Map<string, ReturnType<typeof makeLineLayout>>();

function makeLineLayout(
  minHeight: number,
  isTitleLine: boolean,
  first: boolean,
  inset: boolean,
  wraps: boolean,
) {
  return {
    flexDirection: "row" as const,
    alignItems: isTitleLine ? ("flex-start" as const) : ("center" as const),
    // What no longer fits beside the title or the status moves down instead of being clipped.
    flexWrap: wraps ? ("wrap" as const) : ("nowrap" as const),
    gap: 8,
    // A wrapped line starts past the 6 pt a badge above reaches down.
    rowGap: 6,
    marginTop: first ? 0 : 4,
    // A kept line holds its height even when it has nothing to show.
    minHeight,
    paddingLeft: inset ? PROJECT_ICON_SIZE + 8 : 0,
  };
}

function lineLayout(
  role: ThreadRowRole,
  isTitleLine: boolean,
  first: boolean,
  inset: boolean,
  wraps: boolean,
) {
  const minHeight = isTitleLine ? TITLE_ROLES[role].lineHeight : METADATA_LINE_HEIGHT;
  const key = `${minHeight}:${isTitleLine}:${first}:${inset}:${wraps}`;
  let layout = lineLayouts.get(key);
  if (layout === undefined) {
    layout = makeLineLayout(minHeight, isTitleLine, first, inset, wraps);
    lineLayouts.set(key, layout);
  }
  return layout;
}

// The trailing slot stays at the row's end on whichever line it lands. Its items wrap in an inner
// row, because a wrapping box would no longer center a single line.
function makeTrailingBox(minHeight: number, paddingBottom: number) {
  return {
    justifyContent: "center" as const,
    minHeight,
    paddingBottom,
    marginLeft: "auto" as const,
    flexShrink: 1,
    maxWidth: "100%" as const,
  };
}
const METADATA_TRAILING_BOX = makeTrailingBox(METADATA_LINE_HEIGHT, 0);
const TITLE_TRAILING_BOXES = {
  lead: makeTrailingBox(TITLE_ROLES.lead.lineHeight, TITLE_ROLES.lead.trailingLayout.paddingBottom),
  member: makeTrailingBox(
    TITLE_ROLES.member.lineHeight,
    TITLE_ROLES.member.trailingLayout.paddingBottom,
  ),
  child: makeTrailingBox(
    TITLE_ROLES.child.lineHeight,
    TITLE_ROLES.child.trailingLayout.paddingBottom,
  ),
} as const;
const TRAILING_ITEMS_LAYOUT = {
  flexDirection: "row" as const,
  flexWrap: "wrap" as const,
  alignItems: "center" as const,
  justifyContent: "flex-end" as const,
  gap: 6,
  rowGap: 4,
};
const INLINE_ROW_LAYOUT = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: 4,
};
const PROVIDER_ROW_LAYOUT = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
};
// Match Expo's stack. Show the first 5 pt of each 12 pt icon and leave 1 pt before the next.
export const HISTORY_ICON_LAYOUT = { width: 5, marginRight: 1, overflow: "hidden" } as const;
const PROVIDER_NAME_LAYOUT = { marginLeft: 6, maxWidth: 140 } as const;
const FLEX_GROW_LAYOUT = { flex: 1 } as const;
const FLEX_SHRINK_LAYOUT = { flexShrink: 1 } as const;
const FLEX_NONE_LAYOUT = { flexShrink: 0 } as const;
// The title keeps room for a few letters beside badges that do not shrink.
const TITLE_MIN_WIDTH = 48;
const TITLE_GROW_LAYOUT = { flex: 1, minWidth: TITLE_MIN_WIDTH } as const;
const TITLE_SHRINK_LAYOUT = { flexShrink: 1, minWidth: TITLE_MIN_WIDTH } as const;
// The title and what stays with it. Badges around them move down once the title would get less
// than `reserve`.
function makeHeadLayout(reserve: number) {
  return {
    flexDirection: "row" as const,
    alignItems: "flex-start" as const,
    gap: 8,
    flex: 1,
    minWidth: reserve,
  };
}
// Beside a spacer of its own the head takes only its content's width.
const CONTENT_HEAD_LAYOUT = {
  flexDirection: "row",
  alignItems: "flex-start",
  gap: 8,
  flexShrink: 1,
  maxWidth: "100%",
} as const;
const BADGE_PRESSABLE_LAYOUT = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: 4,
  marginTop: -10,
  marginBottom: -10,
  marginLeft: -10,
  marginRight: -10,
  padding: 10,
};
// Card lines sit 4 pt apart inside 6 pt or more of card padding; reach no further than that.
const CARD_BADGE_PRESSABLE_LAYOUT = {
  ...BADGE_PRESSABLE_LAYOUT,
  marginTop: -4,
  paddingTop: 4,
  marginBottom: -6,
  paddingBottom: 6,
};
const FADE_OPACITY = 0.55;
const FADE_STYLE = { opacity: FADE_OPACITY } as const;
/** fork: timestamps sit behind titles and status. */
export const TIME_STYLE = { opacity: 0.7 } as const;
const HIGHLIGHTED_TITLE_LAYOUTS = Object.fromEntries(
  Object.entries(TITLE_ROLES).map(([role, title]) => [
    role,
    {
      flexDirection: "row" as const,
      overflow: "hidden" as const,
      flexShrink: 1,
      ...title.textLayout,
    },
  ]),
) as Record<ThreadRowRole, { flexDirection: "row"; overflow: "hidden"; flexShrink: 1 }>;
const TITLE_PART_SHRINK_LAYOUT = { flexShrink: 1 } as const;
const TITLE_PART_KEEP_LAYOUT = { flexShrink: 0 } as const;

/** A title's parts when a search matches it, for {@link HighlightedTitle}; null otherwise. */
export function searchTitleParts(title: string, query: string | undefined) {
  if (query === undefined || query.trim() === "") return null;
  const ranges = findSearchTokenRanges(title, query);
  if (ranges.length === 0) return null;
  return splitSearchText(title, ranges);
}

/** A searched title on one line, the matches bold and the rest regular, like Claude's results. */
export function HighlightedTitle(props: {
  readonly parts: ReadonlyArray<SearchTextPart>;
  readonly color: string;
  readonly style?: { readonly opacity: number } | undefined;
  readonly role?: ThreadRowRole | undefined;
  readonly leadWeight?: LeadTitleWeight | undefined;
}) {
  const role = props.role ?? "member";
  const title = TITLE_ROLES[role];
  const weight = titleWeight(role, true, props.leadWeight);
  // A bold lead leaves no heavier face for the match, so the rest of the title steps back instead.
  const restStyle =
    role === "lead" && weight === "bold"
      ? { opacity: (props.style?.opacity ?? 1) * 0.6 }
      : props.style;
  return (
    <View layout={HIGHLIGHTED_TITLE_LAYOUTS[role]}>
      {props.parts.map((part) => (
        <Text
          key={part.start}
          fontSize={title.fontSize}
          lineHeight={title.lineHeight}
          fontWeight={part.highlighted ? "bold" : weight}
          color={props.color}
          numberOfLines={1}
          // The parts meet at spaces, and core-text gives a trailing space no width.
          iosRenderer="label"
          layout={part.highlighted ? TITLE_PART_KEEP_LAYOUT : TITLE_PART_SHRINK_LAYOUT}
          {...(part.highlighted
            ? props.style === undefined
              ? {}
              : { style: props.style }
            : restStyle === undefined
              ? {}
              : { style: restStyle })}
        >
          {part.text}
        </Text>
      ))}
    </View>
  );
}
const VISIBLE_ROW_LINES = ["top", "middle", "bottom"] as const;

export interface ThreadRowPrDisplay {
  readonly icon: string;
  readonly label: string;
  readonly color: string;
  readonly onPress?: () => void;
}

export interface ThreadRowItemContent {
  /** The row's text colors on its surface; the screen's when absent. */
  readonly tone?: { readonly foreground: string; readonly tertiary: string; readonly time: string };
  readonly environmentId: EnvironmentId;
  readonly title: string;
  /** Set for a thread carrying company data; the title gets the shield beside it. */
  readonly companyProtection?: CompanyProtectionNote | null;
  readonly role?: ThreadRowRole;
  /** The group lead's weight for the app font; semibold when absent. */
  readonly leadWeight?: LeadTitleWeight | undefined;
  readonly titleColor?: string;
  readonly titleDimmed?: boolean;
  /** The list's search; the title shows its matches bold. */
  readonly searchQuery?: string;
  /** Dims the whole card while its thread is busy. */
  readonly fade?: boolean;
  /** A group row keeps the icon's column while its project loads, so titles stay aligned. */
  readonly reserveProjectIcon?: boolean;
  readonly project: {
    readonly title: string;
    readonly workspaceRoot: string | null;
    readonly faviconPath: string | null | undefined;
    readonly projectIcon: EnvironmentProject["projectIcon"];
  } | null;
  readonly projectDisplayName: string | null;
  /** Projects whose icons the row tries, in order, when its own checkout has none. */
  readonly projectIconFallbacks?: ReadonlyArray<ProjectFaviconSource> | undefined;
  readonly branch: string | null;
  readonly isWorktree?: boolean;
  readonly issues: ReadonlyArray<{ readonly displayKey: string }> | undefined;
  /** Makes the linked issue badge a button; the settings preview leaves it inert. */
  readonly issueAction?: (() => void) | undefined;
  readonly pr: ThreadRowPrDisplay | null;
  readonly environmentLabel: string | null;
  readonly environmentMachine: EnvironmentMachineKind | undefined;
  readonly agents: {
    readonly instance: ThreadRowProviderInstance;
    readonly historyDrivers: ReadonlyArray<string>;
    readonly iconUrl: string | undefined;
    readonly nameLabel: string | null;
  } | null;
  readonly subagents: number;
  readonly timeLabel: string;
}

function isTextItem(token: SidebarRowToken): boolean {
  return (
    token.id === "title" ||
    token.id === "projectName" ||
    (token.id === "environment" && token.form !== "compact") ||
    (token.id === "branch" && token.form !== "compact")
  );
}

/** apps/mobile's ThreadWorktreeSymbol: a folder with a branch badge, for a thread in a worktree. */
function WorktreeIcon(props: {
  readonly size: number;
  readonly color: string;
  readonly opacity: number;
}) {
  const badgeSize = Math.max(7, Math.round((9 * props.size) / 16));
  const offset = -Math.round(props.size / 6);
  return (
    <View layout={{ width: props.size, height: props.size }}>
      <Icon name="folder" size={props.size} color={props.color} opacity={props.opacity} />
      <View layout={{ position: "absolute", right: offset, bottom: offset }}>
        <Icon
          name="arrow.triangle.branch"
          size={badgeSize}
          color={props.color}
          opacity={props.opacity}
        />
      </View>
    </View>
  );
}

/** Null when the thread has nothing to show for the item. */
export function renderThreadRowToken(
  token: SidebarRowToken,
  content: ThreadRowItemContent,
  theme: Theme,
  m: MessageResolver = mNow,
  issuesLayout: typeof BADGE_PRESSABLE_LAYOUT = BADGE_PRESSABLE_LAYOUT,
): ReactNode {
  const fade = content.fade === true;
  const opacity = fade ? FADE_OPACITY : 1;
  const dimStyle = fade ? FADE_STYLE : undefined;
  const foreground = content.tone?.foreground ?? theme.foreground;
  const tertiary = content.tone?.tertiary ?? theme.tertiary;
  const role = content.role ?? "member";

  switch (token.id) {
    case "title": {
      const protect = (title: ReactNode) => (
        <CompanyProtectedTitle
          note={content.companyProtection ?? null}
          color={tertiary}
          lineHeight={TITLE_ROLES[role].lineHeight}
        >
          {title}
        </CompanyProtectedTitle>
      );
      const parts = searchTitleParts(content.title, content.searchQuery);
      if (parts !== null) {
        return protect(
          <HighlightedTitle
            parts={parts}
            role={role}
            leadWeight={content.leadWeight}
            color={content.titleColor ?? foreground}
            style={content.titleDimmed || fade ? FADE_STYLE : undefined}
          />,
        );
      }
      const title = TITLE_ROLES[role];
      return protect(
        <Text
          fontSize={title.fontSize}
          lineHeight={title.lineHeight}
          fontWeight={titleWeight(role, true, content.leadWeight)}
          color={content.titleColor ?? foreground}
          numberOfLines={token.form === "truncate" ? 1 : 2}
          ellipsizeMode="tail"
          {...(title.textLayout === undefined ? {} : { layout: title.textLayout })}
          style={content.titleDimmed || fade ? FADE_STYLE : undefined}
        >
          {content.title}
        </Text>,
      );
    }
    case "projectIcon":
      if (content.project === null && content.reserveProjectIcon) {
        return <View layout={{ width: PROJECT_ICON_SIZE, height: PROJECT_ICON_SIZE }} />;
      }
      return content.project === null ? null : (
        <ProjectFavicon
          environmentId={content.environmentId}
          projectTitle={content.project.title}
          workspaceRoot={content.project.workspaceRoot}
          faviconPath={content.project.faviconPath}
          projectIcon={content.project.projectIcon}
          size={PROJECT_ICON_SIZE}
          opacity={opacity}
          {...(content.projectIconFallbacks === undefined
            ? {}
            : { fallbackProjects: content.projectIconFallbacks })}
        />
      );
    case "projectName":
      if (!content.projectDisplayName) return null;
      return (
        <Text
          fontSize={13}
          lineHeight={METADATA_LINE_HEIGHT}
          color={tertiary}
          numberOfLines={1}
          iosRenderer="core-text"
          ellipsizeMode="tail"
          style={dimStyle}
        >
          {content.projectDisplayName}
        </Text>
      );
    case "environment": {
      if (content.environmentLabel === null) return null;
      const iconName = content.environmentMachine
        ? MACHINE_SYMBOLS[content.environmentMachine]
        : "desktopcomputer";
      if (token.form === "compact") {
        return <Icon name={iconName} size={13} color={tertiary} opacity={opacity} />;
      }
      return (
        <View layout={INLINE_ROW_LAYOUT}>
          <Icon name={iconName} size={13} color={tertiary} opacity={opacity} />
          <Text
            fontSize={13}
            lineHeight={METADATA_LINE_HEIGHT}
            color={tertiary}
            numberOfLines={1}
            iosRenderer="core-text"
            ellipsizeMode="tail"
            layout={FLEX_SHRINK_LAYOUT}
            style={dimStyle}
          >
            {content.environmentLabel}
          </Text>
        </View>
      );
    }
    case "branch": {
      const branchLabel = content.branch || (content.isWorktree ? m(msg("Detached HEAD")) : null);
      if (!branchLabel) return null;
      const branchIcon = content.isWorktree ? (
        <WorktreeIcon size={13} color={tertiary} opacity={opacity} />
      ) : (
        <Icon name="arrow.triangle.branch" size={13} color={tertiary} opacity={opacity} />
      );
      if (token.form === "compact") return branchIcon;
      return (
        <View layout={INLINE_ROW_LAYOUT}>
          {branchIcon}
          <Text
            fontSize={13}
            lineHeight={METADATA_LINE_HEIGHT}
            color={tertiary}
            numberOfLines={1}
            iosRenderer="core-text"
            ellipsizeMode="tail"
            layout={FLEX_SHRINK_LAYOUT}
            style={dimStyle}
          >
            {branchLabel}
          </Text>
        </View>
      );
    }
    case "pullRequest": {
      if (content.pr === null) return null;
      const pr = content.pr;
      const badge = (
        <View layout={INLINE_ROW_LAYOUT}>
          <Icon name={pr.icon} size={12} color={pr.color} opacity={opacity} />
          <Text fontSize={13} lineHeight={METADATA_LINE_HEIGHT} color={pr.color} style={dimStyle}>
            {pr.label}
          </Text>
        </View>
      );
      return pr.onPress ? <Pressable onPress={pr.onPress}>{badge}</Pressable> : badge;
    }
    case "issues": {
      const issues = content.issues;
      const first = issues?.[0];
      if (!issues || !first) return null;
      const badge = (
        <View layout={INLINE_ROW_LAYOUT}>
          <Icon name="git.issue" size={12} color={tertiary} opacity={opacity} />
          <Text
            fontSize={13}
            lineHeight={METADATA_LINE_HEIGHT}
            color={tertiary}
            numberOfLines={1}
            iosRenderer="core-text"
            style={dimStyle}
          >
            {issues.length === 1 ? first.displayKey.replace(/^#/, "") : `+${issues.length}`}
          </Text>
        </View>
      );
      return content.issueAction ? (
        <Pressable onPress={content.issueAction} layout={issuesLayout}>
          {badge}
        </Pressable>
      ) : (
        badge
      );
    }
    case "agents": {
      if (content.agents === null) return null;
      const { instance, historyDrivers, iconUrl, nameLabel } = content.agents;
      return (
        <View layout={PROVIDER_ROW_LAYOUT}>
          {historyDrivers.map((driver, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- positional history slots
            <View key={index} layout={HISTORY_ICON_LAYOUT}>
              <ProviderIcon driver={driver} size={12} opacity={0.3 * opacity} />
            </View>
          ))}
          <ProviderInstanceIcon
            driver={instance.driverKind}
            size={14}
            iconUrl={iconUrl}
            displayName={instance.displayName}
            accentColor={instance.accentColor}
            showBadge={instance.showBadge}
            opacity={opacity}
          />
          {nameLabel === null ? null : (
            <Text
              fontSize={12}
              color={tertiary}
              numberOfLines={1}
              iosRenderer="core-text"
              ellipsizeMode="tail"
              layout={PROVIDER_NAME_LAYOUT}
              style={dimStyle}
            >
              {nameLabel}
            </Text>
          )}
        </View>
      );
    }
    case "subagents": {
      if (content.subagents <= 0) return null;
      return (
        <View layout={INLINE_ROW_LAYOUT}>
          <Icon name="robot" size={12} color={tertiary} opacity={opacity} />
          <Text fontSize={13} lineHeight={METADATA_LINE_HEIGHT} color={tertiary} style={dimStyle}>
            {String(content.subagents)}
          </Text>
        </View>
      );
    }
    case "time":
      return (
        <Text
          fontSize={13}
          lineHeight={METADATA_LINE_HEIGHT}
          color={content.tone?.time ?? theme.tertiary}
          numberOfLines={1}
          iosRenderer="core-text"
          style={fade ? FADE_STYLE : TIME_STYLE}
        >
          {content.timeLabel}
        </Text>
      );
    case "spacer":
      // Its wrapper grows. A growing child too would stretch a wrapped line to the row's height.
      return <View />;
    case "terminals":
      return null;
  }
}

/** The lines of a thread card, laid out as `layout` says. */
export function ThreadRowLines(props: {
  readonly content: ThreadRowItemContent;
  readonly layout: SidebarRowLayout;
  readonly projectIconReplacement?: ReactNode;
  readonly error?: { readonly text: string; readonly color: string } | null;
  readonly status?: ReactNode;
  readonly topTrailing?: ReactNode;
  readonly belowTitle?: ReactNode;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { content, layout } = props;
  const role = content.role ?? "member";
  const status = props.status ?? null;
  const titleLine =
    VISIBLE_ROW_LINES.find((line) => layout[line].some((token) => token.id === "title")) ?? "top";
  const titleLineIndex = VISIBLE_ROW_LINES.indexOf(titleLine);
  const nodes = new Map<SidebarRowToken, ReactNode>();
  const itemNode = (token: SidebarRowToken) => {
    if (nodes.has(token)) return nodes.get(token);
    const node =
      token.id === "time" && status !== null
        ? status
        : token.id === "projectIcon" &&
            props.projectIconReplacement !== undefined &&
            content.project !== null
          ? props.projectIconReplacement
          : renderThreadRowToken(token, content, theme, m, CARD_BADGE_PRESSABLE_LAYOUT);
    nodes.set(token, node);
    return node;
  };
  // A failed run's error takes the line under the title, even when that line would fold. It
  // replaces the line's text items and keeps its badges.
  const errorLine = props.error ? (titleLine === "bottom" ? "middle" : "bottom") : null;
  const resolvedLines = resolveSidebarRowLines({
    lines: layout,
    titleLine,
    keepLines: errorLine ? [...layout.keepLines, errorLine] : layout.keepLines,
    hasContent: (token) => itemNode(token) !== null,
  });
  const lines =
    errorLine && resolvedLines[errorLine] === null
      ? { ...resolvedLines, [errorLine]: [] }
      : resolvedLines;

  // The time ends the top line by default and then sits in the trailing slot, after the icons.
  const slotTime = layout.top.at(-1)?.id === "time" ? layout.top.at(-1) : undefined;
  // A hidden time leaves the status in the trailing slot, so a status is never lost.
  const timeShown = VISIBLE_ROW_LINES.some((line) =>
    layout[line].some((token) => token.id === "time"),
  );
  const trailing = slotTime ? itemNode(slotTime) : timeShown ? null : status;
  const showsTopTrailing = trailing !== null || Boolean(props.topTrailing);
  // Lines under the title start where the title text does.
  const hasLeadingProjectIcon = layout[titleLine]
    .slice(
      0,
      layout[titleLine].findIndex((token) => token.id === "title"),
    )
    .some((token) => token.id === "projectIcon" && content.project !== null);

  const renderItems = (
    tokens: ReadonlyArray<SidebarRowToken>,
    onTitleLine: boolean,
    line = tokens,
  ) =>
    tokens.map((token) => {
      const node = itemNode(token);
      if (node === null) return null;
      const grows =
        token.id === "spacer" ||
        (token.id === "title" && !line.some((other) => other.id === "spacer"));
      return (
        <View
          key={token.key}
          layout={
            token.id === "title"
              ? grows
                ? TITLE_GROW_LAYOUT
                : TITLE_SHRINK_LAYOUT
              : grows
                ? FLEX_GROW_LAYOUT
                : onTitleLine
                  ? isTextItem(token)
                    ? TITLE_ROLES[role].shrinkLayout
                    : TITLE_ROLES[role].noneLayout
                  : isTextItem(token)
                    ? FLEX_SHRINK_LAYOUT
                    : FLEX_NONE_LAYOUT
          }
        >
          {node}
        </View>
      );
    });

  const firstLine = VISIBLE_ROW_LINES.find((line) => lines[line] !== null);
  return (
    <>
      {VISIBLE_ROW_LINES.map((line, lineIndex) => {
        const tokens = lines[line];
        if (tokens === null) return null;
        const first = line === firstLine;
        const isTitleLine = line === titleLine;
        const shown =
          line === "top" && slotTime ? tokens.filter((token) => token !== slotTime) : tokens;
        const trails = line === "top" && showsTopTrailing;
        // Items with nothing to show must not count, or they would hide the leading icon.
        const split = isTitleLine
          ? splitThreadRowTitleLine(shown.filter((token) => itemNode(token) !== null))
          : null;
        return (
          <View key={line}>
            <View
              layout={lineLayout(
                role,
                isTitleLine,
                first,
                hasLeadingProjectIcon && lineIndex > titleLineIndex,
                isTitleLine || trails,
              )}
            >
              {line === errorLine && props.error ? (
                <>
                  <Text
                    fontSize={13}
                    lineHeight={METADATA_LINE_HEIGHT}
                    color={props.error.color}
                    numberOfLines={1}
                    iosRenderer="core-text"
                    ellipsizeMode="tail"
                    layout={FLEX_GROW_LAYOUT}
                  >
                    {props.error.text}
                  </Text>
                  {renderItems(
                    shown.filter((token) => !isTextItem(token) && token.id !== "spacer"),
                    isTitleLine,
                  )}
                </>
              ) : split ? (
                <>
                  {renderItems(split.before, true, shown)}
                  <View
                    layout={
                      split.fills
                        ? makeHeadLayout(
                            // The title's minimum, then the icon and a gap for each other item.
                            split.head.reduce(
                              (width, { id }) =>
                                width +
                                (id === "title"
                                  ? TITLE_MIN_WIDTH
                                  : (id === "projectIcon" ? PROJECT_ICON_SIZE : 0) + 8),
                              0,
                            ),
                          )
                        : CONTENT_HEAD_LAYOUT
                    }
                  >
                    {renderItems(split.head, true, shown)}
                  </View>
                  {renderItems(split.after, true, shown)}
                </>
              ) : (
                renderItems(shown, false)
              )}
              {trails ? (
                <View layout={isTitleLine ? TITLE_TRAILING_BOXES[role] : METADATA_TRAILING_BOX}>
                  <View layout={TRAILING_ITEMS_LAYOUT}>
                    {props.topTrailing}
                    {trailing}
                  </View>
                </View>
              ) : null}
            </View>
            {isTitleLine && props.belowTitle ? (
              <View layout={hasLeadingProjectIcon ? BELOW_TITLE_INSET_LAYOUT : undefined}>
                {props.belowTitle}
              </View>
            ) : null}
          </View>
        );
      })}
    </>
  );
}
