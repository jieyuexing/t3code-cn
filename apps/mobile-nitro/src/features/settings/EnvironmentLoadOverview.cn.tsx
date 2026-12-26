import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentPresentation } from "@t3tools/client-runtime/connection";
import {
  environmentLoadAccess,
  environmentLoadReading,
  formatCompactLoadMemory,
  UNREAD_LOAD_ATOM,
} from "@t3tools/client-runtime/environments-map-load-cn";
import type { MachineVolumeTone } from "@t3tools/client-runtime/machine-resources";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { sessionPermissionsUnavailableMessage } from "@t3tools/shared/authScopeOptions";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useAppForeground, useIsFocused } from "../../lib/screenState.ts";
import { useAtomValueWhileVisible } from "../../lib/useAtomValueWhileVisible.ts";
import { environmentSession, serverEnvironment } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { useTextRoles } from "../../ui/typography.ts";
import { workflowQueryError } from "../workflows/WorkflowStepCard.tsx";
import { environmentStatusText } from "./environmentStatus.ts";

/** apps/mobile's EnvironmentLoadOverview. Polls only while the screen is in use. */
export function EnvironmentLoadOverview(props: {
  readonly presentations: ReadonlyArray<EnvironmentPresentation>;
  readonly onOpenEnvironment: (environmentId: EnvironmentId) => void;
}) {
  const m = useMessages();
  const focused = useIsFocused();
  const foreground = useAppForeground();
  // A single machine has nothing to compare with.
  if (props.presentations.length < 2) return null;
  return (
    <View layout={{ paddingBottom: 20 }}>
      <GroupedSection title={m(msg("Machine load"))} separated>
        {props.presentations.map((presentation) => (
          <EnvironmentLoadRow
            key={presentation.entry.target.environmentId}
            presentation={presentation}
            sampling={focused && foreground}
            onPress={() => props.onOpenEnvironment(presentation.entry.target.environmentId)}
          />
        ))}
      </GroupedSection>
    </View>
  );
}

function EnvironmentLoadRow(props: {
  readonly presentation: EnvironmentPresentation;
  readonly sampling: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const size = useTextRoles();
  const m = useMessages();
  const { entry, connection } = props.presentation;
  const { environmentId } = entry.target;
  const connected = entry.enabled && connection.phase === "connected";
  const { readable, blocked } = environmentLoadAccess(
    useAtomValue(environmentSession.sessionStateAtom(environmentId)),
    connected,
  );
  // A covered screen stops polling; on return the dropped query reads again from nothing.
  const result = useAtomValueWhileVisible(
    readable ? serverEnvironment.liveHostResources({ environmentId, input: {} }) : UNREAD_LOAD_ATOM,
    props.sampling,
  );
  const error = result._tag === "Failure" ? workflowQueryError(result.cause, m) : null;
  const { load, cpuShare, staleSampledAt } = environmentLoadReading(result, {
    connected,
    enabled: entry.enabled,
    canRead: blocked === null,
    error,
  });

  let notice: { readonly text: string; readonly danger?: boolean } | null = null;
  if (!entry.enabled) {
    notice = { text: m(msg({ context: "environment is switched off" })`Off`) };
  } else if (!connected) {
    notice = { text: environmentStatusText(connection, m) };
  } else if (blocked !== null) {
    notice = {
      text:
        blocked === "forbidden"
          ? m(msg("No permission to read machine load."))
          : sessionPermissionsUnavailableMessage({ connected, ...blocked }, m),
    };
  } else if (load.kind === "loading") {
    notice = { text: m(msg("Reading machine resources…")) };
  } else if (load.kind === "unavailable") {
    notice =
      load.errorMessage === undefined
        ? { text: m(msg("Unavailable")) }
        : { text: load.errorMessage, danger: true };
  }

  return (
    <Pressable
      layout={{ gap: 6, paddingLeft: 16, paddingRight: 16, paddingTop: 12, paddingBottom: 12 }}
      onPress={props.onPress}
    >
      <Text fontSize={size("body")} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
        {entry.target.label}
      </Text>
      {notice !== null || load.kind !== "ready" ? (
        <Text
          fontSize={size("footnote")}
          color={notice?.danger === true ? theme.danger : theme.muted}
          numberOfLines={2}
        >
          {notice?.text ?? ""}
        </Text>
      ) : (
        <>
          <View layout={{ flexDirection: "row", gap: 16 }}>
            <Metric
              label="CPU"
              value={load.cpuPercent === null ? m(msg("Unavailable")) : `${load.cpuPercent}%`}
              share={cpuShare}
            />
            <Metric
              label={m(msg("Memory"))}
              value={
                load.availableMemoryBytes === null
                  ? m(msg("Unavailable"))
                  : m(
                      msg`${{ bytes: formatCompactLoadMemory(load.availableMemoryBytes) }} available`,
                    )
              }
              share={load.availableMemoryBytes === null ? null : load.memoryUsedShare}
              tone={load.memoryPressureHigh ? "warning" : "default"}
            />
          </View>
          {load.diskWarning === null ? null : (
            <Text
              fontSize={size("caption")}
              color={load.diskWarning.tone === "danger" ? theme.danger : theme.warningForeground}
              numberOfLines={1}
            >
              {`${load.diskWarning.mountPoint} · ${m(msg`${{ bytes: formatCompactLoadMemory(load.diskWarning.availableBytes) }} free`)}`}
            </Text>
          )}
          {staleSampledAt === null ? null : (
            <Text fontSize={size("caption")} color={theme.warningForeground} numberOfLines={2}>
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
  readonly tone?: MachineVolumeTone;
}) {
  const theme = useTheme();
  const size = useTextRoles();
  const percent =
    props.share === null ? null : Math.round(Math.min(1, Math.max(0, props.share)) * 100);
  return (
    <View layout={{ flex: 1, gap: 4 }}>
      <Text fontSize={size("footnote")} color={theme.foreground} numberOfLines={1}>
        {`${props.label} ${props.value}`}
      </Text>
      {percent === null ? null : (
        <View
          layout={{ height: 6, flexDirection: "row" }}
          style={{ background: theme.subtle, cornerRadius: 3 }}
        >
          <View
            layout={{ width: `${percent}%`, height: 6 }}
            style={{
              background: props.tone === "warning" ? theme.warningForeground : theme.muted,
              cornerRadius: 3,
            }}
          />
        </View>
      )}
    </View>
  );
}
