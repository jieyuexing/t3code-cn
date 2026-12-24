/* oxlint-disable t3code/no-untranslated-copy -- fork-only settings UI, outside upstream catalogs */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { Switch } from "../components/ui/switch";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "../components/settings/settingsLayout";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { PromptAdvisorSettingsSection } from "./promptAssistant/settings/PromptAdvisorSettingsSection";
import { useRailConfig } from "./rail/useRailConfig";
import { CustomTag } from "./settings/CustomTag.cn";
import { DispatchStatusSection, AdvisorSwitchSection } from "./settings/AssistantStatusSections.cn";

export function CnAssistantSettings() {
  const { environment } = useSettingsScope();
  return environment === null ? (
    <SettingsPageContainer>
      <SettingsSection title="Assistant">
        <SettingsRow
          title="No environment selected"
          description="Choose an environment to configure its assistant and app rail settings."
        />
      </SettingsSection>
    </SettingsPageContainer>
  ) : (
    <CnAssistantSettingsBody
      key={environment.environmentId}
      environmentId={environment.environmentId}
    />
  );
}

function CnAssistantSettingsBody(props: { readonly environmentId: EnvironmentId }) {
  const { environmentId } = props;
  const rail = useRailConfig(environmentId);

  return (
    <SettingsPageContainer>
      <SettingsSection title="App rail" titleAction={<CustomTag />}>
        <SettingsRow
          title="Right app rail"
          description="A narrow bar beside the right panel that pins thread details and built-in panels. Turning it off keeps what is pinned."
          control={
            <Switch
              checked={rail.config.enabled}
              disabled={!rail.canEdit}
              aria-label="Right app rail"
              onCheckedChange={(enabled) => void rail.save({ ...rail.config, enabled })}
            />
          }
        />
      </SettingsSection>
      <AdvisorSwitchSection environmentId={environmentId} />
      <PromptAdvisorSettingsSection environmentId={environmentId} />
      <DispatchStatusSection environmentId={environmentId} />
    </SettingsPageContainer>
  );
}
