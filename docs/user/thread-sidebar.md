# Working with threads

## Start a thread

Choose **New thread** and a project. On web or desktop, Shift-click to use the current project. Mobile reuses the last project unless you turn off **Settings → General → Use last project**.

Threads in one checkout share files and a branch. Choose **New worktree** for isolation, or **New thread in this worktree** in the branch toolbar to share one. On web and desktop, Shift-click several models in a new Git thread to give each the same prompt in its own worktree.

Press `Cmd/Ctrl+Enter` to send and open another draft or, from an idle thread, advance to the next thread. Add Shift if that's already your send shortcut.

### Start without a project

Pick **No project** (`mod+alt+n` on web or desktop). **Turn into project** keeps the scratch folder in place. Use [Git actions](./source-control.md#show-git-actions) → **Initialize Git** for version control. Deleting the thread leaves its folder under `~/.t3/scratch`. Scratch threads aren't available inside a Git-managed T3 data directory.

## Move or repair a thread

Choose **Move to project…** on an idle thread. The conversation, its side chats and [subagents](./subagents.md), and its link follow you. Files stay behind. A side chat or subagent that is still working, or a subagent with its own worktree, blocks the move. [Moving between machines](./remote-access.md#continue-a-thread-on-another-machine) can transfer files too.

For a missing workspace, restore it and choose **Check again**, **Choose folder** for a worktree, or **Continue without project** for an empty folder. **Change project folder** affects every thread using that project folder.

## Find and organize work

- Search by title, branch, PR, project or message with `Cmd/Ctrl+K` or mobile thread search. Quote an exact phrase. Missing results? On web or desktop check **Projects → All environments** beside Search. Drag the left window edge to restore a hidden sidebar.
- **Copy reference** prefers the PR. Use **Copy link** (**Copy thread** on mobile) for the conversation or **Copy other → Thread ID** for scripts.
- Pin or drag threads to reorder them. On mobile use **Arrange threads**. **Settings → General → Working section** moves busy threads out of Active until they finish or need you. **Boring sidebar (group by project)** disables this and manual thread ordering.
- Enable **Settings → Labs → Thread groups** on each machine. From the thread menu choose **Add to group**, **Move to group** or **Remove from group** (long-press → **More** on mobile). Use the group menu to start a thread, edit or ungroup. Reopen a settled member to find a fully settled group. Joining an entirely snoozed group can snooze the new member too.

On web and desktop, right-click a group heading and choose **Only show this group** or **Hide this group**. This applies to subgroups and to threads in every section, including project folders. The open thread stays visible, and search still finds threads in hidden groups. The line above the list shows how many hidden threads need attention. Use **Restore** to bring back one group or show all groups. This filter is remembered on this device.

On web and desktop, a shield next to a thread’s title means company data protection is on: model and device dispatch is restricted for that thread. Hover, click or focus it to read this.

### Fixed directory

On web and desktop, a thread keeps its place and group when it starts, finishes, fails, or needs input. Only its status changes, and there is no **Working** section. Grouped threads are indented along a line that leads back to their group's heading. Threads without a group still list above all groups, and you can still drag threads to reorder them.

Rows in a group are compact. The group lead has larger, bolder text, and child threads have smaller text. A child thread in the same group and section as its main thread is listed below it, indented and joined to it with a short line. The row’s action buttons appear in the empty space at its right end, so they never cover the title, status, or date. In a narrow sidebar the date and the other-machine icon are left out, and the status moves in front of the title. If you have rearranged **Sidebar thread rows**, rows keep your lines.

**Fixed directory** is on by default, per device. To get the **Working** section back, turn it off in **Settings → Appearance → Sidebar thread rows**.

Project folders in **Boring sidebar** follow the project order, so set **Settings → General → Project order** to **Manual** if the folders should stay put too.

Enabled by default on mobile, and on web and desktop when **Fixed directory** is off (**Settings → General → Working section**, per device). Unpinned threads that are actively running—or waiting on subagents, watched PRs, or monitors—collapse into a **Working** section below Active, and return to the top of Active when they finish, fail, or need input.

- **Drag** (web/desktop): In **Pinned** and **Active**, drop a thread on a group's heading or between its threads to add it. Drag a thread out of the group to remove it. Drag the heading to move the whole group.
- **Order** (web/desktop): In **Pinned**, **Active**, and **Working**, threads without a group list above all groups. A thread you drag out of a group moves up to them.
- **Groups inside groups**: A group can hold subgroups, up to five levels. Creating and moving subgroups needs servers that support nesting, and threads on an older server are not offered subgroups to join. Moving a group updates its threads one at a time, so a change made somewhere else at the same moment, or a lost connection, can leave some of them behind. T3 Code then names the threads that were not saved. **Retry** updates only those, and skips any you have since moved, archived, or taken out of the group. If you dismissed the message, open **Move group** again and choose the place the group already shows in. That place is listed only while some threads are behind, and choosing it updates only those. If two devices move two groups into each other, both groups show a warning until you move one of them again. **Ungroup** moves the group's threads and subgroups up one level. Pinning any thread keeps the whole outermost group in **Pinned**.
- **Subgroups on web and desktop**: Choose **New subgroup…** in the group's **⋯** menu and pick the threads to move in, or choose it from the menu of one thread or several selected threads of the same group. To move a whole group, drag its heading. The upper and lower edges of another heading show an insertion line, which places the dragged group before or after that group at the same level. Drop at the edge of a top-level heading to bring a subgroup back to the top level. The center highlights a heading when you can drop inside it, including when that group is collapsed. Groups can be dragged within their current section. You can also use **Move group** in the **⋯** menu. To move single threads between levels, drag them or use **Move to group**. Each level collapses on its own.
- **Subgroups on mobile**: Choose **New subgroup…** in a grouped thread's menu, next to the other group actions, to create a subgroup with that thread. To move a whole group, open **Edit group**, pick a destination under **Move group**, and save. Each group that has threads of its own is listed under its full path, such as **Release / Bugs**. A group that holds only subgroups has no heading: open the menu of one of its subgroups and pick the parent group there to start a thread in it, edit it, or ungroup it.
- **Working section**: With **Fixed directory** off on web and desktop, and always on mobile, when any thread in a group moves into **Working**, the whole group moves with it, under the group's name in small grey text, so the group has one heading instead of one in each section. Threads in it that are finished or waiting for you keep their own status there, so open **Working** to find them. The group returns to **Active** when none of its threads is running. A group with subgroups moves as one, and each subgroup keeps its own caption. Groups show expanded in **Working** on web and desktop, even if you collapsed them in **Active**. Snoozed and settled threads stay in their sections, and do not move the group. Pin the group, or any thread in it, to keep the whole group in **Pinned**. The first thread lists first and new threads below the others. To keep groups in place while their threads run on web and desktop, turn off **Groups move into Working together** in **Settings → Appearance → Sidebar thread rows**.

### Child threads

Keep side questions next to the thread they came from. Right-click a thread and choose **Child threads** to start one with the thread's context, with a short brief, or blank. Each is a normal thread with its own model. It keeps its own group. When both are in the same group and section, the child thread is listed below its main thread and moves with it.

- **Link an existing thread**: Drag it sideways, then drop it on the main thread's row, choose **Put under a main thread…** in its menu, or choose **Child threads** → **Add existing threads…** on the main thread. **Child threads** → **Remove from main thread** takes it out again. Its history does not change.
- **Reorder**: Drag the main thread to move it with the child threads listed below it. Drag a child thread to reorder it among them. Dragging up or down never removes the link. To move a main thread that has child threads below it to another group or section, use its menu. To move one of those child threads elsewhere, remove it from the main thread first, or use its menu.
- **Summarize**: On the main thread, choose **Child threads** → **Summarize child threads…** and pick the ones to cover. The request is added after your current draft. Nothing is sent until you send it.

On mobile, long-press a thread and look under **More**, or open the thread title menu. Both threads must be on the same machine. A new child thread starts in the main thread's workspace. Linking an existing thread keeps its workspace unchanged.

## Settle, snooze, and archive

Use the thread menu. On web and desktop, `mod+z` undoes a change while the notice is visible.

- **Snooze** until a preset time, **Custom…** or **Indefinitely**. Work continues. Input requests, errors and messages can wake it early. Expand **Snoozed** in the sidebar and choose **Wake thread**. Edit presets in **Settings → Threads → Snooze options**.
- **Settle** keeps the thread searchable. Reopen from **Settled** or send a message. Idle terminals close and [settle actions](./t3-json.md) can run. Check [worktree cleanup](./project-settings.md#storage-cleanup) before leaving uncommitted work.
- **Archive** removes it from search and blocks messages, including scheduled tasks. Restore in **Settings → Archive**.

On web and desktop, drag from **Settle**, **Un-settle** or **Wake** across several rows. Press `Esc` to cancel.

![Dragging down from one thread's Settle button selects the threads below it; releasing settles all of them and the Settled count goes up](./images/drag-to-settle.webp)

## Link a pull request

Open PRs matching the branch link automatically. Right-click a PR link on web or desktop to link or unlink it. By default, seven idle days or a merged or closed PR can settle a thread. Other open linked PRs prevent PR-based settlement. Active work and pending input block automatic settlement.

Change the rules in **Settings → Threads** or choose the thread title → **Auto-settle behavior → Never**. See [PR watching](./source-control.md#linked-pull-requests-and-watching).

## Resume after a usage limit

Choose **Resume** in an empty composer after reset. If the provider gives a reset time, choose **Resume at reset** or **Snooze until reset**. Set defaults in **Settings → Threads**. Choose **Cancel auto-resume** to stop retries.

- **Delegated work** can wait up to five minutes for a known quota reset. For longer waits, the parent receives the limit and reset time. Settling or archiving the parent prevents automatic retries of its local subagents. A **Resume at reset** choice on the child still applies. Cancel a task you’ve replaced so it stays stopped.
- **Workflow steps** follow the workflow’s retry policy. You can still choose **Resume at reset** on a specific step.

## Side chats

On web or desktop send `/side <question>` or `/btw <question>`, or select reply text and choose **Ask in side chat**. The side chat shares the parent's folder, permissions and starting context. Find it under **Side chats** in thread details or above the mobile composer. Choose **Add to chat** to bring back results. Deleting or archiving the parent also affects its side chats.

![The right panel, highlighted, open beside a thread. Its + button opens a new tab: Browser, Terminal, Files, Diff, Pull request, Linked items, Device, or Side chat](./images/right-panel.webp)

Side chats and [subagents](./subagents.md) open beside the thread. Cmd/Ctrl-click to open in the main view. Change the default in **Settings → Chat**. For a separate desktop window enable **Settings → Labs → Thread pop-out windows** and choose **Pop out into window** from the thread menu.
