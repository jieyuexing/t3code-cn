import { useAtomValue } from "@effect/atom-react";
import { randomUUID } from "../lib/utils";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  searchableThreadGroups,
  threadGroupName,
  threadGroupSearch,
  threadGroupEditTargets,
} from "@t3tools/client-runtime/state/thread-groups";
import {
  MAX_THREAD_GROUP_DEPTH,
  threadGroupDissolves,
  joinsThreadSubgroup,
  threadGroupLabelEdits,
  threadGroupPathLabel,
  threadGroupTarget,
  threadSubgroup,
} from "@t3tools/client-runtime/state/thread-group-tree";
import {
  threadGroupWrites,
  type ThreadGroupChange,
  type ThreadGroupWrite,
  unsavedThreadGroups,
} from "@t3tools/client-runtime/state/thread-group-retry";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { sameThreadGroup, type ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, useMessages } from "gt-react";
import { ListTreeIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { create } from "zustand";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  readEnvironmentThreadGroupNesting,
  readEnvironmentThreadGroupsEnabled,
  readConfirmedThreadShells,
  readThreadShells,
} from "../state/entities";
import { environmentThreadShells, threadEnvironment, threadFamilies } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { textDirection } from "../textDirection";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { DialogWindow } from "./DialogWindow";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { toastManager } from "./ui/toast";
import { ThreadGroupIcon } from "./ProjectFavicon";
import { useUnsavedThreadGroupsToast } from "./sidebar/threadGroupWrites.cn";

// The full Lucide set loads only when a group is edited.
const GroupIconEditor = lazy(() => import("./ThreadGroupIconEditor"));

type Thread = EnvironmentThreadShell;
type Request =
  // With `parent` the threads go into a subgroup of it; `pick` lets the user choose which.
  | { kind: "add"; threads: readonly Thread[]; parent?: ThreadGroup; pick?: boolean }
  | { kind: "rename" | "dissolve"; threads: readonly Thread[]; group: ThreadGroup };

const useRequest = create<{ request: (Request & { key: string }) | null }>(() => ({
  request: null,
}));
export function openThreadGroupDialog(request: Request) {
  useRequest.setState({ request: { ...request, key: randomUUID() } });
}

export function ThreadGroupDialogHost() {
  const request = useRequest((s) => s.request);
  if (!request) return null;
  const close = () => {
    if (useRequest.getState().request === request) useRequest.setState({ request: null });
  };
  return (
    <DialogWindow key={request.key} onWindowClosed={close}>
      <ThreadGroupDialog request={request} close={close} />
    </DialogWindow>
  );
}

type GroupChange = ThreadGroupChange<Thread>;

/** The changes that take each grouped thread out of its group. */
export function ungrouped(threads: readonly Thread[]): GroupChange[] {
  return threads.flatMap((thread) => (thread.group ? [{ thread, group: null }] : []));
}

/**
 * The groups a menu offers for `threads`, by name: each unsettled group that does not hold all
 * of them.
 * Null when a thread's machine has Thread groups off, so the menu has no group items.
 */
export function joinableGroups(threads: readonly Thread[]): ThreadGroup[] | null {
  if (!threads.every((thread) => readEnvironmentThreadGroupsEnabled(thread.environmentId)))
    return null;
  const nests = threadsSupportNesting(threads);
  return appAtomRegistry
    .get(environmentThreadShells.listedThreadGroupsAtom)
    .filter(
      (group) =>
        (nests || !group.parents?.length) &&
        threads.some((thread) => thread.group?.id !== group.id),
    );
}

/** Whether every thread's machine can store nested groups. */
export function threadsSupportNesting(threads: readonly Thread[]) {
  return threads.every((thread) => readEnvironmentThreadGroupNesting(thread.environmentId));
}

/** The group a new subgroup for `threads` would go in: the one all of them share. */
export function subgroupParent(threads: readonly Thread[]): ThreadGroup | null {
  const groupId = threads[0]?.group?.id;
  if (!groupId || !threads.every((thread) => thread.group?.id === groupId)) return null;
  if (!threadsSupportNesting(threads) || joinableGroups(threads) === null) return null;
  const parent = appAtomRegistry
    .get(environmentThreadShells.listedThreadGroupsAtom)
    .find((group) => group.id === groupId);
  return parent && (parent.parents?.length ?? 0) + 1 < MAX_THREAD_GROUP_DEPTH ? parent : null;
}

/**
 * Moves threads into or out of groups, each on its own environment. A thread that changed group
 * since the caller read it keeps its newer group. Returns the failed threads and their errors.
 */
export function useSetThreadGroups() {
  const m = useMessages();
  const setGroup = useOrchestrationCommand(threadEnvironment.setGroup, { reportFailure: false });
  const showUnsaved = useUnsavedThreadGroupsToast();
  const send = async (changes: readonly ThreadGroupWrite<Thread>[], offerRetry = true) => {
    const results = await Promise.all(
      changes.map(({ thread, group }) =>
        // An older server would save the subgroup and drop its parents.
        joinsThreadSubgroup(thread, group) && !threadsSupportNesting([thread])
          ? null
          : setGroup({
              environmentId: thread.environmentId,
              input: { threadId: thread.id, group, expectedGroup: thread.group ?? null },
            }),
      ),
    );
    const outcome = unsavedThreadGroups(changes, results, m);
    if (outcome) showUnsaved(outcome, offerRetry ? send : undefined);
    return outcome?.failed ?? [];
  };
  return (changes: readonly GroupChange[], options?: { readonly offerRetry: boolean }) =>
    send(
      threadGroupWrites(readConfirmedThreadShells(), changes, readThreadShells()),
      options?.offerRetry,
    );
}

const searchableGroupsAtom = Atom.make((get) =>
  searchableThreadGroups(get(environmentThreadShells.listedThreadGroupsAtom)),
);
const EMPTY_SEARCHABLE_GROUPS_ATOM = Atom.make<Atom.Type<typeof searchableGroupsAtom>>([]);
const ZERO_MEMBER_COUNT_ATOM = Atom.make(0);

const visibleThreadsAtom = Atom.make((get) =>
  filterVisibleThreadListThreads(get(environmentThreadShells.threadShellsAtom), {
    delegatedUnderParent: get(environmentThreadShells.delegatedUnderParentAtom),
  }),
);

const visibleGroupMemberCountAtom = Atom.family((groupId: string) =>
  Atom.make((get) => threadGroupEditTargets(get(visibleThreadsAtom), groupId).length),
);

// The server's row. The shown one already has the group a save in flight asks for.
function serverThread(get: <A>(atom: Atom.Atom<A>) => A, { environmentId, id }: Thread) {
  return get(threadFamilies.snapshotAtom(environmentId))?.threads.find((t) => t.id === id);
}

// A partially created group may be settled or still in flight. Respect a subsequent rename.
const createdGroupsAtom = Atom.family((created: readonly ThreadGroup[]) =>
  Atom.make((get) => {
    const previous = Option.getOrElse(get.self<readonly ThreadGroup[]>(), () => created);
    const environmentIds = [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))];
    return previous.map((group) => {
      const members = environmentIds.flatMap((id) =>
        (get(threadFamilies.snapshotAtom(id))?.threads ?? []).filter(
          (thread) => thread.archivedAt === null && thread.group?.id === group.id,
        ),
      );
      return (members.find((thread) => thread.group?.icon) ?? members[0])?.group ?? group;
    });
  }),
);

type PendingThread = { thread: Thread; conflict: boolean };

// What the server's membership check reads: the whole group, so a rename of a parent counts.
const sameMembership = (a: Thread["group"], b: Thread["group"]) => sameThreadGroup(a, b);

// The conflict can arrive before the shell update. Capture only the first move so a later
// change while the dialog is open still fails the next membership check.
const pendingThreadsAtom = Atom.family((failed: readonly PendingThread[]) =>
  Atom.make((get) => {
    const previous = Option.getOrElse(get.self<readonly PendingThread[]>(), () => failed);
    return previous.map((entry) => {
      if (!entry.conflict) return entry;
      const { thread } = entry;
      const current = serverThread(get, thread);
      // A missing row is not a move. It returns when the thread leaves the archive.
      if (!current || sameMembership(current.group, thread.group)) {
        return entry;
      }
      return { thread: { ...thread, group: current.group }, conflict: false };
    });
  }),
);

function ThreadGroupDialog({ request, close }: { request: Request; close: () => void }) {
  const gt = useGT();
  const listedGroups = useAtomValue(
    request.kind === "add" ? searchableGroupsAtom : EMPTY_SEARCHABLE_GROUPS_ATOM,
  );
  const memberCount = useAtomValue(
    request.kind === "rename"
      ? visibleGroupMemberCountAtom(request.group.id)
      : ZERO_MEMBER_COUNT_ATOM,
  );
  const [name, setName] = useState(request.kind === "rename" ? request.group.name : "");
  // The heading may miss the icon when a filter hides the member that holds it.
  const [openedIcon] = useState(() =>
    request.kind === "rename"
      ? (request.group.icon ??
        readThreadShells().find(
          (thread) => thread.group?.id === request.group.id && thread.group.icon,
        )?.group?.icon)
      : undefined,
  );
  const [icon, setIcon] = useState<ThreadGroup["icon"] | null>(openedIcon);
  const [busy, setBusy] = useState(false);
  // A new group is in the list before the reply, but the dialog that makes it must not offer it.
  const [groups, setOfferedGroups] = useState(listedGroups);
  if (!busy && groups !== listedGroups) setOfferedGroups(listedGroups);
  const [failedThreads, setFailedThreads] = useState<readonly PendingThread[]>([]);
  const pending = useAtomValue(pendingThreadsAtom(failedThreads));
  const pendingThreads =
    pending.length > 0 ? pending.map((entry) => entry.thread) : request.threads;
  const [created, setCreated] = useState<readonly ThreadGroup[]>([]);
  const retryGroups = useAtomValue(createdGroupsAtom(created));
  const setGroups = useSetThreadGroups();
  const removing = request.kind === "dissolve";
  const groupName = threadGroupName(name);
  const parent = request.kind === "add" ? request.parent : undefined;
  // Only groups created by this dialog can be retried outside the list of offered groups.
  // Among equal names, only one at the same level counts.
  const sameLevel = (group: ThreadGroup) => group.parents?.at(-1)?.id === parent?.id;
  const namedGroup =
    groups.find((g) => g.lowercaseName === groupName?.toLowerCase() && sameLevel(g.group))?.group ??
    retryGroups.find((g) => g.name === groupName && sameLevel(g));
  const matchesSearch = threadGroupSearch(groupName ?? "");
  const pick = request.kind === "add" && request.pick === true;
  const [picked, setPicked] = useState<readonly string[]>([]);
  const pickKey = (thread: Thread) => `${thread.environmentId}:${thread.id}`;

  const apply = async (target: ThreadGroup | null, isNew = false) => {
    setBusy(true);
    const shells = readThreadShells();
    let joined = target;
    if (request.kind === "add" && target) {
      // A group this dialog makes has no member yet. Any other target must still exist.
      joined = threadGroupTarget(shells, target, isNew ? { parent } : undefined);
      if (!joined) {
        toastManager.add({
          type: "error",
          title: gt`The thread group changed. Review its membership and try again.`,
        });
        setCreated([]);
        setBusy(false);
        return;
      }
    }
    // A rename or ungroup covers every member, including threads a filter or the archive hides.
    const changes: readonly GroupChange[] =
      request.kind === "add"
        ? pendingThreads
            .filter((thread) => !pick || picked.includes(pickKey(thread)))
            .map((thread) => ({ thread, group: joined }))
        : request.kind === "dissolve"
          ? threadGroupDissolves(shells, request.group.id)
          : // Threads can hold different names and icons, so only what was edited here is saved.
            threadGroupLabelEdits(
              shells,
              request.group.id,
              { name: request.group.name, icon: openedIcon },
              target!,
            );
    // A thread may move away and back while another server is still saving.
    const attempt = pendingThreadsAtom(
      request.kind === "add" ? changes.map(({ thread }) => ({ thread, conflict: true })) : [],
    );
    // A new group can be renamed and hidden before the last server replies.
    const creating =
      request.kind === "add" &&
      changes.length > 1 &&
      joined &&
      !groups.some((g) => g.group.id === joined.id) &&
      !retryGroups.some((g) => g.id === joined.id)
        ? createdGroupsAtom([joined, ...retryGroups])
        : undefined;
    const releaseCreated = creating && appAtomRegistry.mount(creating);
    const release = appAtomRegistry.mount(attempt);
    // Only the add dialog stays open to retry; the others leave that to the toast.
    const failed = await setGroups(changes, { offerRetry: request.kind !== "add" });
    const duringSave = appAtomRegistry.get(attempt);
    const observed = creating && appAtomRegistry.get(creating);
    releaseCreated?.();
    release();
    if (failed.length === 0 || request.kind !== "add") {
      close();
      return;
    }
    if (observed && failed.length < changes.length) setCreated(observed);
    setFailedThreads(
      failed.map((failure) => {
        const firstMove = duringSave[failure.index];
        if (!failure.conflict || !firstMove || firstMove.conflict) return failure;
        const { thread } = failure;
        const current = serverThread((atom) => appAtomRegistry.get(atom), thread);
        // Only a return to the submitted membership supersedes the first move.
        return current && sameMembership(current.group, thread.group)
          ? { thread, conflict: false }
          : firstMove;
      }),
    );
    setBusy(false);
  };

  const title =
    request.kind === "rename"
      ? gt`Edit group`
      : removing
        ? gt`Ungroup threads`
        : parent
          ? gt`New subgroup`
          : gt`Add to group`;
  const nothingPicked = pick && picked.length === 0;
  const submit = () => {
    if (busy || nothingPicked) return;
    if (removing) return void apply(null);
    if (groupName === null || icon === null) return;
    void apply(
      request.kind === "rename"
        ? { id: request.group.id, name: groupName, ...(icon ? { icon } : {}) }
        : (namedGroup ??
            (parent
              ? threadSubgroup(parent, { id: randomUUID(), name: groupName })
              : { id: randomUUID(), name: groupName })),
      !namedGroup,
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup className={request.kind === "rename" ? "sm:w-[34rem]" : "sm:max-w-md"}>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <span className="flex items-center gap-2">
                <ListTreeIcon className="size-4" />
                {title}
              </span>
            </DialogTitle>
            {removing ? (
              <DialogDescription>
                {request.kind === "dissolve" && request.group.parents ? (
                  <T>Threads and subgroups move up to the parent group.</T>
                ) : (
                  <T>Threads stay in their current lists.</T>
                )}
              </DialogDescription>
            ) : parent ? (
              <DialogDescription>
                {gt`In ${{ group: threadGroupPathLabel(parent) }}`}
              </DialogDescription>
            ) : request.kind === "rename" ? (
              <DialogDescription>
                <T>Change the group's name, icon, and color.</T>
              </DialogDescription>
            ) : null}
          </DialogHeader>
          <DialogPanel>
            {request.kind === "rename" ? (
              <Suspense fallback={<div className="h-[34rem]" />}>
                <GroupIconEditor
                  name={name}
                  onNameChange={setName}
                  fallbackName={request.group.name}
                  icon={icon}
                  onIconChange={setIcon}
                  count={memberCount}
                />
              </Suspense>
            ) : removing ? null : (
              <Input
                aria-label={gt`Group name`}
                autoFocus
                placeholder={gt`Group name`}
                value={name}
                maxLength={80}
                onChange={(event) => setName(event.target.value)}
              />
            )}
            {pick ? (
              <fieldset className="mt-3 flex max-h-56 flex-col overflow-y-auto">
                <legend className="pb-1 text-xs text-muted-foreground">
                  <T>Threads to move into the subgroup</T>
                </legend>
                {request.threads.map((thread) => (
                  <label
                    key={pickKey(thread)}
                    className="flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 text-sm hover:bg-accent"
                  >
                    <Checkbox
                      checked={picked.includes(pickKey(thread))}
                      disabled={busy}
                      onCheckedChange={(checked) =>
                        setPicked((keys) =>
                          checked
                            ? [...keys, pickKey(thread)]
                            : keys.filter((key) => key !== pickKey(thread)),
                        )
                      }
                    />
                    <span className="truncate" dir={textDirection(thread.title)}>
                      {thread.title}
                    </span>
                  </label>
                ))}
              </fieldset>
            ) : null}
            {request.kind === "add" && !parent && groups.length > 0 ? (
              <div className="mt-3 flex flex-col">
                {groups
                  .filter(
                    (g) =>
                      (!g.group.parents?.length || threadsSupportNesting(pendingThreads)) &&
                      pendingThreads.some((t) => t.group?.id !== g.group.id) &&
                      matchesSearch(g),
                  )
                  .map(({ group: g }) => (
                    <button
                      key={g.id}
                      type="button"
                      disabled={busy}
                      onClick={() => void apply(g)}
                      className="flex h-9 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent"
                    >
                      <ThreadGroupIcon
                        icon={g.icon}
                        className="size-4 shrink-0 text-muted-foreground"
                      />
                      <span className="truncate" dir={textDirection(g.name)}>
                        {threadGroupPathLabel(g)}
                      </span>
                    </button>
                  ))}
              </div>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              disabled={
                busy || nothingPicked || (!removing && (groupName === null || icon === null))
              }
            >
              {removing
                ? title
                : request.kind === "rename"
                  ? gt`Save`
                  : namedGroup
                    ? gt`Add to group`
                    : gt`Create group`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
