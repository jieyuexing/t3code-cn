import {
  scopeThreadRef,
  scopedProjectKey,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import { absoluteFilePathMatches, resolveMarkdownFileLink } from "@t3tools/shared/markdownLinks";
import { parseMarkdownWithMath } from "@t3tools/shared/markdownMath";
import { isWorkspaceImagePreviewPath } from "@t3tools/shared/mediaPreview";
import { fileDisplayName, isNetworkPath, isWindowsDrivePath } from "@t3tools/shared/path";
import { htmlRenderFromToolItem, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  type ChatAttachment,
  type ChatFileAttachment,
  type ChatImageAttachment,
  isFileAttachment,
  isImageAttachment,
} from "~/types";

export type MediaItem = {
  readonly id: string;
  readonly threadRef: ScopedThreadRef;
  readonly threadTitle: string;
  readonly createdAt: string;
  readonly cwd: string;
  readonly kind: "image" | "html";
  readonly name: string;
  readonly path?: string;
  readonly attachment?: ChatImageAttachment | ChatFileAttachment;
  readonly htmlRender?: HtmlRenderReference;
};

const THREAD_LIMIT = 24;
const THREAD_CONCURRENCY = 4;
const MEDIA_LIMIT = 240;

export type MediaEnvironmentAccess = {
  readonly canReadPaths: boolean;
  readonly homeDirectory: string | undefined;
  readonly windowsDrivePaths?: boolean | undefined;
};

type MediaThread = MediaEnvironmentAccess & {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
};

type ThreadShell = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "projectId" | "updatedAt" | "deletedAt"
>;
type Project = Pick<EnvironmentProject, "environmentId" | "id" | "workspaceRoot">;
type ThreadMediaProjection = Pick<OrchestrationV2ThreadProjection, "messages" | "turnItems"> & {
  readonly thread: Pick<
    OrchestrationV2ThreadProjection["thread"],
    "id" | "projectId" | "title" | "worktreePath" | "deletedAt"
  >;
};

export function selectMediaThreads(
  threads: readonly ThreadShell[],
  projects: readonly Project[],
  accessByEnvironment: ReadonlyMap<EnvironmentId, MediaEnvironmentAccess>,
): readonly MediaThread[] {
  const projectRoots = new Map(
    projects.map((project) => [
      scopedProjectKey({ environmentId: project.environmentId, projectId: project.id }),
      project.workspaceRoot,
    ]),
  );
  const selected = new Map<string, MediaThread>();
  for (const thread of [...threads].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    if (thread.deletedAt !== null) continue;
    const access = accessByEnvironment.get(thread.environmentId);
    const workspaceRoot = projectRoots.get(scopedProjectKey(thread));
    if (access === undefined || workspaceRoot === undefined) continue;

    const threadRef = scopeThreadRef(thread.environmentId, thread.id);
    const key = scopedThreadKey(threadRef);
    if (selected.has(key)) continue;
    selected.set(key, { ...access, threadRef, projectId: thread.projectId, workspaceRoot });
    if (selected.size === THREAD_LIMIT) break;
  }
  return [...selected.values()];
}

export function sameMediaThreads(previous: readonly MediaThread[], next: readonly MediaThread[]) {
  if (previous.length !== next.length) return false;
  const previousByRef = new Map(
    previous.map((thread) => [scopedThreadKey(thread.threadRef), thread]),
  );
  return next.every((thread) => {
    const prior = previousByRef.get(scopedThreadKey(thread.threadRef));
    return (
      prior !== undefined &&
      prior.projectId === thread.projectId &&
      prior.workspaceRoot === thread.workspaceRoot &&
      prior.canReadPaths === thread.canReadPaths &&
      prior.homeDirectory === thread.homeDirectory &&
      prior.windowsDrivePaths === thread.windowsDrivePaths
    );
  });
}

function markdownDestinations(
  text: string,
  windowsDrivePaths: boolean | undefined,
): readonly string[] {
  if (!text.includes("]") && !text.includes("/") && !text.includes("\\")) return [];
  const tree = parseMarkdownWithMath(maskMarkdownFrontmatter(text));
  const definitions = new Map<string, string>();
  const destinations: Array<{ url: string } | { identifier: string }> = [];
  const visit = (node: typeof tree | (typeof tree.children)[number], inLink = false) => {
    switch (node.type) {
      case "definition":
        if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
        break;
      case "image":
      case "link":
        destinations.push(node);
        break;
      case "imageReference":
      case "linkReference":
        destinations.push(node);
        break;
      case "text":
        if (!inLink) {
          for (const { path } of absoluteFilePathMatches(node.value, windowsDrivePaths)) {
            // 裸路径里的 % 属于文件名，解析链接时只解码这里加的 %25。
            destinations.push({ url: path.replaceAll("%", "%25") });
          }
        }
        break;
    }
    if ("children" in node) {
      const insideLink = inLink || node.type === "link" || node.type === "linkReference";
      node.children.forEach((child) => visit(child, insideLink));
    }
  };
  visit(tree);
  return destinations.flatMap((destination) => {
    const href = "url" in destination ? destination.url : definitions.get(destination.identifier);
    return href ? [href] : [];
  });
}

function collectThreadMedia(target: MediaThread, projection: ThreadMediaProjection): MediaItem[] {
  const { threadRef, workspaceRoot, canReadPaths, homeDirectory, windowsDrivePaths } = target;
  const { thread } = projection;
  if (
    thread.id !== threadRef.threadId ||
    thread.projectId !== target.projectId ||
    thread.deletedAt !== null
  )
    return [];

  const cwd = thread.worktreePath ?? workspaceRoot;
  const common = { threadRef, threadTitle: thread.title, cwd };
  const items: MediaItem[] = [];
  const mediaId = (source: "attachment" | "path", value: string) =>
    JSON.stringify([threadRef.environmentId, threadRef.threadId, source, value]);
  const addAttachments = (attachments: readonly ChatAttachment[], createdAt: string) => {
    for (const attachment of attachments) {
      const image = isImageAttachment(attachment);
      if (!image && !isFileAttachment(attachment)) continue;
      const kind = image ? "image" : filePreviewKind(attachment);
      if (kind === "image" || kind === "html") {
        items.push({
          ...common,
          id: mediaId("attachment", attachment.id),
          createdAt,
          kind,
          name: attachment.name,
          attachment,
        });
      }
    }
  };

  const addMarkdownPaths = (text: string, createdAt: string) => {
    if (!canReadPaths) return;
    for (const href of markdownDestinations(text, windowsDrivePaths)) {
      const path = resolveMarkdownFileLink(href, cwd, cwd, homeDirectory)?.position.path;
      if (
        path === undefined ||
        isNetworkPath(path) ||
        /[\u0000-\u001f]/u.test(path) ||
        (windowsDrivePaths === false && isWindowsDrivePath(path))
      )
        continue;
      const kind = isWorkspaceImagePreviewPath(path)
        ? "image"
        : /\.html?$/i.test(path)
          ? "html"
          : null;
      if (kind === null) continue;
      items.push({
        ...common,
        id: mediaId("path", path),
        createdAt,
        kind,
        name: fileDisplayName(path),
        path,
      });
    }
  };

  for (const message of projection.messages) {
    if (message.threadId !== thread.id) continue;
    const createdAt = DateTime.formatIso(message.createdAt);
    addAttachments(message.attachments, createdAt);
    if (message.role === "assistant" && !message.streaming)
      addMarkdownPaths(message.text, createdAt);
  }

  for (const item of projection.turnItems) {
    if (item.threadId !== thread.id) continue;
    if (item.type === "user_input_request" && item.questionAnswer) {
      const createdAt = DateTime.formatIso(item.completedAt ?? item.updatedAt);
      for (const attachments of Object.values(item.questionAnswer.attachmentsByQuestionId)) {
        addAttachments(attachments, createdAt);
      }
    }
    if (item.type !== "dynamic_tool" || item.status !== "completed") continue;
    const createdAt = DateTime.formatIso(item.completedAt ?? item.updatedAt);
    const htmlRender = htmlRenderFromToolItem(item);
    if (htmlRender !== undefined) {
      items.push({
        ...common,
        id: mediaId("attachment", htmlRender.attachmentId),
        createdAt,
        kind: "html",
        name: htmlRender.title,
        htmlRender,
      });
    } else if (canReadPaths) {
      const sentMessage = sentMessageFromToolItem(item);
      if (sentMessage !== undefined) addMarkdownPaths(sentMessage, createdAt);
    }
  }
  return items;
}

export function loadMediaThreads<E, R>(
  threads: readonly MediaThread[],
  load: (target: MediaThread) => Effect.Effect<ThreadMediaProjection | null, E, R>,
) {
  return Effect.forEach(
    threads,
    (thread) =>
      load(thread).pipe(
        Effect.flatMap((projection) =>
          Effect.try({
            try: () => (projection === null ? [] : collectThreadMedia(thread, projection)),
            catch: () => "unreadable snapshot" as const,
          }),
        ),
        Effect.orElseSucceed(() => null),
      ),
    { concurrency: THREAD_CONCURRENCY },
  ).pipe(
    Effect.map((results) => {
      const unique = new Map<string, MediaItem>();
      // 同一附件同时出现为普通文件和渲染结果时，优先保留渲染引用。
      for (const item of results.flatMap((items) => items ?? [])) {
        const prior = unique.get(item.id);
        if (prior?.htmlRender && !item.htmlRender) continue;
        if (
          prior === undefined ||
          (item.htmlRender && !prior.htmlRender) ||
          item.createdAt > prior.createdAt
        ) {
          unique.set(item.id, item);
        }
      }
      return {
        items: [...unique.values()]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, MEDIA_LIMIT),
        failed: results.some((result) => result === null),
      };
    }),
  );
}
