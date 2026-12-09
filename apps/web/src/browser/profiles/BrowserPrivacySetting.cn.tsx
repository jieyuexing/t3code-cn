/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import {
  BROWSER_PRIVACY_TIMEZONES,
  type BrowserPrivacyLevel,
  resolveBrowserProfilePrivacy,
} from "@t3tools/contracts";

import { useBrowserDefaults } from "~/browser/browserDefaults";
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
const SYSTEM_TIMEZONE = "system";

/** Per-account privacy level, plus the strict level's optional timezone. */
export function BrowserPrivacySetting(props: { readonly disabled: boolean }) {
  const { profiles } = useBrowserDefaults();
  const settings = useClientSettings((current) => current.browserPrivacyCn);
  const hydrated = useClientSettingsHydrated();
  const disabled = props.disabled || !hydrated;

  return (
    <SettingsRow
      devicePreference
      title="账号隐私"
      description="标准：每个请求都带「请勿跟踪」(GPC/DNT)，并且不让网页通过 WebRTC 看到本机局域网地址。严格：在此基础上拦截第三方 Cookie（站点坏了可在地址栏账号菜单里单独放行），还可以给这个账号换一个时区，最好和它走的代理地区一致。无痕默认严格。"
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
                "flex flex-wrap items-center gap-2 px-3 py-2",
                index > 0 && "border-t border-border/60",
              )}
            >
              <span className="min-w-0 flex-1 truncate text-sm text-foreground">{label}</span>
              {privacy.level === "strict" ? (
                <Select
                  disabled={disabled}
                  value={privacy.timezone ?? SYSTEM_TIMEZONE}
                  onValueChange={(value) =>
                    void updateBrowserPrivacy((current) =>
                      withProfilePrivacy(
                        current,
                        profile.id,
                        value === SYSTEM_TIMEZONE || value === null
                          ? { timezone: undefined }
                          : { timezone: value },
                      ),
                    )
                  }
                >
                  <SelectTrigger size="sm" className="w-40" aria-label={`${label} 的时区`}>
                    <SelectValue>{privacy.timezone ?? "时区：跟随系统"}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    <SelectItem hideIndicator value={SYSTEM_TIMEZONE}>
                      跟随系统
                    </SelectItem>
                    {BROWSER_PRIVACY_TIMEZONES.map((zone) => (
                      <SelectItem hideIndicator key={zone} value={zone}>
                        {zone}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              ) : null}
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
