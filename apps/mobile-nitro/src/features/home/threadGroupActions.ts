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
  type ThreadGroupDestination,
  type ThreadGroupParentTarget,
} from "@t3tools/client-runtime/state/thread-groups";
import {
  resolveThreadGroupHeadingAction,
  type ThreadGroupHeadingAction,
  type ThreadListGroupHeading,
} from "@t3tools/client-runtime/state/thread-list";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { msg, part, plural } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { openNewChatWithDraft } from "../../navigation/rootNavigation.ts";
import { randomUUID } from "../../platform/native.ts";
import { beginNewChatInGroup } from "../../state/newChat.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { readEnvironmentScope } from "../../state/server.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import {
  confirmedThreadShellsAtom,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads.ts";
import { alert, chooseOption, confirm, impactHaptic, prompt } from "../../ui/uikit.ts";
import * as Actions from "./threadListActions.ts";

// Native menus and prompts call these outside React, matching apps/mobile's threadGroupActions.ts.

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

function canChange(threads: ReadonlyArray<Thread>): boolean {
  if (
    threads.every((thread) =>
      readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
    )
  ) {
    return true;
  }
  alert(m(msg("Could not update group")), m(msg("This connection cannot change threads.")));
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
  const outcome = unsavedThreadGroups(writes, results, m);
  if (!outcome) return showRetryNotice(writes);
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
  if (!(await confirm({ title, message: description, confirmText: m(msg("Retry")) }))) return;
  const retries = threadGroupRetries(confirmedThreads(), unsaved, liveThreads());
  if (retries.length > 0) return saveThreadGroups(retries);
  showRetryNotice(retries);
}

function showRetryNotice(retries: ReadonlyArray<ThreadGroupWrite<Thread>>) {
  const notice = threadGroupRetryNotice(retries, m);
  if (!notice) return;
  const title = retries.length > 0 ? m(msg("Check this group")) : m(msg("Could not update group"));
  alert(title, notice);
}

export function joinThreadGroup(input: Thread, group: ThreadGroup) {
  const thread = liveThread(input);
  if (thread.group?.id === group.id || !canChange([thread])) return;
  impactHaptic();
  void setThreadGroups([{ thread, group }]);
}

export function removeThreadFromGroup(input: Thread) {
  const thread = liveThread(input);
  if (!thread.group || !canChange([thread])) return;
  impactHaptic();
  void setThreadGroups([{ thread, group: null }]);
}

/** Asks for a name. Typing the name of a listed group joins it. */
export async function addThreadToNewGroup(input: Thread) {
  // Read before prompting so a move synced while the prompt is open is refused, not overwritten.
  const thread = liveThread(input);
  if (!canChange([thread])) return;
  const entered = await prompt({
    title: m(msg("New group")),
    message: m(msg("Threads in a group list together, also across projects and machines.")),
    placeholder: m(msg("Group name")),
    initialValue: "",
    confirmText: m(msg({ context: "verb, creates a thread group" })`Create`),
  });
  if (entered === undefined) return;
  const name = threadGroupName(entered);
  if (name === null) return;
  // Match only offered groups so typing a name cannot silently reopen a settled group.
  const group = threadGroupNamed(
    appAtomRegistry.get(environmentThreadShells.listedThreadGroupsAtom),
    name,
  ) ?? { id: randomUUID(), name };
  if (thread.group?.id === group.id) return;
  impactHaptic();
  await setThreadGroups([{ thread, group }]);
}

function supportsNesting(threads: ReadonlyArray<Thread>) {
  return threadGroupNestingSupported(appAtomRegistry.get(environmentServerConfigsAtom), threads);
}

/** Asks for a name and moves the thread into that subgroup of the group it is in. */
export async function addThreadToNewSubgroup(input: Thread) {
  const thread = liveThread(input);
  const groups = appAtomRegistry.get(environmentThreadShells.listedThreadGroupsAtom);
  const parent = threadSubgroupParent(groups, thread.group);
  if (!parent || !supportsNesting([thread]) || !canChange([thread])) return;
  const entered = await prompt({
    title: m(msg("New subgroup")),
    message: threadGroupPathLabel(parent),
    placeholder: m(msg("Group name")),
    initialValue: "",
    confirmText: m(msg({ context: "verb, creates a thread group" })`Create`),
  });
  const name = entered === undefined ? null : threadGroupName(entered);
  if (name === null) return;
  // The parent may have moved, or grown too deep, while the prompt was open.
  const latest = appAtomRegistry.get(environmentThreadShells.listedThreadGroupsAtom);
  const current = threadSubgroupParent(latest, thread.group);
  if (!current) {
    alert(
      m(msg("Could not update group")),
      m(msg("The thread group changed. Review its membership and try again.")),
    );
    return;
  }
  const group =
    threadGroupNamed(latest, name, current) ?? threadSubgroup(current, { id: randomUUID(), name });
  impactHaptic();
  await setThreadGroups([{ thread, group }]);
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
) {
  const changes = threadGroupEditsAndMove(draft, liveThreads(), parent);
  if (changes === null) {
    alert(
      m(msg("Could not update group")),
      m(msg("The thread group changed. Review its membership and try again.")),
    );
    return;
  }
  const targets = changes.map(({ thread }) => thread);
  if (targets.length === 0 || !canChange(targets)) return;
  // The sheet read support before it opened; a member on an older machine may have joined since.
  if (parent !== undefined && !supportsNesting(targets)) {
    alert(m(msg("Could not update group")), m(msg("Update the server to move this group")));
    return;
  }
  impactHaptic();
  void setThreadGroups(changes);
}

/** Direct threads move to the parent group, or out; subgroups move up one level. */
function dissolveChanges(groupId: string) {
  return threadGroupDissolves(liveThreads(), groupId);
}

export async function ungroupThreadGroup(group: ThreadGroup) {
  if (!canChange(threadGroupEditTargets(liveThreads(), group.id))) return;
  const confirmed = await confirm({
    title: m(msg`Ungroup ${{ name: group.name }}?`),
    message: group.parents?.length
      ? m(msg("Threads and subgroups move up to the parent group."))
      : m(msg("Threads stay in their current lists.")),
    confirmText: m(msg("Ungroup threads")),
  });
  if (!confirmed) return;
  const changes = dissolveChanges(group.id);
  if (changes.length === 0 || !canChange(changes.map(({ thread }) => thread))) return;
  impactHaptic();
  await setThreadGroups(changes);
}

/** A group heading's Pin, Settle, Snooze and Wake run the bulk thread actions on its threads. */
export async function runThreadGroupHeadingAction(
  heading: ThreadListGroupHeading,
  choice: Exclude<ThreadGroupHeadingAction, "snooze"> | { readonly snoozedUntil: string },
) {
  const plan = resolveThreadGroupHeadingAction({
    heading,
    action: typeof choice === "string" ? choice : "snooze",
    threads: liveThreads(),
    now: new Date().toISOString(),
  });
  switch (plan.kind) {
    case "pin":
      return void (await Actions.pinThreads(plan.threads));
    case "unpin":
      return void (await Actions.unpinThreads(plan.threads));
    case "settle":
      return void (await Actions.settleThreads(plan.threads));
    case "unsettle":
      return void (await Actions.unsettleThreads(plan.threads));
    case "unsnooze":
      return void (await Actions.unsnoozeThreads(plan.threads));
    case "snooze":
      if (typeof choice !== "string")
        await Actions.snoozeThreads(plan.threads, choice.snoozedUntil);
      return;
    case "cannot-snooze":
      alert(m(msg("Could not snooze group")), m(plan.reason));
  }
}

function destinationTitle(destination: ThreadGroupDestination): string {
  return destination.environmentLabel === null
    ? destination.projectLabel
    : `${destination.projectLabel} · ${destination.environmentLabel}`;
}

export function startNewThreadInGroup(group: ThreadGroup, destination: ThreadGroupDestination) {
  beginNewChatInGroup(destination.projectRef, group);
  openNewChatWithDraft();
}

/** The ⋯ menu has no submenus, so a group on several projects asks for one in a sheet. */
export async function chooseNewThreadInGroup(
  group: ThreadGroup,
  destinations: ReadonlyArray<ThreadGroupDestination>,
): Promise<void> {
  const index =
    destinations.length === 1
      ? 0
      : await chooseOption(
          m(msg("New thread in group")),
          destinations.map((destination) => ({
            title: destinationTitle(destination),
            selected: false,
          })),
        );
  const destination = destinations[index];
  if (destination) startNewThreadInGroup(group, destination);
}

/** The ⋯ menu has no submenus, so a parent group's actions are asked for in a sheet. */
export async function chooseParentGroupAction(
  { group, destinations }: ThreadGroupParentTarget,
  canEdit: boolean,
  onEdit: (group: ThreadGroup) => void,
): Promise<void> {
  const actions = [
    ...(destinations.length > 0
      ? [
          {
            title: m(msg("New thread in group")),
            run: () => chooseNewThreadInGroup(group, destinations),
          },
        ]
      : []),
    ...(canEdit
      ? [
          { title: m(msg("Edit group")), run: () => onEdit(group) },
          { title: m(msg("Ungroup threads")), run: () => ungroupThreadGroup(group) },
        ]
      : []),
  ];
  if (actions.length === 0) return;
  const index = await chooseOption(
    threadGroupPathLabel(group),
    actions.map(({ title }) => ({ title, selected: false })),
  );
  await actions[index]?.run();
}

export function supportsGroupLead(thread: Thread) {
  return (
    appAtomRegistry.get(environmentServerConfigsAtom).get(thread.environmentId)?.environment
      .capabilities.threadGroupLead === true
  );
}

export async function setThreadGroupLead(thread: Thread, groupLead: boolean) {
  if (
    thread.group == null ||
    thread.archivedAt !== null ||
    !supportsGroupLead(thread) ||
    !canChange([thread])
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
    alert(m(msg("Could not update group")), atomCommandFailureMessage(result, m));
  }
}
