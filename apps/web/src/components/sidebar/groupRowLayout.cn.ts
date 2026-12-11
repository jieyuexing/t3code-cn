import type { GroupDifferences } from "@t3tools/client-runtime/state/thread-groups";
import {
  moveSidebarRowToken,
  resolveSidebarRowLayout,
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

/**
 * The group traits the user hid in the sidebar layout, as a string so that a row's props stay
 * equal until the hidden set changes. A hook that reads the settings itself, so the layout never
 * reaches a plain call on both sides of another hook, which would stop the compiler caching.
 */
export function useHiddenGroupTraits(): string {
  return useClientSettings((settings) => {
    const { hidden } = resolveSidebarRowLayout(settings.sidebarRowLayout);
    return TRAIT_ITEMS.filter(([id]) => hidden.some((token) => token.id === id))
      .map(([id]) => id)
      .join();
  });
}

/**
 * A group row's differences without the traits the user hid in the sidebar layout. Upstream
 * builds them from the group alone, so a hidden provider still showed its model name there.
 */
export function visibleGroupDifferences(
  differences: GroupDifferences,
  hiddenTraits: string,
): GroupDifferences {
  const hiddenIds = hiddenTraits.split(",");
  const hidden = TRAIT_ITEMS.filter(([id, trait]) => differences[trait] && hiddenIds.includes(id));
  if (hidden.length === 0) return differences;
  const key = hidden.map(([id]) => id).join();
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
  const visible = { ...differences, ...traits, multiline, layout };
  const byHidden = visibleCache.get(differences) ?? new Map<string, GroupDifferences>();
  byHidden.set(key, visible);
  visibleCache.set(differences, byHidden);
  return visible;
}
