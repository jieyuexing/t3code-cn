import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link } from "@tanstack/react-router";
import { T } from "gt-react";
import { Component, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import type { RightPanelSurface } from "~/rightPanelStore";

import { pluginErrorText, pluginKey, reportPanelError, usePluginStore } from "./pluginRuntime.cn";

type PluginSurface = Extract<RightPanelSurface, { kind: "plugin" }>;

class PanelBoundary extends Component<
  { readonly pluginKey: string; readonly children: ReactNode },
  { readonly error: string | null }
> {
  override state = { error: null };

  static getDerivedStateFromError(cause: unknown) {
    return { error: pluginErrorText(cause) };
  }

  override componentDidCatch(cause: unknown) {
    reportPanelError(this.props.pluginKey, cause);
  }

  override render() {
    if (this.state.error === null) return this.props.children;
    return (
      <Notice
        text={<T>This plugin's panel stopped because of an error.</T>}
        detail={this.state.error}
      >
        <Button size="sm" variant="outline" onClick={() => this.setState({ error: null })}>
          <T>Try again</T>
        </Button>
      </Notice>
    );
  }
}

function Notice(props: {
  readonly text: ReactNode;
  readonly detail?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
      <p>{props.text}</p>
      {props.detail ? (
        <p className="max-w-full font-mono text-xs [overflow-wrap:anywhere]">{props.detail}</p>
      ) : null}
      <div className="flex flex-wrap justify-center gap-2">{props.children}</div>
    </div>
  );
}

export function PluginPanel(props: {
  readonly surface: PluginSurface;
  readonly threadRef: ScopedThreadRef;
  readonly visible: boolean;
  readonly onCloseSurface: (surface: PluginSurface) => void;
}) {
  const { surface, threadRef, visible } = props;
  const key = pluginKey(threadRef.environmentId, surface.pluginId);
  const instance = usePluginStore((state) => state.instances[key]);
  const panel = instance?.panels.find(({ id }) => id === surface.panelId);
  if (instance?.phase === "loading") return null;
  return (
    // Typing here never lands in the composer, and app shortcuts still work.
    <div data-plugin-panel className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {panel ? (
        // Another thread gets a fresh panel. A new version does too: it loads in between.
        <PanelBoundary key={`${scopedThreadKey(threadRef)}:${surface.id}`} pluginKey={key}>
          <panel.component threadRef={threadRef} surface={surface} visible={visible} />
        </PanelBoundary>
      ) : (
        <Notice text={<T>This panel's plugin is not running on this machine.</T>}>
          <Button
            size="sm"
            variant="outline"
            render={<Link to="/settings/plugins" search={{ machine: threadRef.environmentId }} />}
          >
            <T>Open plugin settings</T>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => props.onCloseSurface(surface)}>
            <T>Close tab</T>
          </Button>
        </Notice>
      )}
    </div>
  );
}
