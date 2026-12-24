/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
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

const LEVEL_LABELS: Record<BrowserPrivacyLevel, string> = { standard: "标准", strict: "严格" };

/** Per-account privacy level. */
export function BrowserPrivacySetting(props: { readonly disabled: boolean }) {
  const { profiles } = useBrowserDefaults();
  const settings = useClientSettings((current) => current.browserPrivacyCn);
  const hydrated = useClientSettingsHydrated();
  const disabled = props.disabled || !hydrated;

  return (
    <SettingsRow
      devicePreference
      title="账号隐私"
      badge={<CustomTag />}
      description="标准：每个请求都带「请勿跟踪」(GPC/DNT)，并且不让网页通过 WebRTC 看到本机局域网和 Tailscale 地址。严格：在此基础上拦截第三方 Cookie，站点坏了可在地址栏账号菜单里单独放行。无痕默认严格。浏览器型号、语言、时区等指纹不按账号伪装。"
    >
      <div className="mt-2 mb-2 overflow-hidden rounded-lg border border-border/60">
        {profiles.map((profile, index) => {
          const privacy = resolveBrowserProfilePrivacy(settings, profile.id);
          const label = browserProfileLabel(profiles, profile.id);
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
                <SelectTrigger size="sm" className="w-24" aria-label={`${label} 的隐私档位`}>
                  <SelectValue>{LEVEL_LABELS[privacy.level]}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {(["standard", "strict"] as const).map((level) => (
                    <SelectItem hideIndicator key={level} value={level}>
                      {LEVEL_LABELS[level]}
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
