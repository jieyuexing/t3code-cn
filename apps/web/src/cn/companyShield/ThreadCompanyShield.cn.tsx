// fork: 只拿到子会话 id 的行，读该会话自己持久保存的标记；记录未到时不画。
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { useQuietThreadShellSelector } from "~/state/entities";

import { CompanyShieldMark, CompanyShieldNote } from "./CompanyShield.cn";

interface ThreadCompanyShieldProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | string | null;
  readonly className?: string | undefined;
}

const selectTags = (shell: EnvironmentThreadShell | null) => shell?.source.tags;

function useThreadTags({ environmentId, threadId }: ThreadCompanyShieldProps) {
  return useQuietThreadShellSelector(
    threadId === null ? null : scopeThreadRef(environmentId, threadId as ThreadId),
    selectTags,
  );
}

export function ThreadCompanyShieldMark(props: ThreadCompanyShieldProps) {
  return <CompanyShieldMark tags={useThreadTags(props)} className={props.className} />;
}

export function ThreadCompanyShieldNote(props: ThreadCompanyShieldProps) {
  return <CompanyShieldNote tags={useThreadTags(props)} className={props.className} />;
}
