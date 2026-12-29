import type {
  HakenNativeLinkTarget,
  HakenOpenNativeErrorCode,
} from "@t3tools/contracts/hakenDesktop.cn";
import { ExternalLinkIcon } from "lucide-react";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";

import type { HakenDesktopCopy } from "./copy.cn";
import { NATIVE_SETTINGS_PANES, NATIVE_TOOL_PAGES } from "./hakenDesktop.logic";

export function HakenNativeTab(props: {
  readonly copy: HakenDesktopCopy;
  readonly nativeError: HakenOpenNativeErrorCode | null;
  readonly onOpenNative: (target: HakenNativeLinkTarget) => Promise<void>;
}) {
  const { copy, nativeError, onOpenNative } = props;

  return (
    <div className="space-y-4">
      {nativeError !== null ? (
        <Alert role="alert">
          <AlertTitle>{copy.openErrors[nativeError]}</AlertTitle>
          <AlertDescription>{copy.trayFallbackHint}</AlertDescription>
        </Alert>
      ) : (
        <Alert>
          <AlertDescription>{copy.nativeArrivalNote}</AlertDescription>
        </Alert>
      )}

      <SettingsSection title={copy.nativeSettingsSectionTitle}>
        {NATIVE_SETTINGS_PANES.map((pane) => (
          <SettingsRow
            key={pane}
            title={copy.settingsPanes[pane].title}
            description={copy.settingsPanes[pane].description}
            control={
              <Button
                size="sm"
                variant="outline"
                onClick={() => void onOpenNative({ kind: "settings", pane })}
              >
                <ExternalLinkIcon className="me-1.5 size-3.5" />
                {copy.openNative}
              </Button>
            }
          />
        ))}
      </SettingsSection>

      <SettingsSection title={copy.nativeToolsSectionTitle}>
        {NATIVE_TOOL_PAGES.map((page) => (
          <SettingsRow
            key={page}
            title={copy.toolPages[page].title}
            description={copy.toolPages[page].description}
            control={
              <Button
                size="sm"
                variant="outline"
                onClick={() => void onOpenNative({ kind: "tool", page })}
              >
                <ExternalLinkIcon className="me-1.5 size-3.5" />
                {copy.openNative}
              </Button>
            }
          />
        ))}
      </SettingsSection>
    </div>
  );
}
