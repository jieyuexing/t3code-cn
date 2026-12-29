import { useMessages, type Msg, msg, useGT } from "gt-react";
import {
  type BrowserPrivacyLevel,
  resolveBrowserProfilePrivacy,
} from "@t3tools/contracts/browserPrivacy.cn";

import { useBrowserDefaults } from "~/browser/browserDefaults";
import { CustomTag } from "~/cn/settings/CustomTag.cn";
import { SettingsRow } from "~/components/settings/settingsLayout";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { useClientSettings, useClientSettingsHydrated } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";

import { browserProfileLabel } from "./profileLabels.cn";
import { updateBrowserPrivacy, withProfilePrivacy } from "./profileLogic.cn";

const LEVEL_LABELS: Record<BrowserPrivacyLevel, string | Msg> = {
  standard: msg({ context: "browser privacy setting" })`Standard`,
  strict: msg({ context: "browser privacy setting" })`Strict`,
};

/** Per-account privacy level. */
export function BrowserPrivacySetting(props: { readonly disabled: boolean }) {
  const resolve = useMessages();
  const gt = useGT();
  const { profiles } = useBrowserDefaults();
  const settings = useClientSettings((current) => current.browserPrivacyCn);
  const hydrated = useClientSettingsHydrated();
  const disabled = props.disabled || !hydrated;

  return (
    <SettingsRow
      devicePreference
      title={gt`Account privacy`}
      badge={<CustomTag />}
      description={gt`Standard: sends GPC/DNT on every request and prevents WebRTC from exposing local and Tailscale addresses. Strict: also blocks third-party cookies. Allow them per site in the address bar’s account menu. Incognito defaults to Strict. Browser, language, and time zone fingerprints are shared across accounts.`}
    >
      <div className="mt-2 mb-2 overflow-hidden rounded-lg border border-border/60">
        {profiles.map((profile, index) => {
          const privacy = resolveBrowserProfilePrivacy(settings, profile.id);
          const label = browserProfileLabel(profiles, profile.id, resolve);
          return (
            <div
              key={profile.id}
              data-browser-privacy-row={profile.id}
              className={cn(
                "flex items-center gap-2 px-3 py-2",
                index > 0 && "border-t border-border/60",
              )}
            >
              <span className="min-w-0 flex-1 truncate text-sm text-foreground">{label}</span>
              <Select
                disabled={disabled}
                value={privacy.level}
                onValueChange={(value) => {
                  if (value !== "standard" && value !== "strict") return;
                  void updateBrowserPrivacy((current) =>
                    withProfilePrivacy(current, profile.id, { level: value }),
                  );
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-24"
                  aria-label={gt`Privacy level for ${{ label }}`}
                >
                  <SelectValue>{resolve(LEVEL_LABELS[privacy.level])}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {(["standard", "strict"] as const).map((level) => (
                    <SelectItem hideIndicator key={level} value={level}>
                      {resolve(LEVEL_LABELS[level])}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          );
        })}
      </div>
    </SettingsRow>
  );
}
