import type { DeviceHubAccess } from "@t3tools/client-runtime/state/deviceHubAccess";

export const FILE_UPLOAD_MAX_BYTES = 100 * 1024 * 1024;
const FILE_UPLOAD_ROUTE_PATH = "/files/upload";

export type FileUploadEntryKind = "file" | "directory";

export function normalizeUploadDirectoryPath(rawPath: string | null | undefined): string {
  if (!rawPath) return "";
  const trimmed = rawPath.trim().replaceAll("\\", "/");
  if (trimmed === "." || trimmed === "/" || trimmed.length === 0) return "";
  return trimmed.replace(/^\/+/, "").replace(/\/+$/, "");
}

function parentDirectoryOf(normalizedPath: string): string {
  const slashIndex = normalizedPath.lastIndexOf("/");
  return slashIndex <= 0 ? "" : normalizedPath.slice(0, slashIndex);
}

function resolveKind(
  normalizedPath: string,
  entryKinds: ReadonlyMap<string, FileUploadEntryKind>,
): FileUploadEntryKind | undefined {
  return (
    entryKinds.get(normalizedPath) ??
    entryKinds.get(`${normalizedPath}/`) ??
    (normalizedPath.endsWith("/") ? entryKinds.get(normalizedPath.slice(0, -1)) : undefined)
  );
}

/**
 * Resolves the target directory inside the workspace for a toolbar upload
 * based on the currently selected file-tree path (or root when nothing is selected).
 */
export function resolveUploadTargetDirectory(input: {
  readonly activePath?: string | null | undefined;
  readonly entryKinds: ReadonlyMap<string, FileUploadEntryKind>;
}): string {
  const normalized = normalizeUploadDirectoryPath(input.activePath);
  if (normalized.length === 0) return "";
  const kind = resolveKind(normalized, input.entryKinds);
  if (kind === "directory" || input.activePath?.trim().endsWith("/")) {
    return normalized;
  }
  return parentDirectoryOf(normalized);
}

/**
 * Resolves the target directory when a user drops files onto a tree row or the panel body.
 */
export function resolveDropTargetDirectory(input: {
  readonly hoveredItemPath?: string | null | undefined;
  readonly fallbackPath?: string | null | undefined;
  readonly entryKinds: ReadonlyMap<string, FileUploadEntryKind>;
}): string {
  if (input.hoveredItemPath !== undefined && input.hoveredItemPath !== null) {
    return resolveUploadTargetDirectory({
      activePath: input.hoveredItemPath,
      entryKinds: input.entryKinds,
    });
  }
  return resolveUploadTargetDirectory({
    activePath: input.fallbackPath,
    entryKinds: input.entryKinds,
  });
}

export function buildFileUploadUrl(
  access: DeviceHubAccess,
  params: {
    readonly cwd: string;
    readonly directoryPath: string;
    readonly fileName: string;
    readonly overwrite: boolean;
  },
): string {
  const search = new URLSearchParams(Object.entries(access.query));
  search.set("cwd", params.cwd);
  if (params.directoryPath.length > 0) {
    search.set("directoryPath", params.directoryPath);
  }
  search.set("fileName", params.fileName);
  if (params.overwrite) {
    search.set("overwrite", "1");
  }
  return `${access.httpBase}${FILE_UPLOAD_ROUTE_PATH}?${search.toString()}`;
}

export function formatUploadDirectoryLabel(directoryPath: string): string {
  const normalized = normalizeUploadDirectoryPath(directoryPath);
  return normalized.length === 0 ? "/" : normalized;
}
