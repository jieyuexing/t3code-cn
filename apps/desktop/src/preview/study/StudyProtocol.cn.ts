// The web app mirrors these literals in apps/web/src/browser/study/browserStudy.cn.ts; it cannot import from desktop.
/** Guest → hosting <webview> (`sendToHost`): a lookup, explanation or vocabulary request. */
export const STUDY_REQUEST_HOST_CHANNEL = "cn-study:request";
/** Hosting <webview> → guest (`webview.send`): the outcome for one request id. */
export const STUDY_RESPONSE_CHANNEL = "cn-study:response";
/** Hosting <webview> → guest: whether this page may pop the study card. */
export const STUDY_CONFIG_CHANNEL = "cn-study:config";
/** Guest → main (`send`): `{text, accent}` reads aloud, `{stop: true}` stops; the guest is muted while hidden. */
export const STUDY_SPEAK_CHANNEL = "cn-study:speak";

export type StudyOp = "lookup" | "explain" | "vocab";
export type StudyAccent = "uk" | "us";

export interface StudyRequest {
  readonly id: number;
  readonly op: StudyOp;
  readonly text: string;
  readonly context?: string | undefined;
  readonly translation?: string | null | undefined;
}

/** What the server route answers; see apps/server/src/http/browserStudyHttp.cn.ts. */
export type StudyOutcome =
  | { readonly status: "ok"; readonly data: Record<string, unknown> }
  | { readonly status: "error"; readonly code: string; readonly message: string }
  | { readonly status: "skipped"; readonly reason: string };

export interface StudyResponse {
  readonly id: number;
  readonly outcome: StudyOutcome;
}

export const MAX_SPEAK_CHARS = 1000;
