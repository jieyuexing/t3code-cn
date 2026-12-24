import { useAtomValue } from "@effect/atom-react";
import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { type DesktopPreviewExtensionsCn } from "@t3tools/contracts/browserExtensions.cn";
import { XIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { refreshHakenStatus } from "~/browser/study/browserStudy.cn";
import { useBrowserStudyStore } from "~/browser/study/browserStudyStore.cn";
import { previewBridge } from "~/components/preview/previewBridge";
import { SettingsRow } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";

import { CustomTag } from "./CustomTag.cn";
import { useCnSettingsCopy } from "./copy.cn";

/** Browser settings for the fork's word lookup, userscripts, and haken translation bridge. */
export function BrowserCnSettings() {
  return (
    <>
      <BrowserStudySetting />
      <BrowserExtensionsStatus />
    </>
  );
}

function BrowserStudySetting() {
  const copy = useCnSettingsCopy();
  const enabled = useBrowserStudyStore((state) => state.enabled);
  const blockedHosts = useBrowserStudyStore((state) => state.blockedHosts);
  const setEnabled = useBrowserStudyStore((state) => state.setEnabled);
  const setHostBlocked = useBrowserStudyStore((state) => state.setHostBlocked);
  return (
    <SettingsRow
      devicePreference
      title={copy.studyTitle}
      badge={<CustomTag />}
      description={copy.studyDescription}
      control={
        <Switch
          checked={enabled}
          onCheckedChange={(checked) => setEnabled(Boolean(checked))}
          aria-label={copy.studyTitle}
        />
      }
    >
      <div className="space-y-1.5 pt-2 pb-2">
        <h4 className="text-xs font-medium text-foreground">{copy.studyBlockedTitle}</h4>
        {blockedHosts.length === 0 ? (
          <p className="text-xs text-muted-foreground">{copy.studyBlockedEmpty}</p>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {blockedHosts.map((host) => (
              <li
                key={host}
                className="flex items-center gap-1 rounded-md border border-border ps-2 text-xs"
              >
                <span className="truncate">{host}</span>
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={copy.studyBlockedRemove(host)}
                  onClick={() => setHostBlocked(host, false)}
                >
                  <XIcon />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </SettingsRow>
  );
}

function BrowserExtensionsStatus() {
  const copy = useCnSettingsCopy();
  const environmentId = useAtomValue(localEnvironmentIdAtom);
  const hakenStatus = useBrowserStudyStore((state) => state.hakenStatus);
  const [extensions, setExtensions] = useState<DesktopPreviewExtensionsCn | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the desktop shell and local server for live extension and haken state
  useEffect(() => {
    if (previewBridge === null || environmentId === null) return;
    let cancelled = false;
    void refreshHakenStatus();
    void previewBridge
      .getPreviewConfig(environmentId, DEFAULT_BROWSER_PROFILE_ID)
      .then((config) => {
        if (!cancelled) setExtensions(config.extensionsCn ?? null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [environmentId]);

  return (
    <SettingsRow
      title={copy.extensionsTitle}
      badge={<CustomTag />}
      status={
        previewBridge === null ? (
          copy.desktopOnly
        ) : (
          <ul className="space-y-0.5" data-testid="cn-browser-extensions-status">
            <li>{copy.violentmonkey(extensions?.violentmonkeyId != null)}</li>
            <li>{copy.haken(hakenStatus)}</li>
            <li>
              {copy.translateScripts(
                extensions?.kissScriptUrl != null,
                extensions?.xTranslatorScriptUrl != null,
              )}
            </li>
          </ul>
        )
      }
    />
  );
}
