import type { GroupDifferences } from "@t3tools/client-runtime/state/thread-groups";
import {
  moveSidebarRowToken,
  resolveSidebarRowLayout,
  setSidebarRowTokenForm,
  withoutSidebarRowItem,
} from "@t3tools/client-runtime/thread-row-layout";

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
    return [
      ...TRAIT_ITEMS.filter(([id]) => layout.hidden.some((token) => token.id === id)).map(
        ([id]) => id,
      ),
      ...(wraps ? [WRAP] : []),
    ].join();
  });
}

/**
 * A group row's differences without the traits the user hid in the sidebar layout, and with the
 * title wrapping when the user's title wraps. Upstream builds them from the group alone, so a
 * hidden provider still showed its model name there and a long title never wrapped.
 */
export function visibleGroupDifferences(
  differences: GroupDifferences,
  hiddenTraits: string,
): GroupDifferences {
  const hiddenIds = hiddenTraits.split(",");
  const hidden = TRAIT_ITEMS.filter(([id, trait]) => differences[trait] && hiddenIds.includes(id));
  const wraps = hiddenIds.includes(WRAP);
  if (hidden.length === 0 && !wraps) return differences;
  const key = [...hidden.map(([id]) => id), ...(wraps ? [WRAP] : [])].join();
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
  const visible = { ...differences, ...traits, multiline, layout };
  const byHidden = visibleCache.get(differences) ?? new Map<string, GroupDifferences>();
  byHidden.set(key, visible);
  visibleCache.set(differences, byHidden);
  return visible;
}
