import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, Var, useGT } from "gt-react";
import { UploadIcon } from "lucide-react";
import { type ChangeEvent, type DragEvent, type RefObject, useId, useRef, useState } from "react";

import { useEnvironmentScope } from "~/state/session";
import { Button as UiButton } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  type FileUploadEntryKind,
  formatUploadDirectoryLabel,
  resolveDropTargetDirectory,
  resolveUploadTargetDirectory,
} from "./fileUpload.logic.cn";
import { uploadWorkspaceFile } from "./fileUploadClient.cn";

interface QueuedUploadItem {
  readonly file: File;
  readonly directoryPath: string;
}

interface UploadBatchStats {
  uploaded: number;
  skipped: number;
}

interface UploadConflictState {
  readonly item: QueuedUploadItem;
  readonly relativePath: string;
  readonly remaining: ReadonlyArray<QueuedUploadItem>;
  readonly stats: UploadBatchStats;
  readonly uploadedDirectories: ReadonlyArray<string>;
}

export interface FileBrowserUploadController {
  readonly inputId: string;
  readonly hostFolder: boolean;
  readonly canWriteFiles: boolean;
  readonly enabled: boolean;
  readonly uploading: boolean;
  readonly dropTargetDir: string | null;
  readonly conflict: UploadConflictState | null;
  readonly openPicker: () => void;
  readonly handleInputChange: (event: ChangeEvent<HTMLInputElement>) => void;
  readonly resolveConflict: (overwrite: boolean) => void;
  readonly dragHandlers: {
    readonly onDragEnter: (event: DragEvent<HTMLElement>) => void;
    readonly onDragOver: (event: DragEvent<HTMLElement>) => void;
    readonly onDragLeave: (event: DragEvent<HTMLElement>) => void;
    readonly onDrop: (event: DragEvent<HTMLElement>) => void;
  };
}

function hasOsFileTransfer(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false;
  if (dataTransfer.files && dataTransfer.files.length > 0) return true;
  return Array.from(dataTransfer.types ?? []).includes("Files");
}

function readHoveredItemPath(event: DragEvent<HTMLElement>): string | null {
  for (const node of event.nativeEvent.composedPath()) {
    if (node instanceof HTMLElement) {
      const value = node.getAttribute("data-item-path");
      if (value) return value;
    }
  }
  return null;
}

function extractDroppedFiles(dataTransfer: DataTransfer): {
  readonly files: ReadonlyArray<File>;
  readonly skippedDirectory: boolean;
} {
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  if (items.length > 0) {
    const files: File[] = [];
    let skippedDirectory = false;
    for (const item of items) {
      if (item.kind !== "file") continue;
      const entry =
        typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : undefined;
      if (entry?.isDirectory) {
        skippedDirectory = true;
        continue;
      }
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    return { files, skippedDirectory };
  }
  return {
    files: Array.from(dataTransfer.files ?? []),
    skippedDirectory: false,
  };
}

export function useController(
  target: {
    readonly environmentId: EnvironmentId;
    readonly cwd: string;
    readonly hostFolder?: boolean | undefined;
    readonly entryKinds: ReadonlyMap<string, FileUploadEntryKind>;
    readonly selectedPath: string | null;
  },
  callbacks: {
    readonly activePathRef: RefObject<string | null>;
    readonly load: (directoryPath: string) => Promise<unknown>;
    readonly refreshDirectories: () => void;
  },
): FileBrowserUploadController {
  const gt = useGT();
  const canWriteFiles = useEnvironmentScope(target.environmentId, AuthFilesystemWriteScope);
  const hostFolder = Boolean(target.hostFolder);
  const enabled = !hostFolder && canWriteFiles;
  const getFallbackPath = () => callbacks.activePathRef.current ?? target.selectedPath ?? null;
  const onUploaded = (directories: ReadonlyArray<string>) => {
    callbacks.refreshDirectories();
    for (const directory of directories) {
      if (directory.length > 0) void callbacks.load(directory);
    }
  };
  const inputId = useId();
  const dragDepthRef = useRef(0);
  const [uploading, setUploading] = useState(false);
  const [dropTargetDir, setDropTargetDir] = useState<string | null>(null);
  const [conflict, setConflict] = useState<UploadConflictState | null>(null);

  const finishBatch = (stats: UploadBatchStats, directories: ReadonlyArray<string>) => {
    setUploading(false);
    if (stats.uploaded === 0) return;
    onUploaded(directories);
    const lastDirLabel = formatUploadDirectoryLabel(directories.at(-1) ?? "");
    toastManager.add({
      type: "success",
      title:
        stats.uploaded === 1
          ? gt`Uploaded 1 file to ${lastDirLabel}`
          : gt`Uploaded ${stats.uploaded} files to ${lastDirLabel}`,
    });
  };

  const runQueue = async (
    queue: ReadonlyArray<QueuedUploadItem>,
    forceFirstOverwrite: boolean,
    stats: UploadBatchStats,
    touchedDirectories: ReadonlyArray<string>,
  ) => {
    if (queue.length === 0) {
      finishBatch(stats, touchedDirectories);
      return;
    }

    setUploading(true);
    const dirSet = new Set(touchedDirectories);

    for (let index = 0; index < queue.length; index += 1) {
      const item = queue[index]!;
      const outcome = await uploadWorkspaceFile({
        environmentId: target.environmentId,
        cwd: target.cwd,
        directoryPath: item.directoryPath,
        file: item.file,
        overwrite: index === 0 && forceFirstOverwrite,
      });

      if (!outcome.ok && outcome.conflict) {
        setUploading(false);
        setConflict({
          item,
          relativePath: outcome.relativePath,
          remaining: queue.slice(index + 1),
          stats: { ...stats },
          uploadedDirectories: [...dirSet],
        });
        return;
      }

      if (!outcome.ok) {
        stats.skipped += 1;
        toastManager.add({
          type: "error",
          title: gt`Could not upload ${item.file.name}`,
          description: outcome.message,
        });
        continue;
      }

      stats.uploaded += 1;
      dirSet.add(item.directoryPath);
    }

    finishBatch(stats, [...dirSet]);
  };

  const enqueueFiles = (files: ReadonlyArray<File>, directoryPath: string) => {
    if (!enabled) {
      toastManager.add({
        type: "error",
        title: gt`Upload unavailable`,
        description: gt`This session does not have permission to write files here.`,
      });
      return;
    }
    if (files.length === 0 || uploading || conflict !== null) return;
    const queue = files.map((file) => ({ file, directoryPath }));
    void runQueue(queue, false, { uploaded: 0, skipped: 0 }, []);
  };

  const openPicker = () => {
    if (!enabled || uploading || conflict !== null) return;
    const input = document.getElementById(inputId);
    if (input instanceof HTMLInputElement) {
      input.click();
    }
  };

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = "";
    if (picked.length === 0) return;
    const directoryPath = resolveUploadTargetDirectory({
      activePath: getFallbackPath(),
      entryKinds: target.entryKinds,
    });
    enqueueFiles(picked, directoryPath);
  };

  const resolveConflict = (overwrite: boolean) => {
    if (!conflict) return;
    const current = conflict;
    setConflict(null);
    if (overwrite) {
      void runQueue(
        [current.item, ...current.remaining],
        true,
        { ...current.stats },
        current.uploadedDirectories,
      );
      return;
    }
    const nextStats: UploadBatchStats = {
      uploaded: current.stats.uploaded,
      skipped: current.stats.skipped + 1,
    };
    void runQueue(current.remaining, false, nextStats, current.uploadedDirectories);
  };

  const dragHandlers = {
    onDragEnter: (event: DragEvent<HTMLElement>) => {
      if (!enabled || !hasOsFileTransfer(event.dataTransfer)) return;
      event.preventDefault();
      dragDepthRef.current += 1;
      setDropTargetDir(
        resolveDropTargetDirectory({
          hoveredItemPath: readHoveredItemPath(event),
          fallbackPath: getFallbackPath(),
          entryKinds: target.entryKinds,
        }),
      );
    },
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!enabled || !hasOsFileTransfer(event.dataTransfer)) return;
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "copy";
      }
      const nextDir = resolveDropTargetDirectory({
        hoveredItemPath: readHoveredItemPath(event),
        fallbackPath: getFallbackPath(),
        entryKinds: target.entryKinds,
      });
      if (nextDir !== dropTargetDir) {
        setDropTargetDir(nextDir);
      }
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (!hasOsFileTransfer(event.dataTransfer)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setDropTargetDir(null);
      }
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (!hasOsFileTransfer(event.dataTransfer)) return;
      event.preventDefault();
      dragDepthRef.current = 0;
      const targetDir = resolveDropTargetDirectory({
        hoveredItemPath: readHoveredItemPath(event),
        fallbackPath: getFallbackPath(),
        entryKinds: target.entryKinds,
      });
      setDropTargetDir(null);
      if (!enabled) {
        toastManager.add({
          type: "error",
          title: gt`Upload unavailable`,
          description: gt`This session does not have permission to write files here.`,
        });
        return;
      }
      const { files, skippedDirectory } = extractDroppedFiles(event.dataTransfer);
      if (skippedDirectory && files.length === 0) {
        toastManager.add({
          type: "info",
          title: gt`Folders cannot be dropped directly`,
          description: gt`Select individual files to upload.`,
        });
        return;
      }
      enqueueFiles(files, targetDir);
    },
  };

  return {
    inputId,
    hostFolder,
    canWriteFiles,
    enabled,
    uploading,
    dropTargetDir,
    conflict,
    openPicker,
    handleInputChange,
    resolveConflict,
    dragHandlers,
  };
}

export function Button(props: { readonly controller: FileBrowserUploadController }) {
  const gt = useGT();
  if (props.controller.hostFolder) return null;
  const label = !props.controller.canWriteFiles
    ? gt`Write permission required to upload files`
    : props.controller.uploading
      ? gt`Uploading…`
      : gt`Upload files`;

  return (
    <SharedTooltipTrigger
      render={
        <UiButton
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={gt`Upload files`}
          disabled={!props.controller.canWriteFiles || props.controller.uploading}
          onClick={props.controller.openPicker}
        />
      }
      label={label}
    >
      {props.controller.uploading ? <Spinner size="xs" /> : <UploadIcon className="size-3.5" />}
    </SharedTooltipTrigger>
  );
}

export function Overlays(props: { readonly controller: FileBrowserUploadController }) {
  const gt = useGT();
  if (props.controller.hostFolder) return null;
  const targetLabel =
    props.controller.dropTargetDir === null
      ? "/"
      : formatUploadDirectoryLabel(props.controller.dropTargetDir);

  return (
    <>
      <input
        id={props.controller.inputId}
        type="file"
        multiple
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="file-upload-input"
        onChange={props.controller.handleInputChange}
      />
      {props.controller.dropTargetDir !== null ? (
        <div
          className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center border-2 border-dashed border-primary/70 bg-background/80 p-4 backdrop-blur-xs"
          data-testid="file-upload-drop-overlay"
        >
          <div className="rounded-md border border-border bg-card px-3 py-2 text-center shadow-sm">
            <p className="text-xs font-medium text-foreground">
              <T>
                Drop files to upload to <Var>{targetLabel}</Var>
              </T>
            </p>
          </div>
        </div>
      ) : null}
      <Dialog
        open={props.controller.conflict !== null}
        onOpenChange={(open) => {
          if (!open) props.controller.resolveConflict(false);
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              <T>Overwrite existing file?</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                <Var>{props.controller.conflict?.relativePath ?? ""}</Var> already exists in this
                workspace. Choose whether to replace it.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <p className="text-xs text-muted-foreground">
              {gt`Only this file will be replaced. Remaining queued uploads will continue automatically.`}
            </p>
          </DialogPanel>
          <DialogFooter>
            <UiButton
              type="button"
              variant="outline"
              onClick={() => props.controller.resolveConflict(false)}
            >
              <T>Skip</T>
            </UiButton>
            <UiButton
              type="button"
              variant="destructive"
              onClick={() => props.controller.resolveConflict(true)}
            >
              <T>Overwrite</T>
            </UiButton>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
