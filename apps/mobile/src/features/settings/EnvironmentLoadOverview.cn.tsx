import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import {
  environmentLoadAccess,
  environmentLoadReading,
  formatCompactLoadMemory,
  UNREAD_LOAD_ATOM,
} from "@t3tools/client-runtime/environments-map-load-cn";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { sessionPermissionsUnavailableMessage } from "@t3tools/shared/authScopeOptions";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useAppActive } from "../../lib/appState";
import { cn } from "../../lib/cn";
import { formatEnvironmentQueryError } from "../../state/query";
import type { ConnectedEnvironmentSummary } from "../../state/remote-runtime-types";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { environmentStatusText } from "../connection/environmentStatusText";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import { SettingsSection } from "./components/SettingsSection";
import { UsageBar } from "./MachineResourcesSection";

/** Side-by-side CPU and memory of every saved environment. Polls only while the screen is in use. */
export function EnvironmentLoadOverview(props: {
  readonly environments: ReadonlyArray<ConnectedEnvironmentSummary>;
  readonly onOpenEnvironment: (environmentId: EnvironmentId) => void;
}) {
  const gt = useGT();
  const focused = useIsFocused();
  const appActive = useAppActive();
  // A single machine has nothing to compare with; its own page already shows it.
  if (props.environments.length < 2) return null;
  return (
    <View collapsable={false} className="mb-5">
      <SettingsSection title={gt`Machine load`} separated>
        {props.environments.map((environment) => (
          <EnvironmentLoadRow
            key={environment.environmentId}
            environment={environment}
            sampling={focused && appActive}
            onPress={() => props.onOpenEnvironment(environment.environmentId)}
          />
        ))}
      </SettingsSection>
    </View>
  );
}

function EnvironmentLoadRow(props: {
  readonly environment: ConnectedEnvironmentSummary;
  readonly sampling: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environment } = props;
  const { environmentId } = environment;
  const connected = environment.isEnabled && environment.connectionState === "connected";
  const { readable, blocked } = environmentLoadAccess(
    useAtomValue(environmentSession.sessionStateAtom(environmentId)),
    connected,
  );
  // A covered screen stops polling; on return the dropped query reads again from nothing.
  const result = useAtomValueWhileVisible(
    readable ? serverEnvironment.liveHostResources({ environmentId, input: {} }) : UNREAD_LOAD_ATOM,
    props.sampling,
  );
  const error = result._tag === "Failure" ? formatEnvironmentQueryError(result.cause, m) : null;
  const { load, cpuShare, staleSampledAt } = environmentLoadReading(result, {
    connected,
    enabled: environment.isEnabled,
    canRead: blocked === null,
    error,
  });

  let notice: { readonly text: string; readonly danger?: boolean } | null = null;
  if (!environment.isEnabled) {
    notice = { text: gt({ context: "environment is switched off" })`Off` };
  } else if (!connected) {
    notice = {
      text: environmentStatusText(
        {
          phase: environment.connectionState,
          error: environment.connectionError,
          ...(environment.i18nConnectionError === undefined
            ? {}
            : { i18nError: environment.i18nConnectionError }),
          traceId: environment.connectionErrorTraceId,
        },
        m,
      ),
    };
  } else if (blocked !== null) {
    notice = {
      text:
        blocked === "forbidden"
          ? gt`No permission to read machine load.`
          : sessionPermissionsUnavailableMessage({ connected, ...blocked }, m),
    };
  } else if (load.kind === "loading") {
    notice = { text: gt`Reading machine resources…` };
  } else if (load.kind === "unavailable") {
    notice =
      load.errorMessage === undefined
        ? { text: gt`Unavailable` }
        : { text: load.errorMessage, danger: true };
  }

  return (
    <Pressable
      accessibilityRole="button"
      className="gap-1.5 px-4 py-3 active:opacity-70"
      onPress={props.onPress}
    >
      <Text textRole="body" className="font-t3-medium text-foreground" numberOfLines={1}>
        {environment.environmentLabel}
      </Text>
      {notice || load.kind !== "ready" ? (
        <Text
          textRole="footnote"
          className={notice?.danger ? "text-danger-foreground" : "text-foreground-muted"}
          numberOfLines={2}
        >
          {notice?.text}
        </Text>
      ) : (
        <>
          <View className="flex-row gap-4">
            <Metric
              label="CPU"
              value={load.cpuPercent === null ? gt`Unavailable` : `${load.cpuPercent}%`}
              share={cpuShare}
              barLabel={gt`CPU used`}
            />
            <Metric
              label={gt`Memory`}
              value={
                load.availableMemoryBytes === null
                  ? gt`Unavailable`
                  : gt`${{ bytes: formatCompactLoadMemory(load.availableMemoryBytes) }} available`
              }
              share={load.availableMemoryBytes === null ? null : load.memoryUsedShare}
              barLabel={gt`Memory used`}
              warning={load.memoryPressureHigh}
            />
          </View>
          {load.diskWarning ? (
            <Text
              textRole="caption"
              className={cn(
                load.diskWarning.tone === "danger"
                  ? "text-danger-foreground"
                  : "text-warning-foreground",
              )}
              numberOfLines={1}
            >
              {`${load.diskWarning.mountPoint} · ${gt`${{ bytes: formatCompactLoadMemory(load.diskWarning.availableBytes) }} free`}`}
            </Text>
          ) : null}
          {staleSampledAt === null ? null : (
            <Text textRole="caption" className="text-warning-foreground" numberOfLines={2}>
              {`${error} ${new Date(staleSampledAt).toLocaleTimeString()}`}
            </Text>
          )}
        </>
      )}
    </Pressable>
  );
}

function Metric(props: {
  readonly label: string;
  readonly value: string;
  readonly share: number | null;
  readonly barLabel: string;
  readonly warning?: boolean;
}) {
  return (
    <View className="min-w-0 flex-1 gap-1">
      <Text textRole="footnote" className="tabular-nums text-foreground" numberOfLines={1}>
        {`${props.label} ${props.value}`}
      </Text>
      {props.share === null ? null : (
        <UsageBar
          share={props.share}
          label={props.barLabel}
          tone={props.warning ? "warning" : "default"}
        />
      )}
    </View>
  );
}
