import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { PuzzleIcon } from "lucide-react";

import { MenuItem } from "~/components/ui/menu";
import { useThreadRouteRef } from "~/hooks/useThreadRouteTarget";
import { useRightPanelStore } from "~/rightPanelStore";

import { pluginKey, type PluginPanelRegistration, usePluginStore } from "./pluginRuntime.cn";

export const PluginTabIcon = () => <PuzzleIcon className="size-3 shrink-0" />;

function titleOf(panel: PluginPanelRegistration): string {
  try {
    return panel.title;
  } catch {
    return panel.id;
  }
}

/** Panels of the open thread's own machine; none without a thread. */
function usePluginPanels() {
  const ref = useThreadRouteRef();
  const plugins = usePluginStore((state) =>
    ref === null ? null : state.environments[ref.environmentId]?.plugins,
  );
  const instances = usePluginStore((state) => state.instances);
  if (ref === null || !plugins) return [];
  return plugins.flatMap(({ id }) =>
    (instances[pluginKey(ref.environmentId, id)]?.panels ?? []).map((panel) => {
      const title = titleOf(panel);
      return { key: `${id}:${panel.id}`, title, open: () => open(ref, id, panel.id, title) };
    }),
  );
}

const open = (ref: ScopedThreadRef, pluginId: string, panelId: string, title: string) =>
  useRightPanelStore.getState().openPlugin(ref, pluginId, panelId, title);

/** Rows under the empty right panel's "Open a surface" list. */
export function PluginRows() {
  return usePluginPanels().map((panel) => (
    <button
      key={panel.key}
      type="button"
      onClick={panel.open}
      className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-2.5 text-left text-sm transition-colors hover:bg-accent/60"
    >
      <PuzzleIcon className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{panel.title}</span>
    </button>
  ));
}

/** Items at the end of the right panel's "+" menu. */
export function PluginMenuItems() {
  return usePluginPanels().map((panel) => (
    <MenuItem key={panel.key} onClick={panel.open}>
      <PuzzleIcon />
      {panel.title}
    </MenuItem>
  ));
}
