import {
  groupDifferences,
  type GroupDifferences,
} from "@t3tools/client-runtime/state/thread-groups";
import {
  CN_SIDEBAR_ROW_ITEM_IDS,
  moveSidebarRowToken,
  resolveSidebarRowLayout,
  setSidebarRowTokenForm,
  withoutSidebarRowItem,
} from "@t3tools/client-runtime/thread-row-layout";

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts";

import { useClientSettings } from "../../hooks/useSettings";

// The row item that shows each group trait.
const TRAIT_ITEMS = [
  ["environment", "environment"],
  ["agents", "model"],
  ["pullRequest", "pullRequest"],
  ["projectIcon", "project"],
] as const;

// One shared object for each combination, as for the upstream differences, so rows re-render only
// when their traits change.
const visibleCache = new WeakMap<GroupDifferences, Map<string, GroupDifferences>>();

// Marks a wrapping title among the hidden trait ids.
const WRAP = "title:wrap";
// 标签在面板里排在某个弹性空白之后，行里就把它推到行尾。
const TAGS_RIGHT = "tags:right";
const TAGS_SPACER = { id: "spacer", form: null, key: "spacer-tags" } as const;
// 分组行不显示运行中的子代理数；Working 里单个会话的行显示，除非用户隐藏了它。
const SUBAGENTS = "subagents";
const withSubagents = new WeakMap<GroupDifferences, GroupDifferences>();

/**
 * The group traits the user hid in the sidebar layout, plus whether the title wraps, as a string
 * so that a row's props stay equal until they change. A hook that reads the settings itself, so
 * the layout never reaches a plain call on both sides of another hook, which would stop the
 * compiler caching.
 */
export function useHiddenGroupTraits(): string {
  return useClientSettings((settings) => {
    const layout = resolveSidebarRowLayout(settings.sidebarRowLayout);
    const wraps = (["top", "middle", "bottom"] as const).some((line) =>
      layout[line].some((token) => token.id === "title" && token.form === "wrap"),
    );
    const tagsRight = (["top", "middle", "bottom"] as const).some((line) => {
      const tokens = layout[line];
      const at = tokens.findIndex((token) => token.id === "tags");
      return at > 0 && tokens.slice(0, at).some((token) => token.id === "spacer");
    });
    return [
      ...[...TRAIT_ITEMS.map(([id]) => id), SUBAGENTS, ...CN_SIDEBAR_ROW_ITEM_IDS].filter((id) =>
        layout.hidden.some((token) => token.id === id),
      ),
      ...(wraps ? [WRAP] : []),
      ...(tagsRight ? [TAGS_RIGHT] : []),
    ].join();
  });
}

/**
 * A group row's differences without the traits the user hid in the sidebar layout, and with the
 * title wrapping when it wraps there. The fork's date and tags join the line under the title
 * unless hidden; tags go to the line end when the panel puts them after a spacer.
 */
export function visibleGroupDifferences(
  differences: GroupDifferences,
  hiddenTraits: string,
): GroupDifferences {
  const hiddenIds = hiddenTraits.split(",");
  const hidden = TRAIT_ITEMS.filter(([id, trait]) => differences[trait] && hiddenIds.includes(id));
  const wraps = hiddenIds.includes(WRAP);
  const shownCn = CN_SIDEBAR_ROW_ITEM_IDS.filter((id) => !hiddenIds.includes(id));
  if (hidden.length === 0 && !wraps && shownCn.length === 0) return differences;
  const tagsRight = hiddenIds.includes(TAGS_RIGHT) && shownCn.includes("tags");
  const key = [
    ...hidden.map(([id]) => id),
    ...(wraps ? [WRAP] : []),
    ...(tagsRight ? [TAGS_RIGHT] : []),
    "+",
    ...shownCn,
  ].join();
  const cached = visibleCache.get(differences)?.get(key);
  if (cached) return cached;
  const traits = {
    environment: differences.environment,
    model: differences.model,
    pullRequest: differences.pullRequest,
    project: differences.project,
  };
  for (const [, trait] of hidden) traits[trait] = false;
  const multiline =
    Number(traits.environment) + Number(traits.model) + Number(traits.pullRequest) > 1;
  let layout = hidden.reduce((next, [id]) => withoutSidebarRowItem(next, id), differences.layout);
  if (differences.multiline && !multiline) {
    // A single trait goes back beside the title; keeping the second line would leave it empty.
    layout = layout.bottom.reduce(
      (next, token) => moveSidebarRowToken(next, token.key, "top", Number.POSITIVE_INFINITY),
      layout,
    );
    layout = { ...layout, keepLines: [] };
  }
  if (wraps) layout = setSidebarRowTokenForm(layout, "title", "wrap");
  layout = shownCn.reduce(
    (next, id) => moveSidebarRowToken(next, id, "bottom", Number.POSITIVE_INFINITY),
    layout,
  );
  if (tagsRight) {
    const tags = layout.bottom.find((token) => token.id === "tags")!;
    layout = {
      ...layout,
      bottom: [...layout.bottom.filter((token) => token !== tags), TAGS_SPACER, tags],
    };
  }
  const visible = { ...differences, ...traits, multiline, layout };
  const byHidden = visibleCache.get(differences) ?? new Map<string, GroupDifferences>();
  byHidden.set(key, visible);
  visibleCache.set(differences, byHidden);
  return visible;
}

/**
 * Working 里的会话按只有一名成员的分组行排版（用户 12-11：工作中当作分组下沉的效果）：
 * 项目名、机器名这类整组相同的项不显示，机器不是本机时才显示机器名。
 * 标题只占一行，外观里隐藏的项照旧隐藏。Working 里的组员同样走这里；不在 Working 里或面板里关掉了此项时返回 null。
 */
export function workingSoloRow(
  section: string,
  thread: EnvironmentThreadShell,
  primaryEnvironmentId: EnvironmentId | null,
  hiddenTraits: string,
  enabled: boolean,
) {
  if (!enabled || section !== "working") return null;
  const remote = primaryEnvironmentId !== null && thread.environmentId !== primaryEnvironmentId;
  const hidden = hiddenTraits.split(",").filter((trait) => trait !== WRAP);
  const compact = visibleGroupDifferences(
    groupDifferences(
      remote ? [thread, { ...thread, environmentId: primaryEnvironmentId }] : [thread],
      (member) => member.projectId,
    ),
    // 这一区要紧凑：标题不跟外观换行，保持一行。
    hidden.join(),
  );
  let differences = compact;
  if (!hidden.includes(SUBAGENTS)) {
    differences = withSubagents.get(compact) ?? {
      ...compact,
      layout: moveSidebarRowToken(compact.layout, SUBAGENTS, "top", Number.POSITIVE_INFINITY),
    };
    withSubagents.set(compact, differences);
  }
  return { differences };
}
