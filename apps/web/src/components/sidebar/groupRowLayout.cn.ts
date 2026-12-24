import {
  CN_SIDEBAR_ROW_ITEM_IDS,
  resolveSidebarRowLayout,
  type SidebarRowLayout,
} from "@t3tools/client-runtime/thread-row-layout";

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { useClientSettings } from "../../hooks/useSettings";

// Marks that tags sit after a spacer in the user's layout, so Working puts them at the line end.
const TAGS_RIGHT = "tags:right";
const WORKING_TRAIT_IDS = ["environment", "subagents", ...CN_SIDEBAR_ROW_ITEM_IDS] as const;

// One shared layout object for each (remote, traits) combination so memoized rows stay equal.
const workingLayoutCache = new Map<string, { readonly layout: SidebarRowLayout }>();

/**
 * The traits the user hid in the sidebar layout that apply to Working's compact rows, plus
 * whether Tags sits after a spacer, returned as a primitive string for compiler caching.
 */
export function useHiddenGroupTraits(): string {
  return useClientSettings((settings) => {
    const layout = resolveSidebarRowLayout(settings.sidebarRowLayout);
    const tagsRight = (["top", "middle", "bottom"] as const).some((line) => {
      const tokens = layout[line];
      const at = tokens.findIndex((token) => token.id === "tags");
      return at > 0 && tokens.slice(0, at).some((token) => token.id === "spacer");
    });
    return [
      ...WORKING_TRAIT_IDS.filter((id) => layout.hidden.some((token) => token.id === id)),
      ...(tagsRight ? [TAGS_RIGHT] : []),
    ].join();
  });
}

/**
 * Working 里的会话按只有一名成员的紧凑分组行排版（用户 12-11：工作中当作分组下沉的效果）：
 * 项目名、机器名这类整组相同的项不显示，机器不是本机时才显示机器名。
 * 标题只占一行，外观里隐藏的项照旧隐藏。Working 里的组员同样走这里；不在 Working 里或面板里关掉了此项时返回 null。
 */
export function workingSoloRow(
  section: string,
  thread: Pick<EnvironmentThreadShell, "environmentId">,
  primaryEnvironmentId: EnvironmentId | null,
  hiddenTraits: string,
  enabled: boolean,
): { readonly layout: SidebarRowLayout } | null {
  if (!enabled || section !== "working") return null;
  const remote = primaryEnvironmentId !== null && thread.environmentId !== primaryEnvironmentId;
  const cacheKey = `${remote ? 1 : 0}|${hiddenTraits}`;
  const cached = workingLayoutCache.get(cacheKey);
  if (cached) return cached;

  const hidden = new Set(hiddenTraits.split(",").filter(Boolean));
  const showEnv = remote && !hidden.has("environment");
  const showSubagents = !hidden.has("subagents");
  const showActiveDate = !hidden.has("activeDate");
  const showTags = !hidden.has("tags");
  const tagsRight = showTags && hidden.has(TAGS_RIGHT);
  const layout = resolveSidebarRowLayout({
    top: [
      "title",
      ...(showEnv ? ["environment:wide"] : []),
      ...(showSubagents ? ["subagents"] : []),
    ],
    bottom: [
      ...(showActiveDate ? ["activeDate"] : []),
      ...(tagsRight ? ["spacer"] : []),
      ...(showTags ? ["tags"] : []),
    ],
    hidden: [
      "projectIcon",
      "projectName",
      "environment",
      "branch",
      "terminals",
      "subagents",
      "pullRequest",
      "issues",
      "agents",
      "time",
      ...CN_SIDEBAR_ROW_ITEM_IDS,
    ],
  });
  const entry = { layout };
  workingLayoutCache.set(cacheKey, entry);
  return entry;
}
