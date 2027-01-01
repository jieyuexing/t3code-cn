import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { PuzzleIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";

import { MenuItem } from "~/components/ui/menu";
import { type RightPanelSurface, useRightPanelStore } from "~/rightPanelStore";

import { pluginKey, type PluginPanelRegistration, usePluginStore } from "./pluginRuntime.cn";

export const PluginTabIcon = () => <PuzzleIcon className="size-3 shrink-0" />;

function titleOf(panel: PluginPanelRegistration): string {
  try {
    return panel.title;
  } catch {
    return panel.id;
  }
}

function watchLanguage(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributeFilter: ["lang"] });
  return () => observer.disconnect();
}
const readLanguage = () => document.documentElement.lang;

/** Names open plugin tabs as their running version does now. Others keep their saved name. */
export function usePluginTitles<
  P extends {
    readonly surfaces: ReadonlyArray<RightPanelSurface>;
    readonly environmentId: EnvironmentId | null;
  },
>(props: P): P {
  const { environmentId, surfaces } = props;
  useSyncExternalStore(watchLanguage, readLanguage);
  const titles = usePluginStore(
    useShallow(({ instances }) =>
      surfaces.map((surface) => {
        if (surface.kind !== "plugin" || environmentId === null) return null;
        const panels = instances[pluginKey(environmentId, surface.pluginId)]?.panels;
        const panel = panels?.find(({ id }) => id === surface.panelId);
        return panel ? titleOf(panel) : surface.title;
      }),
    ),
  );
  if (titles.every((title) => title === null)) return props;
  return {
    ...props,
    surfaces: surfaces.map((surface, index) =>
      surface.kind === "plugin" ? { ...surface, title: titles[index] ?? surface.title } : surface,
    ),
  };
}

/** The thread the panel belongs to, in whichever window; none in a draft or outside threads. */
export type PluginThreadRef = ScopedThreadRef | null | undefined;

/** Panels of the thread's own machine. */
function usePluginPanels(ref: PluginThreadRef) {
  const plugins = usePluginStore((state) =>
    ref ? state.environments[ref.environmentId]?.plugins : null,
  );
  const instances = usePluginStore((state) => state.instances);
  if (!ref || !plugins) return [];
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
export function PluginRows(props: { readonly threadRef: PluginThreadRef }) {
  return usePluginPanels(props.threadRef).map((panel) => (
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
export function PluginMenuItems(props: { readonly threadRef: PluginThreadRef }) {
  return usePluginPanels(props.threadRef).map((panel) => (
    <MenuItem key={panel.key} onClick={panel.open}>
      <PuzzleIcon />
      {panel.title}
    </MenuItem>
  ));
}
