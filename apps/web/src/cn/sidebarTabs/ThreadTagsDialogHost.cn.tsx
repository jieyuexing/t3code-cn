import { projectDisplayNamesByKey } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useSidebarProjectGroups } from "~/hooks/useSidebarProjectGroups";
import { useProjects, useQuietThreadShell, useQuietThreadShells } from "~/state/entities";

import { ThreadTagsDialog } from "./ThreadTagsDialog";

import { useThreadTagsDialogRequest } from "./threadTagsDialogState.cn";

export function ThreadTagsDialogHost() {
  const threadRef = useThreadTagsDialogRequest((state) => state.threadRef);
  return threadRef ? <OpenThreadTagsDialog threadRef={threadRef} /> : null;
}

function OpenThreadTagsDialog({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const thread = useQuietThreadShell(threadRef);
  const threads = useQuietThreadShells();
  const projects = useProjects();
  const groups = useSidebarProjectGroups();
  const projectTitles = projectDisplayNamesByKey(
    projects,
    groups.map((group) => ({
      key: group.projectKey,
      label: group.displayName,
      memberProjectRefs: group.memberProjectRefs,
    })),
  );
  const projectTitleOf = (candidate: EnvironmentThreadShell) =>
    projectTitles.get(`${candidate.environmentId}:${candidate.projectId}`) ?? null;
  return (
    <ThreadTagsDialog
      open={thread !== null && thread.archivedAt === null}
      onOpenChange={(open) => {
        if (!open && useThreadTagsDialogRequest.getState().threadRef === threadRef) {
          useThreadTagsDialogRequest.setState({ threadRef: null });
        }
      }}
      thread={thread}
      projectTitle={thread ? projectTitleOf(thread) : null}
      allThreads={threads}
      projectTitleOf={projectTitleOf}
    />
  );
}
