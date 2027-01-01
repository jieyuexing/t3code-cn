import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { CustomTag } from "~/cn/settings/CustomTag.cn";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { ensureLocalApi } from "~/localApi";
import { useEnvironmentScope } from "~/state/session";

import type { InstalledPlugin } from "./pluginClient.cn";
import {
  approvePlugin,
  changePlugins,
  pluginErrorText,
  pluginKey,
  refreshPlugins,
  usePluginStore,
} from "./pluginRuntime.cn";

export function PluginsSettings() {
  const { environment } = useSettingsScope();
  return (
    <SettingsPageContainer>
      {environment === null ? (
        <SettingsSection title={<T>Plugins</T>}>
          <SettingsRow title={<T>Choose a machine to see its plugins.</T>} />
        </SettingsSection>
      ) : (
        <EnvironmentPlugins
          key={environment.environmentId}
          environmentId={environment.environmentId}
          machine={environment.label}
        />
      )}
    </SettingsPageContainer>
  );
}

function EnvironmentPlugins(props: {
  readonly environmentId: EnvironmentId;
  readonly machine: string;
}) {
  const { environmentId, machine } = props;
  const gt = useGT();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const state = usePluginStore((store) => store.environments[environmentId]);
  const [directory, setDirectory] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the machine's plugin folder, which changes outside the app, when the page opens
  useEffect(() => void refreshPlugins(environmentId), [environmentId]);

  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    const failure = await operation().then(() => null, pluginErrorText);
    setError(failure);
    // The machine may have refused because what this page shows is out of date.
    if (failure !== null) await refreshPlugins(environmentId);
    setBusy(false);
    return failure === null;
  };
  const install = async () => {
    const path = directory.trim();
    if (path === "" || !canOperate || busy) return;
    if (await run(() => changePlugins(environmentId, { action: "install", directory: path }))) {
      setDirectory("");
    }
  };

  return (
    <SettingsSection
      title={gt`Plugins on ${{ machine }}`}
      titleAction={<CustomTag />}
      description={
        <T>
          Plugins belong to this machine. Each device that connects to it confirms them separately.
        </T>
      }
      headerAction={
        <Button
          size="xs"
          variant="outline"
          disabled={busy}
          onClick={() => void run(() => refreshPlugins(environmentId, true))}
        >
          <T>Refresh</T>
        </Button>
      }
    >
      <SettingsRow
        title={<T>Install from a folder</T>}
        description={
          <T>A packed plugin folder on this machine. Installing a plugin again updates it.</T>
        }
        status={(error ?? state?.error) && <ErrorText>{error ?? state?.error}</ErrorText>}
      >
        <form
          className="flex items-center gap-2 pt-2 pb-3"
          onSubmit={(event) => {
            event.preventDefault();
            void install();
          }}
        >
          <Input
            aria-label={gt`Plugin folder`}
            placeholder={gt`Absolute path on ${{ machine }}`}
            font="mono"
            value={directory}
            onChange={(event) => setDirectory(event.target.value)}
          />
          <Button size="sm" type="submit" disabled={!canOperate || busy || directory.trim() === ""}>
            <T>Install</T>
          </Button>
        </form>
      </SettingsRow>
      {state?.plugins?.length === 0 ? (
        <SettingsRow title={<T>No plugins installed on this machine.</T>} />
      ) : null}
      {state?.plugins?.map((plugin) => (
        <PluginRow
          key={plugin.id}
          environmentId={environmentId}
          machine={machine}
          plugin={plugin}
          disabled={busy || !canOperate}
          run={run}
        />
      ))}
    </SettingsSection>
  );
}

const ErrorText = (props: { readonly children: string | null | undefined }) => (
  <span role="alert" className="text-destructive-foreground [overflow-wrap:anywhere]">
    {props.children}
  </span>
);

function PluginRow(props: {
  readonly environmentId: EnvironmentId;
  readonly machine: string;
  readonly plugin: InstalledPlugin;
  readonly disabled: boolean;
  readonly run: (operation: () => Promise<void>) => Promise<boolean>;
}) {
  const { environmentId, machine, plugin, disabled, run } = props;
  const { id, name, version, sha256, enabled } = plugin;
  const gt = useGT();
  const key = pluginKey(environmentId, id);
  const instance = usePluginStore((state) => state.instances[key]);
  const approved = usePluginStore((state) => sha256 !== null && state.approvals[key] === sha256);
  const error = plugin.error ?? instance?.error ?? null;

  const confirm = async () =>
    approved ||
    ensureLocalApi().dialogs.confirm(
      `${gt`Run ${{ name }} ${{ version }} from ${{ machine }}?`}\n${gt`Plugins are not sandboxed. This one will have the same access as T3 Code: it can read your conversations and act on every machine you are connected to. Only continue if you trust it.`}`,
    );
  const enable = async () => {
    if (sha256 === null || !(await confirm())) return;
    await run(() =>
      enabled
        ? approvePlugin(environmentId, id, sha256)
        : changePlugins(environmentId, { action: "enable", id, sha256 }),
    );
  };
  const uninstall = async () => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      `${gt`Uninstall ${{ name }} from ${{ machine }}?`}\n${gt`Its installed copy is deleted. Anything you saved with it stays.`}`,
      { variant: "destructive" },
    );
    if (confirmed)
      await run(() => changePlugins(environmentId, { action: "uninstall", id, sha256 }));
  };

  return (
    <SettingsRow
      title={name}
      badge={
        error !== null ? (
          <Badge variant="error">
            <T>Error</T>
          </Badge>
        ) : !enabled ? (
          <Badge variant="secondary">
            <T context="plugin status">Off</T>
          </Badge>
        ) : !approved ? (
          <Badge variant="warning">
            <T>Needs your confirmation</T>
          </Badge>
        ) : instance?.phase === "active" ? (
          <Badge variant="success">
            <T context="plugin status">Running</T>
          </Badge>
        ) : (
          <Badge variant="secondary">
            <T context="plugin status">Starting</T>
          </Badge>
        )
      }
      description={plugin.description}
      status={
        <>
          <span className="font-mono">
            {[id, version, sha256?.slice(0, 12)].filter(Boolean).join(" · ")}
          </span>
          {error === null ? null : (
            <>
              <br />
              <ErrorText>{error}</ErrorText>
            </>
          )}
        </>
      }
      control={
        <>
          {enabled && sha256 !== null && !approved ? (
            <Button size="xs" onClick={() => void enable()}>
              <T>Review…</T>
            </Button>
          ) : null}
          <Button size="xs" variant="outline" disabled={disabled} onClick={() => void uninstall()}>
            <T>Uninstall</T>
          </Button>
          <Switch
            checked={enabled}
            disabled={disabled || (sha256 === null && !enabled)}
            aria-label={gt`Enable ${{ name }}`}
            onCheckedChange={(next) =>
              void (next
                ? enable()
                : run(() => changePlugins(environmentId, { action: "disable", id })))
            }
          />
        </>
      }
    />
  );
}
