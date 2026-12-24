import {
  type DeviceHubAccess,
  resolveDeviceHubAccess,
} from "@t3tools/client-runtime/state/deviceHubAccess";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { getMessages, msg, type M } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSession } from "~/state/session";

import { buildFileUploadUrl, FILE_UPLOAD_MAX_BYTES } from "./fileUpload.logic.cn";

const UPLOAD_HUB_BASE_PATH = "/api/cn";

const uploadAccessAtom = Atom.family((environmentId: EnvironmentId) =>
  connectionAtomRuntime
    .atom((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(environmentId)),
      );
      if (prepared === null) return Effect.never;
      return resolveDeviceHubAccess({ prepared, hubBasePath: UPLOAD_HUB_BASE_PATH });
    })
    .pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`file-upload-access:${environmentId}`)),
);

function readUploadAccess(
  environmentId: EnvironmentId,
  refresh: boolean,
): Promise<DeviceHubAccess | null> {
  const atom = uploadAccessAtom(environmentId);
  if (refresh) appAtomRegistry.refresh(atom);
  return Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, atom, { suspendOnWaiting: true }).pipe(
      Effect.timeout("10 seconds"),
      Effect.orElseSucceed(() => null),
    ),
  );
}

export type FileUploadOutcome =
  | {
      readonly ok: true;
      readonly relativePath: string;
      readonly sizeBytes: number;
      readonly overwritten: boolean;
    }
  | {
      readonly ok: false;
      readonly conflict: true;
      readonly relativePath: string;
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly conflict: false;
      readonly message: string;
    };

function mapUploadErrorMessage(status: number, serverError: string | null, m: M): string {
  if (status === 401) return m(msg("Session expired. Reconnect and try again."));
  if (status === 403) return m(msg("This session does not have permission to write files here."));
  if (status === 404) {
    return m(msg("This environment's T3 version does not support uploads yet. Update it first."));
  }
  if (status === 413) {
    return m(msg("File is too large to upload (limit is 100 MB)."));
  }
  if (status === 400 || status === 409) {
    return serverError && serverError.trim().length > 0
      ? serverError.trim()
      : m(msg("Invalid upload target."));
  }
  return serverError && serverError.trim().length > 0
    ? serverError.trim()
    : m(msg("Upload failed. Please try again."));
}

export async function uploadWorkspaceFile(input: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly directoryPath: string;
  readonly file: File;
  readonly overwrite: boolean;
  readonly signal?: AbortSignal | undefined;
}): Promise<FileUploadOutcome> {
  const m = await getMessages();
  if (input.file.size > FILE_UPLOAD_MAX_BYTES) {
    return {
      ok: false,
      conflict: false,
      message: m(msg("File is too large to upload (limit is 100 MB).")),
    };
  }

  for (const renew of [false, true]) {
    const access = await readUploadAccess(input.environmentId, renew);
    if (access === null) {
      return {
        ok: false,
        conflict: false,
        message: m(msg("Not connected to the environment yet. Try again shortly.")),
      };
    }

    const url = buildFileUploadUrl(access, {
      cwd: input.cwd,
      directoryPath: input.directoryPath,
      fileName: input.file.name,
      overwrite: input.overwrite,
    });

    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      credentials: access.credentials ? "include" : "same-origin",
      body: input.file,
      ...(input.signal ? { signal: input.signal } : {}),
    }).catch(() => null);

    if (response === null) {
      return {
        ok: false,
        conflict: false,
        message: m(msg("Could not reach the server. Check your connection and try again.")),
      };
    }

    if (response.status === 401 && !renew) {
      continue;
    }

    const payload = (await response.json().catch(() => null)) as {
      readonly ok?: unknown;
      readonly code?: unknown;
      readonly error?: unknown;
      readonly relativePath?: unknown;
      readonly sizeBytes?: unknown;
      readonly overwritten?: unknown;
    } | null;

    if (response.status === 409 && payload?.code === "file_exists") {
      return {
        ok: false,
        conflict: true,
        relativePath:
          typeof payload.relativePath === "string" ? payload.relativePath : input.file.name,
        message:
          typeof payload.error === "string"
            ? payload.error
            : m(msg("A file with that name already exists.")),
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        conflict: false,
        message: mapUploadErrorMessage(
          response.status,
          typeof payload?.error === "string" ? payload.error : null,
          m,
        ),
      };
    }

    return {
      ok: true,
      relativePath:
        typeof payload?.relativePath === "string" ? payload.relativePath : input.file.name,
      sizeBytes: typeof payload?.sizeBytes === "number" ? payload.sizeBytes : input.file.size,
      overwritten: Boolean(payload?.overwritten),
    };
  }

  return {
    ok: false,
    conflict: false,
    message: m(msg("Session expired. Reconnect and try again.")),
  };
}
