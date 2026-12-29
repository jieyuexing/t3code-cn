import { useGT, T } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ChevronRightIcon, FileIcon, FolderIcon, LinkIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";

import { joinSshPath, type SshListing } from "./ssh.logic";
import { listSshDirectory } from "./sshListClient.cn";

type DirState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly listing: SshListing };

const ROOT_KEY = "";
const ROW =
  "flex min-h-7 w-full min-w-0 items-center gap-1.5 rounded-md pe-2 text-start text-sm text-sidebar-muted-foreground";

export function SshFileTree({
  environmentId,
  alias,
}: {
  readonly environmentId: EnvironmentId;
  readonly alias: string;
}) {
  const gt = useGT();
  const [dirs, setDirs] = useState<Readonly<Record<string, DirState>>>({});
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const controller = useRef<AbortController | null>(null);

  const load = useStableCallback((key: string, path: string | undefined) => {
    const signal = controller.current?.signal;
    if (!signal) return;
    setDirs((current) => ({ ...current, [key]: { status: "loading" } }));
    void listSshDirectory(environmentId, alias, path, signal)
      .then((outcome) => {
        if (signal.aborted) return;
        setDirs((current) => ({
          ...current,
          [key]: outcome.ok
            ? { status: "ready", listing: outcome.listing }
            : { status: "error", message: outcome.message },
        }));
      })
      .catch(() => undefined);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the remote home through the local server and aborts it when the host or thread changes
  useEffect(() => {
    const next = new AbortController();
    controller.current = next;
    load(ROOT_KEY, undefined);
    return () => controller.current?.abort();
  }, [load]);

  const refresh = () => {
    controller.current?.abort();
    controller.current = new AbortController();
    setExpanded(new Set());
    setDirs({});
    load(ROOT_KEY, undefined);
  };

  const toggle = (path: string) => {
    const open = expanded.has(path);
    setExpanded((current) => {
      const next = new Set(current);
      if (open) next.delete(path);
      else next.add(path);
      return next;
    });
    if (!open && dirs[path]?.status !== "ready") load(path, path);
  };

  const root = dirs[ROOT_KEY];
  return (
    <div className="flex min-w-0 flex-col" data-testid="ssh-file-tree">
      <div className="flex h-7 items-center gap-1.5 px-2 text-xs text-sidebar-muted-foreground">
        <span className="min-w-0 flex-1 truncate">
          {root?.status === "ready" ? root.listing.path : gt`Files`}
        </span>
        <button
          type="button"
          aria-label={gt`Refresh file tree`}
          className="shrink-0 rounded-sm p-0.5 hover:text-sidebar-foreground"
          onClick={refresh}
        >
          <RefreshCwIcon className="size-3" />
        </button>
      </div>
      {root === undefined || root.status === "loading" ? (
        <StatusRow depth={0}>
          <Spinner size="xs" tone="muted" />
          <span>
            <T>Loading</T>
          </span>
        </StatusRow>
      ) : root.status === "error" ? (
        <>
          <StatusRow depth={0} tone="error">
            <span className="min-w-0 break-words">{root.message}</span>
          </StatusRow>
          <StatusRow depth={0}>
            <span className="min-w-0 break-words">
              <T>
                The file tree uses a separate, read-only SFTP connection. It requires a key or
                agent. On first connect, confirm the fingerprint and sign in in the terminal, then
                retry.
              </T>
            </span>
          </StatusRow>
          <button
            type="button"
            className="mx-2 mt-1 h-7 self-start rounded-md px-2 text-xs text-sidebar-foreground hover:bg-sidebar-row-hover"
            onClick={refresh}
          >
            <T>Retry</T>
          </button>
        </>
      ) : (
        <DirRows
          basePath={root.listing.path}
          depth={0}
          dirKey={ROOT_KEY}
          dirs={dirs}
          expanded={expanded}
          onToggle={toggle}
        />
      )}
    </div>
  );
}

function StatusRow({
  depth,
  tone,
  children,
}: {
  readonly depth: number;
  readonly tone?: "error";
  readonly children: React.ReactNode;
}) {
  return (
    <div
      className={cn(ROW, "text-xs", tone === "error" && "text-destructive-foreground")}
      style={{ paddingInlineStart: 8 + depth * 12 }}
    >
      {children}
    </div>
  );
}

function DirRows({
  dirKey,
  basePath,
  depth,
  dirs,
  expanded,
  onToggle,
}: {
  readonly dirKey: string;
  readonly basePath: string;
  readonly depth: number;
  readonly dirs: Readonly<Record<string, DirState>>;
  readonly expanded: ReadonlySet<string>;
  readonly onToggle: (path: string) => void;
}) {
  const state = dirs[dirKey];
  if (state?.status !== "ready") return null;
  const { entries, truncated } = state.listing;
  return (
    <>
      {entries.length === 0 ? (
        <StatusRow depth={depth}>
          <span>
            <T>Empty directory</T>
          </span>
        </StatusRow>
      ) : null}
      {entries.map((entry) => {
        const path = joinSshPath(basePath, entry.name);
        const isDirectory = entry.kind === "directory";
        const isOpen = isDirectory && expanded.has(path);
        const child = dirs[path];
        return (
          <div key={entry.name} className="flex flex-col">
            <button
              type="button"
              disabled={!isDirectory}
              aria-expanded={isDirectory ? isOpen : undefined}
              className={cn(
                ROW,
                isDirectory
                  ? "hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  : "cursor-default",
              )}
              style={{ paddingInlineStart: 8 + depth * 12 }}
              onClick={isDirectory ? () => onToggle(path) : undefined}
            >
              {isDirectory ? (
                <ChevronRightIcon
                  className={cn("size-3 shrink-0 transition-transform", isOpen && "rotate-90")}
                />
              ) : (
                <span className="size-3 shrink-0" />
              )}
              {isDirectory ? (
                <FolderIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
              ) : entry.kind === "link" ? (
                <LinkIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
              ) : (
                <FileIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
              )}
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
            </button>
            {isOpen && child?.status === "loading" ? (
              <StatusRow depth={depth + 1}>
                <Spinner size="xs" tone="muted" />
                <span>
                  <T>Loading</T>
                </span>
              </StatusRow>
            ) : null}
            {isOpen && child?.status === "error" ? (
              <StatusRow depth={depth + 1} tone="error">
                <span className="min-w-0 break-words">{child.message}</span>
              </StatusRow>
            ) : null}
            {isOpen ? (
              <DirRows
                basePath={path}
                depth={depth + 1}
                dirKey={path}
                dirs={dirs}
                expanded={expanded}
                onToggle={onToggle}
              />
            ) : null}
          </div>
        );
      })}
      {truncated ? (
        <StatusRow depth={depth}>
          <span>
            <T>Showing some entries</T>
          </span>
        </StatusRow>
      ) : null}
    </>
  );
}
