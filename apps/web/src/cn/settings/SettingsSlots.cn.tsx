import { SettingsRow } from "~/components/settings/settingsLayout";
import { Switch } from "~/components/ui/switch";

import { CustomTag } from "./CustomTag.cn";
import { useCnSettingsCopy } from "./copy.cn";
import { liveStepDigestPref, turnSpeedPref } from "./displayPrefs.cn";

// Small fork pieces mounted into upstream settings panels, each by one line.
/** Under the Prompt suggestions row, wherever upstream keeps it. */
export function PromptSuggestionsNote() {
  return (
    <>
      <CustomTag /> {useCnSettingsCopy().promptSuggestionsNote}
    </>
  );
}

/** Under Compact idle threads: the fork applies it to Antigravity on its own timer. */
export function IdleCompactionAntigravityNote() {
  return (
    <>
      <CustomTag /> {useCnSettingsCopy().idleCompactionAntigravityNote}
    </>
  );
}

export function TurnSpeedSetting() {
  const copy = useCnSettingsCopy();
  const enabled = turnSpeedPref.useValue();
  return (
    <SettingsRow
      devicePreference
      title={copy.turnSpeedTitle}
      badge={<CustomTag />}
      description={copy.turnSpeedDescription}
      control={
        <Switch
          checked={enabled}
          onCheckedChange={(checked) => turnSpeedPref.set(Boolean(checked))}
          aria-label={copy.turnSpeedTitle}
        />
      }
    />
  );
}

export function LiveStepDigestSetting() {
  const copy = useCnSettingsCopy();
  const enabled = liveStepDigestPref.useValue();
  return (
    <SettingsRow
      devicePreference
      title={copy.liveStepDigestTitle}
      badge={<CustomTag />}
      description={copy.liveStepDigestDescription}
      control={
        <Switch
          checked={enabled}
          onCheckedChange={(checked) => liveStepDigestPref.set(Boolean(checked))}
          aria-label={copy.liveStepDigestTitle}
        />
      }
    />
  );
}
