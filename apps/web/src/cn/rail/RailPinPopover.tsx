/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { MicIcon, PlusIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { BookmarkDialog } from "~/browser/bookmarks/BookmarkDialog.cn";
import { useBrowserBookmarksStore } from "~/browser/bookmarks/bookmarksStore.cn";
import { BookmarkProfileTag } from "~/browser/profiles/BookmarkProfileTag.cn";
import { JiraIcon } from "~/components/Icons";
import { Checkbox } from "~/components/ui/checkbox";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import { RAIL_BUILTIN_LABELS, VISIBLE_RAIL_BUILTIN_IDS } from "./railBuiltins";
import { isPinned, togglePin, type RailConfig, type RailItem } from "./rail.logic";
import type { WebApps } from "./useWebApps.cn";
import { useWebAppStore } from "./webAppStore.cn";
import { WebAppIcon } from "./WebAppIcon.cn";

function PinRow(props: {
  readonly label: string;
  readonly icon?: ReactNode;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onToggle: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex h-8 items-center gap-2 rounded-(--control-radius) px-2 hover:bg-accent/60">
      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-sm">
        <Checkbox
          checked={props.checked}
          disabled={props.disabled}
          onCheckedChange={props.onToggle}
        />
        {props.icon}
        <span className="min-w-0 flex-1 truncate">{props.label}</span>
        {props.children}
      </label>
    </div>
  );
}

const SectionTitle = (props: { readonly children: ReactNode }) => (
  <div className="px-2 pt-2 pb-1 font-medium text-muted-foreground text-xs">{props.children}</div>
);

/** The rail's plus: tick which panels and apps to pin, or add a website. */
export function RailPinPopover(props: {
  readonly config: RailConfig;
  readonly canEdit: boolean;
  readonly onChange: (next: RailConfig) => void;
  readonly owner: ScopedThreadRef;
  readonly web: WebApps;
  readonly meetings: {
    readonly label: string;
    readonly pinned: boolean;
  } | null;
  readonly children: ReactNode;
}) {
  const { config, canEdit, onChange, owner, web, meetings } = props;
  const [open, setOpen] = useState(false);
  // Saves to the list it was opened from, even if the rail has moved to another environment since.
  const [addingTo, setAddingTo] = useState<EnvironmentId | null>(null);
  const addBookmark = useBrowserBookmarksStore((state) => state.addBookmark);
  const togglePinBookmark = useBrowserBookmarksStore((state) => state.togglePinBookmark);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <button
                  type="button"
                  aria-label="Add apps"
                  className="flex size-8 cursor-pointer items-center justify-center rounded-(--control-radius) text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                />
              }
            />
          }
        >
          {props.children}
        </TooltipTrigger>
        <TooltipPopup side="left">Add apps</TooltipPopup>
      </Tooltip>
      <PopoverPopup side="left" align="end" width="md" padding="compact">
        <div className="max-h-[60vh] w-full overflow-y-auto">
          <SectionTitle>Panels</SectionTitle>
          {VISIBLE_RAIL_BUILTIN_IDS.map((id) => {
            const item: RailItem = { _tag: "builtin", id };
            const { label, icon: Icon } = RAIL_BUILTIN_LABELS[id];
            return (
              <PinRow
                key={id}
                label={label}
                icon={<Icon className="size-4 text-muted-foreground" />}
                checked={isPinned(config, item)}
                disabled={!canEdit}
                onToggle={() => onChange(togglePin(config, item))}
              />
            );
          })}
          <SectionTitle>{meetings === null ? "Web apps" : "Apps"}</SectionTitle>
          {web.hasIssues ? (
            <PinRow
              label="Jira"
              icon={<JiraIcon className="size-4 text-muted-foreground" />}
              checked={web.jiraPinned}
              disabled={false}
              onToggle={() => useWebAppStore.getState().setJiraPinned(!web.jiraPinned)}
            />
          ) : null}
          {web.bookmarks.items.map((bookmark) => (
            <PinRow
              key={bookmark.id}
              label={bookmark.title}
              icon={
                <span className="relative flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                  <WebAppIcon
                    owner={owner}
                    app={{ key: bookmark.id, kind: "site", bookmark }}
                    account={null}
                  />
                </span>
              }
              checked={bookmark.pinToSidebar === true}
              disabled={!web.canEdit}
              onToggle={() => void togglePinBookmark(web.bookmarks.owner, bookmark.id)}
            >
              <BookmarkProfileTag profileId={bookmark.profileId} />
            </PinRow>
          ))}
          {meetings === null ? null : (
            <PinRow
              label={meetings.label}
              icon={<MicIcon className="size-4 text-muted-foreground" />}
              checked={meetings.pinned}
              disabled={false}
              onToggle={() => useWebAppStore.getState().setMeetingsPinned(!meetings.pinned)}
            />
          )}
          <button
            type="button"
            disabled={!web.canEdit}
            className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-2 text-left text-sm outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-40"
            onClick={() => {
              setOpen(false);
              setAddingTo(web.bookmarks.owner);
            }}
          >
            <PlusIcon className="size-4 text-muted-foreground" />
            Add website…
          </button>
        </div>
      </PopoverPopup>
      {addingTo !== null ? (
        <BookmarkDialog
          bookmark={null}
          pinByDefault
          busy={web.bookmarks.saving}
          onClose={() => setAddingTo(null)}
          onSubmit={(value) => addBookmark(addingTo, value)}
        />
      ) : null}
    </Popover>
  );
}
