import { groupDraft, threadGroupEditsAndMove } from "@t3tools/client-runtime/thread-group-editor";
import {
  joinsThreadSubgroup,
  threadGroupDissolves,
  threadGroupMoveTargets,
  threadGroupNamed,
  threadGroupNestingSupported,
  threadGroupPathLabel,
  threadSubgroup,
  threadSubgroupParent,
} from "@t3tools/client-runtime/state/thread-group-tree";
import {
  threadGroupRetries,
  threadGroupRetryNotice,
  threadGroupWrites,
  type ThreadGroupChange,
  type ThreadGroupWrite,
  unsavedThreadGroups,
} from "@t3tools/client-runtime/state/thread-group-retry";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  threadGroupEditTargets,
  threadGroupName,
} from "@t3tools/client-runtime/state/thread-groups";
import {
  resolveThreadGroupHeadingAction,
  type ThreadGroupHeadingAction,
  type ThreadListGroupHeading,
} from "@t3tools/client-runtime/state/thread-list";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { getMessages, type M, msg, part, plural } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentServerConfigsAtom } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import {
  confirmedThreadShellsAtom,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import type { BulkThreadListHandlers } from "./ThreadListSelectionBar";

// Native menus and prompts call these outside React, as the web dialog's actions do.

type Thread = EnvironmentThreadShell;
type GroupChange = ThreadGroupChange<Thread>;

function liveThreads(): ReadonlyArray<Thread> {
  return appAtomRegistry.get(environmentThreadShells.threadShellsAtom);
}

/** What a group save is worked out from: shown changes that are still saving may be undone. */
function confirmedThreads(): ReadonlyArray<Thread> {
  return appAtomRegistry.get(confirmedThreadShellsAtom);
}

function liveThread(thread: Thread): Thread {
  return (
    liveThreads().find(
      (row) => row.id === thread.id && row.environmentId === thread.environmentId,
    ) ?? thread
  );
}

function canChange(threads: ReadonlyArray<Thread>, m: M): boolean {
  if (
    threads.every((thread) =>
      readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
    )
  )
    return true;
  Dialog.alert(m(msg("Could not update group")), m(msg("This connection cannot change threads.")));
  return false;
}

/**
 * Moves threads into or out of groups, each on its own machine. A thread that changed group
 * since it was read keeps its newer group. Retry sends only the threads that were not saved.
 */
async function setThreadGroups(changes: ReadonlyArray<GroupChange>) {
  await saveThreadGroups(threadGroupWrites(confirmedThreads(), changes, liveThreads()));
}

async function saveThreadGroups(writes: ReadonlyArray<ThreadGroupWrite<Thread>>): Promise<void> {
  const results = await Promise.all(
    writes.map(({ thread, group }) =>
      // An older server would save the subgroup and drop its parents.
      joinsThreadSubgroup(thread, group) && !supportsNesting([thread])
        ? null
        : runAtomCommand(
            appAtomRegistry,
            threadEnvironment.setGroup,
            {
              environmentId: thread.environmentId,
              input: { threadId: thread.id, group, expectedGroup: thread.group ?? null },
            },
            { reportFailure: false },
          ),
    ),
  );
  const m = await getMessages();
  const outcome = unsavedThreadGroups(writes, results, m);
  if (!outcome) return showRetryNotice(writes, m);
  const { unsaved, description } = outcome;
  const count = unsaved.length;
  const title =
    count === writes.length
      ? m(msg("Could not update group"))
      : m(
          msg`${plural(
            { count },
            {
              one: part`${{ count }} thread could not be updated`,
              other: part`${{ count }} threads could not be updated`,
            },
          )}`,
        );
  await Dialog.confirm({
    title,
    message: description,
    confirmText: m(msg("Retry")),
    onConfirm: () => {
      const retries = threadGroupRetries(confirmedThreads(), unsaved, liveThreads());
      if (retries.length > 0) return void saveThreadGroups(retries);
      showRetryNotice(retries, m);
    },
  });
}

function showRetryNotice(retries: ReadonlyArray<ThreadGroupWrite<Thread>>, m: M) {
  const notice = threadGroupRetryNotice(retries, m);
  if (!notice) return;
  const title = retries.length > 0 ? m(msg("Check this group")) : m(msg("Could not update group"));
  Dialog.alert(title, notice);
}

export function joinThreadGroup(input: Thread, groupId: string, m: M) {
  const group = appAtomRegistry
    .get(environmentThreadShells.listedThreadGroupsAtom)
    .find((candidate) => candidate.id === groupId);
  if (!group) return;
  const thread = liveThread(input);
  if (thread.group?.id === group.id || !canChange([thread], m)) return;
  void setThreadGroups([{ thread, group }]);
}

export function removeThreadFromGroup(input: Thread, m: M) {
  const thread = liveThread(input);
  if (!thread.group || !canChange([thread], m)) return;
  void setThreadGroups([{ thread, group: null }]);
}

/** Asks for a name. Typing the name of a listed group joins it. */
export function addThreadToNewGroup(input: Thread, m: M) {
  // Read before prompting so a move synced while the prompt is open is refused, not overwritten.
  const thread = liveThread(input);
  if (!canChange([thread], m)) return;
  Dialog.prompt({
    title: m(msg("New group")),
    message: m(msg("Threads in a group list together, also across projects and machines.")),
    placeholder: m(msg("Group name")),
    initialValue: "",
    confirmText: m(msg({ context: "verb, creates a thread group" })`Create`),
    onConfirm: (value) => {
      const name = threadGroupName(value);
      if (name === null) return;
      // Match only offered groups so typing a name cannot silently reopen a settled group.
      const group = threadGroupNamed(
        appAtomRegistry.get(environmentThreadShells.listedThreadGroupsAtom),
        name,
      ) ?? { id: uuidv4(), name };
      if (thread.group?.id === group.id) return;
      void setThreadGroups([{ thread, group }]);
    },
  });
}

function supportsNesting(threads: ReadonlyArray<Thread>) {
  return threadGroupNestingSupported(appAtomRegistry.get(environmentServerConfigsAtom), threads);
}

/** Asks for a name and moves the thread into that subgroup of the group it is in. */
export function addThreadToNewSubgroup(input: Thread, m: M) {
  const thread = liveThread(input);
  const groups = appAtomRegistry.get(environmentThreadShells.listedThreadGroupsAtom);
  const parent = threadSubgroupParent(groups, thread.group);
  if (!parent || !supportsNesting([thread]) || !canChange([thread], m)) return;
  Dialog.prompt({
    title: m(msg("New subgroup")),
    message: threadGroupPathLabel(parent),
    placeholder: m(msg("Group name")),
    initialValue: "",
    confirmText: m(msg({ context: "verb, creates a thread group" })`Create`),
    onConfirm: (value) => {
      const name = threadGroupName(value);
      if (name === null) return;
      // The parent may have moved, or grown too deep, while the prompt was open.
      const latest = appAtomRegistry.get(environmentThreadShells.listedThreadGroupsAtom);
      const current = threadSubgroupParent(latest, thread.group);
      if (!current) {
        Dialog.alert(
          m(msg("Could not update group")),
          m(msg("The thread group changed. Review its membership and try again.")),
        );
        return;
      }
      const group =
        threadGroupNamed(latest, name, current) ?? threadSubgroup(current, { id: uuidv4(), name });
      void setThreadGroups([{ thread, group }]);
    },
  });
}

/** Where the edit sheet can move a group, or null when a member's machine cannot nest groups. */
export function threadGroupMoveChoices(groupId: string) {
  const threads = liveThreads();
  return supportsNesting(threadGroupEditTargets(threads, groupId))
    ? threadGroupMoveTargets(threads, groupId)
    : null;
}

export function threadGroupDraft(group: ThreadGroup) {
  return groupDraft(group, liveThreads());
}

export function editThreadGroup(
  draft: ReturnType<typeof threadGroupDraft>,
  parent: ThreadGroup | null | undefined,
  m: M,
) {
  const changes = threadGroupEditsAndMove(draft, liveThreads(), parent);
  if (changes === null) {
    Dialog.alert(
      m(msg("Could not update group")),
      m(msg("The thread group changed. Review its membership and try again.")),
    );
    return;
  }
  const targets = changes.map(({ thread }) => thread);
  if (targets.length === 0 || !canChange(targets, m)) return;
  // The sheet read support before it opened; a member on an older machine may have joined since.
  if (parent !== undefined && !supportsNesting(targets)) {
    Dialog.alert(m(msg("Could not update group")), m(msg("Update the server to move this group")));
    return;
  }
  void setThreadGroups(changes);
}

/** Direct threads move to the parent group, or out; subgroups move up one level. */
function dissolveChanges(groupId: string) {
  return threadGroupDissolves(liveThreads(), groupId);
}

export function ungroupThreadGroup(group: ThreadGroup, m: M) {
  if (!canChange(threadGroupEditTargets(liveThreads(), group.id), m)) return;
  Dialog.confirm({
    title: m(msg`Ungroup ${{ name: group.name }}?`),
    message: group.parents?.length
      ? m(msg("Threads and subgroups move up to the parent group."))
      : m(msg("Threads stay in their current lists.")),
    confirmText: m(msg("Ungroup threads")),
    onConfirm: () => {
      void setThreadGroups(dissolveChanges(group.id));
    },
  });
}

export type ThreadGroupHeadingChoice =
  | Exclude<ThreadGroupHeadingAction, "snooze">
  | { readonly snoozedUntil: string };

/** A group heading's Pin, Settle, Snooze and Wake run the bulk thread actions on its threads. */
export function runThreadGroupHeadingAction(
  heading: ThreadListGroupHeading,
  choice: ThreadGroupHeadingChoice,
  actions: Pick<
    BulkThreadListHandlers,
    | "pinThreads"
    | "unpinThreads"
    | "settleThreads"
    | "unsettleThreads"
    | "snoozeThreads"
    | "unsnoozeThreads"
  >,
  m: M,
) {
  const plan = resolveThreadGroupHeadingAction({
    heading,
    action: typeof choice === "string" ? choice : "snooze",
    threads: liveThreads(),
    now: new Date().toISOString(),
  });
  switch (plan.kind) {
    case "pin":
      return void actions.pinThreads(plan.threads);
    case "unpin":
      return void actions.unpinThreads(plan.threads);
    case "settle":
      return void actions.settleThreads(plan.threads);
    case "unsettle":
      return void actions.unsettleThreads(plan.threads);
    case "unsnooze":
      return void actions.unsnoozeThreads(plan.threads);
    case "snooze":
      if (typeof choice !== "string") void actions.snoozeThreads(plan.threads, choice.snoozedUntil);
      return;
    case "cannot-snooze":
      Dialog.alert(m(msg("Could not snooze group")), m(plan.reason));
  }
}

export function supportsGroupLead(thread: Thread) {
  return (
    appAtomRegistry.get(environmentServerConfigsAtom).get(thread.environmentId)?.environment
      .capabilities.threadGroupLead === true
  );
}

export async function setThreadGroupLead(thread: Thread, groupLead: boolean, m: M) {
  if (
    thread.group == null ||
    thread.archivedAt !== null ||
    !supportsGroupLead(thread) ||
    !canChange([thread], m)
  )
    return;
  const result = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.setGroup,
    {
      environmentId: thread.environmentId,
      input: {
        threadId: thread.id,
        group: thread.group,
        expectedGroup: thread.group,
        groupLead,
      },
    },
    { reportFailure: false },
  );
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    Dialog.alert(m(msg("Could not update group")), atomCommandFailureMessage(result, m));
  }
}
