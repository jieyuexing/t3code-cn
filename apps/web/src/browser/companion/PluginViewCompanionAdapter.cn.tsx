/* oxlint-disable t3code/no-untranslated-copy -- fork-only browser companion UI */
import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { launcherViews } from "~/pluginHost/launcherViews";
import { PluginViewFrame } from "~/pluginHost/PluginViewFrame";
import { usePluginFocus } from "~/pluginHost/usePluginFocus";
import { useCanCallPluginHost, usePluginHostSnapshot } from "~/pluginHost/usePluginHost";

import type {
  AvailableCompanionTarget,
  CompanionAdapter,
  CompanionAdapterProps,
  PluginViewTarget,
} from "./types.cn";

/** Every plugin view the environment can show beside a page; empty while the host is off. */
export function useAvailableCompanionTargets(
  environmentId: EnvironmentId,
): ReadonlyArray<AvailableCompanionTarget> {
  const canCall = useCanCallPluginHost(environmentId);
  const { snapshot } = usePluginHostSnapshot(environmentId);
  return launcherViews(snapshot, canCall).map((view) => ({
    target: {
      kind: "plugin-view",
      pluginId: view.pluginId,
      viewId: view.viewId,
      title: view.title,
    },
    label: view.title,
  }));
}

function Unavailable(props: {
  readonly message: string;
  readonly onOpenSettings?: () => void;
  readonly onChangeTarget: () => void;
}) {
  return (
    <div className="flex size-full flex-col items-start justify-center gap-3 px-4 text-sm text-muted-foreground">
      <p>{props.message}</p>
      <div className="flex gap-2">
        {props.onOpenSettings ? (
          <Button size="sm" variant="outline" onClick={props.onOpenSettings}>
            打开插件设置
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={props.onChangeTarget}>
          更换面板
        </Button>
      </div>
    </div>
  );
}

function PluginViewCompanion(props: CompanionAdapterProps<PluginViewTarget>) {
  const { target, threadRef, workspaceRoot, page, visible, onChangeTarget } = props;
  const environmentId = threadRef.environmentId;
  const navigate = useNavigate();
  const canCall = useCanCallPluginHost(environmentId);
  const { snapshot, failed } = usePluginHostSnapshot(environmentId);
  const [reloads, setReloads] = useState(0);
  const focus = usePluginFocus(environmentId, threadRef, workspaceRoot);
  const openSettings = () =>
    void navigate({ to: "/settings/plugins", search: { machine: environmentId } });

  if (snapshot === null && !failed) return null;
  if (snapshot !== null && !snapshot.hostEnabled) {
    return (
      <Unavailable
        message="插件宿主未开启，无法显示此侧栏。"
        onOpenSettings={openSettings}
        onChangeTarget={onChangeTarget}
      />
    );
  }
  if (!canCall) {
    return (
      <Unavailable
        message="当前连接无权使用插件视图。"
        onOpenSettings={openSettings}
        onChangeTarget={onChangeTarget}
      />
    );
  }
  const view = snapshot?.views.find(
    (candidate) => candidate.pluginId === target.pluginId && candidate.viewId === target.viewId,
  );
  if (view === undefined) {
    return (
      <Unavailable
        message={`「${target.title ?? target.viewId}」不可用（插件未启用、被隔离或已移除）。`}
        onOpenSettings={openSettings}
        onChangeTarget={onChangeTarget}
      />
    );
  }
  if (!visible || focus === undefined) return null;
  const plugin = snapshot?.plugins.find((candidate) => candidate.id === view.pluginId);
  return (
    <PluginViewFrame
      key={`${view.generation}:${view.pluginId}:${view.viewId}:${reloads}`}
      environmentId={environmentId}
      pluginId={view.pluginId}
      viewId={view.viewId}
      title={view.title}
      generation={view.generation}
      capabilities={plugin?.capabilities ?? []}
      dataRevision={plugin?.dataRevision}
      cwd={workspaceRoot}
      focus={focus}
      browser={page}
      threadRef={threadRef}
      onReload={() => setReloads((value) => value + 1)}
    />
  );
}

export const pluginViewCompanionAdapter = {
  kind: "plugin-view",
  Render: PluginViewCompanion,
} satisfies CompanionAdapter<PluginViewTarget>;
