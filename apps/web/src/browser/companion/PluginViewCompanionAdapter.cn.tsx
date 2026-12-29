import { useGT, T } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { Button } from "~/components/ui/button";

import type {
  AvailableCompanionTarget,
  CompanionAdapter,
  CompanionAdapterProps,
  PluginViewTarget,
} from "./types.cn";

/** Returns no plugin-view targets now that the plugin host has been removed. */
export function getAvailablePluginViewTargets(
  _environmentId: EnvironmentId,
): ReadonlyArray<AvailableCompanionTarget> {
  return [];
}

function PluginViewCompanion(props: CompanionAdapterProps<PluginViewTarget>) {
  const gt = useGT();
  const { target, onChangeTarget } = props;
  return (
    <div className="flex size-full flex-col items-start justify-center gap-3 px-4 text-sm text-muted-foreground">
      <p>{gt`“${{ title: target.title ?? target.viewId }}” is unavailable because its view host was removed.`}</p>
      <div className="flex gap-2">
        <Button size="sm" variant="ghost" onClick={onChangeTarget}>
          <T>Change panel</T>
        </Button>
      </div>
    </div>
  );
}

export const pluginViewCompanionAdapter = {
  kind: "plugin-view",
  Render: PluginViewCompanion,
} satisfies CompanionAdapter<PluginViewTarget>;
