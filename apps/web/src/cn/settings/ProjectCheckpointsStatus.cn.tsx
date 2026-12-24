import { useAtomValue } from "@effect/atom-react";
import { T3_PROJECT_FILE_NAME } from "@t3tools/contracts/t3ProjectFile";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { getProjectFileQueryAtom } from "~/components/files/projectFilesQueryState";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import type { SidebarProjectGroupMember } from "~/sidebarProjectGrouping";

import { CustomTag } from "./CustomTag.cn";
import { useCnSettingsCopy } from "./copy.cn";

/** Read-only: `disableCheckpoints` lives in each checkout's `t3.json`, so the file is the switch. */
export function ProjectCheckpointsStatus({
  members,
}: {
  readonly members: ReadonlyArray<SidebarProjectGroupMember>;
}) {
  const copy = useCnSettingsCopy();
  const checkouts = members.filter((member) => !member.isScratch);
  if (checkouts.length === 0) return null;
  return (
    <SettingsSection title={copy.checkpointsTitle} titleAction={<CustomTag />}>
      {checkouts.map((member) => (
        <CheckoutCheckpoints
          key={member.physicalProjectKey}
          member={member}
          showCheckout={checkouts.length > 1}
        />
      ))}
    </SettingsSection>
  );
}

function CheckoutCheckpoints({
  member,
  showCheckout,
}: {
  readonly member: SidebarProjectGroupMember;
  readonly showCheckout: boolean;
}) {
  const copy = useCnSettingsCopy();
  const result = useAtomValue(
    getProjectFileQueryAtom(member.environmentId, member.workspaceRoot, T3_PROJECT_FILE_NAME),
  );
  if (result.waiting) return null;
  const file = AsyncResult.getOrElse(result, () => null);
  const disabled =
    file !== null &&
    file.exists !== false &&
    !file.truncated &&
    parseT3ProjectFile(file.contents)?.disableCheckpoints === true;
  return (
    <SettingsRow
      data-testid="cn-project-checkpoints"
      data-disabled={disabled}
      title={showCheckout ? member.workspaceRoot : copy.checkpointsTitle}
      description={disabled ? copy.checkpointsOff : copy.checkpointsOn}
    />
  );
}
