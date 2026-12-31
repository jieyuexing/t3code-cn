/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { useAtomValue } from "@effect/atom-react";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { MicIcon, PanelBottomIcon, PanelRightIcon, PlusIcon, SquareMenuIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { toggleBrowserMode } from "~/browser/mode/browserMode.cn";
import { usePreviewAvailable } from "~/browser/previewRuntime";
import { isBrowserModeActive } from "~/browser/mode/browserMode.logic.cn";
import {
  browserWorkspaceRef,
  isBrowserWorkspaceRef,
} from "~/browser/workspace/browserWorkspaceOwner.cn";
import { usePinnedBrowserStore } from "~/browser/pin/pinnedBrowserStore.cn";
import { isHakenDesktopSupported } from "~/cn/haken/hakenDesktop.logic";
import type { PanelLayoutControlsProps } from "~/components/chat/PanelLayoutControls";
import { PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { shortcutLabelForCommand } from "~/keybindings";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { isPreviewSupportedInRuntime } from "~/previewStateStore";
import {
  selectThreadRightPanelState,
  useRightPanelStore,
  type RightPanelSurface,
  type ThreadRightPanelState,
} from "~/rightPanelStore";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";

import { useThreadPlanProgress } from "../threadPlan/useThreadPlan";
import { RAIL_BUILTIN_LABELS } from "./railBuiltins";
import { RailOverflowPopover, type RailOverflowRow } from "./RailOverflowPopover";
import { RailPinPopover } from "./RailPinPopover";
import {
  RAIL_OVERFLOW_ROW,
  countFittingWebApps,
  fitRailItems,
  isRailItemShowing,
  moveItem,
  railItemKey,
  resolveRailClick,
  togglePin,
  type RailBuiltinId,
  type RailItem,
} from "./rail.logic";
import { useRailConfig } from "./useRailConfig";
import { useWebApps, webAppLabel, type WebApps } from "./useWebApps.cn";
import { useWebAppAccounts, WebAppIcon } from "./WebAppIcon.cn";
import { useWebAppStore } from "./webAppStore.cn";
import type { WebApp } from "./webApps.logic.cn";

export interface RailBuiltinAction {
  readonly available: boolean;
  readonly open: () => void;
}

export interface AppRailProps {
  readonly threadRef: ScopedThreadRef;
  /** Overrides the active thread's panel state (for example when a pinned browser owns the panel). */
  readonly workspaceEnabled?: boolean;
  readonly panelOwner?: ScopedThreadRef;
  readonly panelOverride?: Pick<ThreadRightPanelState, "isOpen" | "activeSurfaceId" | "surfaces">;
  /** The same controls the title bar would show; the details card's open state and its popover trigger come from here. */
  readonly controls: PanelLayoutControlsProps;
  /** Shows a tab the thread already has, opening the panel if it was folded. */
  readonly onActivate: (surface: RightPanelSurface) => void;
  readonly onCollapse: () => void;
  /** How each built-in panel opens a new tab; a panel the thread cannot offer is absent or unavailable. */
  readonly builtins: Readonly<Partial<Record<RailBuiltinId, RailBuiltinAction | undefined>>>;
}

/** Only the panels a global shortcut opens get one in their tooltip. */
const BUILTIN_SHORTCUT_COMMAND = { browser: "preview.toggle", diff: "diff.toggle" } as const;

const itemClassName = (showing: boolean, dimmed: boolean) =>
  cn(
    "relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-(--control-radius) text-muted-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
    showing ? "bg-input/64 text-foreground" : "hover:bg-accent hover:text-foreground",
    dimmed && "opacity-40",
  );

function RailButton(props: {
  readonly label: string;
  readonly shortcut?: string | null | undefined;
  readonly note?: string | undefined;
  readonly showing?: boolean;
  readonly dimmed?: boolean;
  readonly pressed?: boolean;
  /** Makes the button the trigger of this popover, which then opens and closes it itself. */
  readonly popoverHandle?: PanelLayoutControlsProps["threadPanelPopoverHandle"];
  readonly onClick: () => void;
  readonly onContextMenu?: (event: React.MouseEvent) => void;
  readonly children: ReactNode;
}) {
  const { label, shortcut, note, showing = false, dimmed = false, pressed } = props;
  const button = (
    <button
      type="button"
      aria-label={label}
      aria-disabled={dimmed || undefined}
      aria-pressed={pressed}
      data-showing={showing || undefined}
      className={itemClassName(showing, dimmed)}
      onClick={dimmed || props.popoverHandle ? undefined : props.onClick}
      onContextMenu={props.onContextMenu}
    />
  );
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          props.popoverHandle ? (
            <PopoverTrigger handle={props.popoverHandle} render={button} />
          ) : (
            button
          )
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup side="left">
        {label}
        {shortcut ? ` (${shortcut})` : ""}
        {note ? <span className="block text-muted-foreground">{note}</span> : null}
      </TooltipPopup>
    </Tooltip>
  );
}

function SortableRailItem(props: { readonly id: string; readonly children: ReactNode }) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: props.id,
  });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("flex", isDragging && "z-10 opacity-70")}
      {...listeners}
    >
      {props.children}
    </div>
  );
}

function RailGroup(props: {
  readonly keys: ReadonlyArray<string>;
  readonly editable: boolean;
  readonly onMove: (fromKey: string, toKey: string) => void;
  readonly children: ReactNode;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const handleDragEnd = (event: DragEndEvent) => {
    if (!props.editable || event.over === null || event.active.id === event.over.id) return;
    props.onMove(String(event.active.id), String(event.over.id));
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis, restrictToParentElement]}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={[...props.keys]} strategy={verticalListSortingStrategy}>
        <div className="flex flex-col items-center gap-1">{props.children}</div>
      </SortableContext>
    </DndContext>
  );
}

const webAppName = (app: WebApp, account: string | null) =>
  account === null ? webAppLabel(app) : `${webAppLabel(app)} (${account})`;

/** Right click on a web app. `slot` is the app on the rail that a hidden one can take over from. */
async function showWebAppMenu(
  event: React.MouseEvent,
  web: WebApps,
  app: WebApp,
  gt: ReturnType<typeof useGT>,
  slot?: WebApp,
) {
  event.preventDefault();
  const api = readLocalApi();
  // Jira's pin is this device's own; the sites' pins and everyone's order are the bookmarks'.
  const canUnpin = web.canEdit || app.kind === "jira";
  const running = web.running(app);
  if (api === undefined || (!canUnpin && running === null)) return;
  const action = await api.contextMenu.show(
    [
      ...(slot && web.canEdit ? [{ id: "show" as const, label: "Move to rail" }] : []),
      ...(running === null
        ? []
        : [
            {
              id: "keep-running" as const,
              label: running ? gt`Allow tab to sleep` : gt`Keep tab running`,
            },
          ]),
      ...(canUnpin
        ? [
            {
              id: "unpin" as const,
              label: gt({ context: "remove a shortcut from the app rail" })`Unpin`,
            },
          ]
        : []),
    ],
    { x: event.clientX, y: event.clientY },
  );
  if (action === "show" && slot) web.move(app.key, slot.key);
  if (action === "unpin") web.unpin(app);
  if (action === "keep-running") web.toggleRunning(app);
}

function WebAppButton(props: {
  readonly owner: ScopedThreadRef;
  readonly web: WebApps;
  readonly app: WebApp;
  readonly account: string | null;
  readonly available: boolean;
}) {
  const { owner, web, app, account, available } = props;
  const gt = useGT();
  const showing = web.showing(app);
  return (
    <RailButton
      label={webAppName(app, account)}
      note={available ? undefined : "Unavailable in this thread"}
      pressed={showing}
      showing={showing}
      dimmed={!available}
      onClick={() => web.click(app)}
      onContextMenu={(event) => void showWebAppMenu(event, web, app, gt)}
    >
      <WebAppIcon owner={owner} app={app} account={account} />
    </RailButton>
  );
}

const Separator = () => <div role="separator" className="my-1 h-px w-5 shrink-0 bg-border" />;

/**
 * The narrow bar beside the right panel: thread details and pinned built-in panels on top, pinned
 * apps at the bottom, and a plus that pins more of either.
 */
export function AppRail(props: AppRailProps) {
  const { threadRef, builtins, controls } = props;
  const { config, canEdit, save } = useRailConfig(threadRef.environmentId);
  const plan = useThreadPlanProgress(threadRef);
  const runningPlan = plan !== null && !plan.complete && !plan.stopped ? plan : null;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const storePanel = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, threadRef),
  );
  const panel = props.panelOverride ?? storePanel;
  const pinnedSource = usePinnedBrowserStore((state) => state.sourceThreadRef);
  const owner = props.workspaceEnabled
    ? browserWorkspaceRef(threadRef.environmentId)
    : (props.panelOwner ??
      (props.panelOverride !== undefined && pinnedSource !== null ? pinnedSource : threadRef));
  const workspace = isBrowserWorkspaceRef(owner);
  const workspacePanel = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, workspace ? owner : null),
  );
  const web = useWebApps({
    owner,
    panel: workspace ? workspacePanel : panel,
    onActivate: props.onActivate,
    onCollapse: props.onCollapse,
  });
  const ownerCanOperate = useEnvironmentScope(owner.environmentId, AuthPreviewOperateScope);
  const ownerHasBrowser = usePreviewAvailable(owner.environmentId);
  // Web apps act on the owner, so a pinned browser's are judged by its environment, not the screen's.
  const webAvailable =
    owner === threadRef ? builtins.browser?.available === true : ownerCanOperate && ownerHasBrowser;
  const accountOf = useWebAppAccounts();
  const router = useRouter();
  const gt = useGT();
  const meetingsPinned = useWebAppStore((state) => state.meetingsPinned);
  const meetings = isHakenDesktopSupported()
    ? { label: gt({ context: "haken settings tab" })`Meetings`, pinned: meetingsPinned }
    : null;

  const [nav, setNav] = useState<HTMLElement | null>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the room for apps is the window's height, which only the DOM knows
  useEffect(() => {
    const top = topRef.current;
    const bottom = bottomRef.current;
    if (nav === null || top === null || bottom === null) return;
    return observeResize(nav, () => {
      const overflow =
        bottom.querySelector("[data-rail-overflow]") === null ? 0 : RAIL_OVERFLOW_ROW;
      const apps = bottom.querySelector<HTMLElement>("[data-rail-web-apps]")?.offsetHeight ?? 0;
      // The scroll area's own 8px of vertical padding.
      setAvailable(
        nav.clientHeight - top.offsetHeight - (bottom.offsetHeight - overflow - apps) - 8,
      );
    });
  }, [nav]);

  const fit = fitRailItems(config.items, available);
  const pinnedMeetings = meetings?.pinned ? meetings : null;
  const appSlots = countFittingWebApps(
    web.apps.length + (pinnedMeetings === null ? 0 : 1),
    fit,
    available,
  );

  const click = (item: RailItem, open: () => void) => {
    const action = resolveRailClick(
      workspace && item.id === "browser" ? workspacePanel : panel,
      item,
    );
    if (workspace && item.id === "browser" && !workspacePanel.isOpen) {
      open();
      return;
    }
    if (action._tag === "collapse") props.onCollapse();
    else if (action._tag === "activate") props.onActivate(action.surface);
    else open();
  };

  const showMenu = async (event: React.MouseEvent, item: RailItem) => {
    event.preventDefault();
    const api = readLocalApi();
    if (api === undefined) return;
    const fullView = item.id === "browser" && isPreviewSupportedInRuntime();
    const entries = [
      ...(fullView
        ? [
            {
              id: "full" as const,
              label: isBrowserModeActive(
                selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, owner),
              )
                ? "Exit full browser view"
                : "Full browser view",
            },
          ]
        : []),
      ...(canEdit
        ? [
            {
              id: "unpin" as const,
              label: gt({ context: "remove a shortcut from the app rail" })`Unpin`,
            },
          ]
        : []),
    ];
    if (entries.length === 0) return;
    const action = await api.contextMenu.show(entries, { x: event.clientX, y: event.clientY });
    if (action === "full") void toggleBrowserMode(router);
    if (action === "unpin") void save(togglePin(config, item));
  };

  const move = (fromKey: string, toKey: string) => void save(moveItem(config, fromKey, toKey));

  const showingItem = (item: RailItem) =>
    isRailItemShowing(workspace && item.id === "browser" ? workspacePanel : panel, item);

  const builtinItems = fit.visible.map((item) => {
    const entry = RAIL_BUILTIN_LABELS[item.id];
    const action = builtins[item.id];
    const command =
      item.id === "browser" || item.id === "diff" ? BUILTIN_SHORTCUT_COMMAND[item.id] : null;
    const Icon = entry.icon;
    const dimmed = action === undefined || !action.available;
    return (
      <SortableRailItem key={railItemKey(item)} id={railItemKey(item)}>
        <RailButton
          label={entry.label}
          shortcut={shortcutLabelForCommand(keybindings, command)}
          note={dimmed ? "Unavailable in this thread" : undefined}
          showing={showingItem(item)}
          dimmed={dimmed}
          onClick={() => click(item, () => action?.open())}
          onContextMenu={(event) => void showMenu(event, item)}
        >
          <Icon className="size-4" />
        </RailButton>
      </SortableRailItem>
    );
  });

  const visibleApps = web.apps.slice(0, appSlots);
  const hiddenApps = web.apps.slice(appSlots);

  const overflowRows = fit.hidden.map((item): RailOverflowRow => {
    const showing = showingItem(item);
    const key = railItemKey(item);
    const { label, icon: Icon } = RAIL_BUILTIN_LABELS[item.id];
    const action = builtins[item.id];
    return {
      key,
      label,
      icon: <Icon className="size-4" />,
      showing,
      unavailable: action?.available ? undefined : "Unavailable in this thread",
      onSelect: () => click(item, () => action?.open()),
      onContextMenu: (event) => void showMenu(event, item),
    };
  });
  overflowRows.push(
    ...hiddenApps.map((app): RailOverflowRow => {
      const account = accountOf(app);
      return {
        key: app.key,
        label: webAppName(app, account),
        // The label already names the account; a badge would cover the small icon.
        icon: <WebAppIcon owner={owner} app={app} account={null} />,
        showing: web.showing(app),
        unavailable: webAvailable ? undefined : "Unavailable in this thread",
        onSelect: () => web.click(app),
        onContextMenu: (event) => void showWebAppMenu(event, web, app, gt, visibleApps.at(-1)),
      };
    }),
  );

  const meetingsRow =
    pinnedMeetings === null
      ? null
      : {
          key: "native:meetings",
          label: pinnedMeetings.label,
          icon: <MicIcon className="size-4" />,
          showing: false,
          onSelect: () => void router.navigate({ to: "/meetings", search: {} }),
          onContextMenu: async (event: React.MouseEvent) => {
            event.preventDefault();
            const action = await readLocalApi()?.contextMenu.show(
              [
                {
                  id: "unpin",
                  label: gt({ context: "remove a shortcut from the app rail" })`Unpin`,
                },
              ],
              { x: event.clientX, y: event.clientY },
            );
            if (action === "unpin") useWebAppStore.getState().setMeetingsPinned(false);
          },
        };
  const visibleMeetings = appSlots > web.apps.length ? meetingsRow : null;
  if (meetingsRow !== null && visibleMeetings === null) overflowRows.push(meetingsRow);

  if (!config.enabled) return null;

  return (
    <nav
      ref={setNav}
      aria-label="App rail"
      data-app-rail
      className="flex w-10 shrink-0 flex-col items-center border-l bg-background [-webkit-app-region:no-drag]"
    >
      <div ref={topRef} aria-hidden className="h-(--workspace-topbar-height) w-full shrink-0" />
      <div className="flex min-h-0 w-full flex-1 flex-col items-center scrollbar-gutter-both overflow-y-auto overflow-x-hidden py-1">
        <RailButton
          label="Thread details"
          shortcut={shortcutLabelForCommand(keybindings, "threadPanel.toggle")}
          note={runningPlan ? `Plan ${runningPlan.done}/${runningPlan.total}` : undefined}
          pressed={controls.threadPanelOpen}
          showing={controls.threadPanelOpen}
          popoverHandle={
            controls.threadPanelPresentation === "popover"
              ? controls.threadPanelPopoverHandle
              : undefined
          }
          onClick={controls.onToggleThreadPanel}
        >
          <SquareMenuIcon className="size-4" />
          {runningPlan ? (
            <span className="absolute -right-0.5 -bottom-0.5 rounded-sm bg-primary px-0.5 text-3xs leading-3 font-medium text-primary-foreground tabular-nums">
              {runningPlan.done}/{runningPlan.total}
            </span>
          ) : null}
        </RailButton>
        {builtinItems.length > 0 ? (
          <div className="flex flex-col items-center">
            <Separator />
            <RailGroup keys={fit.visible.map(railItemKey)} editable={canEdit} onMove={move}>
              {builtinItems}
            </RailGroup>
          </div>
        ) : null}
      </div>
      <div ref={bottomRef} className="flex shrink-0 flex-col items-center pb-2">
        {appSlots > 0 ? (
          <div data-rail-web-apps className="flex flex-col items-center">
            <Separator />
            <div className="flex flex-col items-center gap-1">
              {visibleApps.length > 0 ? (
                <RailGroup
                  keys={visibleApps.map((app) => app.key)}
                  editable={web.canEdit}
                  onMove={web.move}
                >
                  {visibleApps.map((app) => (
                    <SortableRailItem key={app.key} id={app.key}>
                      <WebAppButton
                        owner={owner}
                        web={web}
                        app={app}
                        account={accountOf(app)}
                        available={webAvailable}
                      />
                    </SortableRailItem>
                  ))}
                </RailGroup>
              ) : null}
              {visibleMeetings === null ? null : (
                <RailButton
                  label={visibleMeetings.label}
                  onClick={visibleMeetings.onSelect}
                  onContextMenu={visibleMeetings.onContextMenu}
                >
                  {visibleMeetings.icon}
                </RailButton>
              )}
            </div>
          </div>
        ) : null}
        <Separator />
        <div className="flex flex-col items-center gap-1">
          <RailButton
            label="Right panel"
            shortcut={controls.rightPanelShortcutLabel}
            note={controls.rightPanelAvailable ? undefined : "Unavailable in this thread"}
            pressed={controls.rightPanelOpen}
            showing={controls.rightPanelOpen}
            dimmed={!controls.rightPanelAvailable}
            onClick={controls.onToggleRightPanel}
          >
            <PanelRightIcon className="size-4" />
          </RailButton>
          <RailButton
            label="Terminal drawer"
            shortcut={controls.terminalShortcutLabel}
            note={controls.terminalAvailable ? undefined : "Unavailable in this thread"}
            pressed={controls.terminalOpen}
            showing={controls.terminalOpen}
            dimmed={!controls.terminalAvailable}
            onClick={controls.onToggleTerminal}
          >
            <PanelBottomIcon className="size-4" />
          </RailButton>
        </div>
        <Separator />
        <div className="flex flex-col items-center gap-1">
          {overflowRows.length === 0 ? null : (
            <div data-rail-overflow className="flex">
              <RailOverflowPopover rows={overflowRows} />
            </div>
          )}
          <RailPinPopover
            config={config}
            canEdit={canEdit}
            onChange={(next) => void save(next)}
            owner={owner}
            web={web}
            meetings={meetings}
          >
            <PlusIcon className="size-4" />
          </RailPinPopover>
        </div>
      </div>
    </nav>
  );
}
