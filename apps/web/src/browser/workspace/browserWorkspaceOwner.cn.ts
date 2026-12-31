import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

// 只作客户端面板与网页宿主的存储键。这个归属从不创建或请求服务端会话。
const workspacePanelId = ThreadId.make("\u0000browser-workspace");

export const browserWorkspaceRef = (environmentId: EnvironmentId) =>
  scopeThreadRef(environmentId, workspacePanelId);

export const isBrowserWorkspaceRef = (ref: ScopedThreadRef | null | undefined): boolean =>
  ref?.threadId === workspacePanelId;

export const isBrowserWorkspacePanelKey = (key: string): boolean =>
  key.endsWith(`:${workspacePanelId}`);
