import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  textGeneratorForSelection,
  type EnvironmentId,
  type ServerSettings,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useGT } from "gt-react";
import { LanguagesIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { serverEnvironment } from "~/state/server";

import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { PullRequestCommentBody } from "./PullRequestCommentBody";
import { PullRequestEditButton } from "./PullRequestEditButton";
import {
  computeTranslateCacheKey,
  DEFAULT_PANEL_TARGET_LANG,
  panelTranslateCoordinator,
  type PanelTranslateCoordinator,
  type PanelTranslateOutcome,
  type PanelTranslateResult,
} from "./panelTranslateCache.cn";
import {
  requestPanelTranslation,
  type PanelTranslateRequestInput,
} from "./panelTranslateClient.cn";

export type PanelTranslationStatus = "idle" | "loading" | "translated" | "error";

type TranslationViewState =
  | {
      readonly key: string;
      readonly status: "idle";
    }
  | {
      readonly key: string;
      readonly status: "loading";
      readonly viaCli: boolean;
    }
  | {
      readonly key: string;
      readonly status: "translated";
      readonly result: PanelTranslateResult;
    }
  | {
      readonly key: string;
      readonly status: "error";
      readonly error: string;
    };

export interface UsePanelTranslationOptions {
  readonly environmentId: EnvironmentId;
  readonly projectId?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly body: string;
  readonly targetLang?: string | undefined;
  readonly coordinator?: PanelTranslateCoordinator | undefined;
  readonly transport?:
    | ((
        environmentId: EnvironmentId,
        input: PanelTranslateRequestInput,
        signal: AbortSignal,
      ) => Promise<PanelTranslateOutcome>)
    | undefined;
}

export interface PanelTranslationController {
  readonly status: PanelTranslationStatus;
  readonly canTranslate: boolean;
  readonly willUseCli: boolean;
  readonly translatedTitle: string | undefined;
  readonly translatedBody: string | undefined;
  readonly truncated: boolean;
  readonly error: string | null;
  readonly translate: () => void;
  readonly cancel: () => void;
  readonly showOriginal: () => void;
  readonly toggle: () => void;
  readonly retry: () => void;
  readonly dismissError: () => void;
  readonly reset: () => void;
}

function willTranslationUseCli(settings: ServerSettings, projectId?: string | null): boolean {
  const normalizedProjectId = projectId?.trim() || null;
  const effectiveSettings =
    normalizedProjectId === null
      ? settings
      : resolveProjectSettings(settings, ProjectId.make(normalizedProjectId)).settings;
  const selection = effectiveSettings.textGenerationModelSelection;
  const generator = textGeneratorForSelection(effectiveSettings, selection.instanceId);
  return generator === undefined || !generator.enabled;
}

export function usePanelTranslation({
  environmentId,
  projectId,
  title,
  body,
  targetLang = DEFAULT_PANEL_TARGET_LANG,
  coordinator = panelTranslateCoordinator,
  transport = requestPanelTranslation,
}: UsePanelTranslationOptions): PanelTranslationController {
  const serverSettings =
    useAtomValue(serverEnvironment.settingsValueAtom(environmentId)) ?? DEFAULT_SERVER_SETTINGS;
  const willUseCli = willTranslationUseCli(serverSettings, projectId);
  const canTranslate =
    (typeof title === "string" && title.trim().length > 0) || body.trim().length > 0;
  const contentKey = computeTranslateCacheKey({ targetLang, title, body });

  const [state, setState] = useState<TranslationViewState>({ key: contentKey, status: "idle" });
  const abortRef = useRef<{ readonly key: string; readonly controller: AbortController } | null>(
    null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts any in-flight translation subscription when content changes
  useEffect(() => {
    if (abortRef.current !== null && abortRef.current.key !== contentKey) {
      abortRef.current.controller.abort();
      abortRef.current = null;
    }
  }, [contentKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts any in-flight translation subscription when the component unmounts
  useEffect(() => {
    return () => {
      abortRef.current?.controller.abort();
      abortRef.current = null;
    };
  }, []);

  const activeState: TranslationViewState =
    state.key === contentKey ? state : { key: contentKey, status: "idle" };

  const startTranslation = () => {
    if (!canTranslate) return;
    const cached = coordinator.getCached(contentKey);
    if (cached !== null) {
      setState({ key: contentKey, status: "translated", result: cached });
      return;
    }
    abortRef.current?.controller.abort();
    const controller = new AbortController();
    abortRef.current = { key: contentKey, controller };
    setState({ key: contentKey, status: "loading", viaCli: willUseCli });

    void coordinator
      .request({
        key: contentKey,
        signal: controller.signal,
        execute: (signal) =>
          transport(environmentId, { title, body, targetLang, projectId }, signal),
      })
      .then((outcome) => {
        if (abortRef.current?.controller === controller) {
          abortRef.current = null;
        }
        if (controller.signal.aborted) return;
        if (outcome.ok) {
          setState({ key: contentKey, status: "translated", result: outcome.result });
          return;
        }
        if (outcome.aborted) {
          setState({ key: contentKey, status: "idle" });
          return;
        }
        setState({ key: contentKey, status: "error", error: outcome.message });
      });
  };

  const cancel = () => {
    abortRef.current?.controller.abort();
    abortRef.current = null;
    setState({ key: contentKey, status: "idle" });
  };

  const showOriginal = () => {
    abortRef.current?.controller.abort();
    abortRef.current = null;
    setState({ key: contentKey, status: "idle" });
  };

  const toggle = () => {
    if (activeState.status === "loading") {
      cancel();
      return;
    }
    if (activeState.status === "translated") {
      showOriginal();
      return;
    }
    startTranslation();
  };

  return {
    status: activeState.status,
    canTranslate,
    willUseCli: activeState.status === "loading" ? activeState.viaCli : willUseCli,
    translatedTitle: activeState.status === "translated" ? activeState.result.title : undefined,
    translatedBody: activeState.status === "translated" ? activeState.result.body : undefined,
    truncated: activeState.status === "translated" ? activeState.result.truncated : false,
    error: activeState.status === "error" ? activeState.error : null,
    translate: startTranslation,
    cancel,
    showOriginal,
    toggle,
    retry: startTranslation,
    dismissError: showOriginal,
    reset: showOriginal,
  };
}

export function PanelTranslateButton({
  translation,
}: {
  readonly translation: PanelTranslationController;
}) {
  const gt = useGT();
  if (!translation.canTranslate) return null;

  if (translation.status === "loading") {
    return (
      <Button size="xs" variant="ghost-muted" className="shrink-0" onClick={translation.cancel}>
        <Spinner size="xs" aria-hidden />
        {gt`Cancel`}
      </Button>
    );
  }

  if (translation.status === "translated") {
    return (
      <Button size="xs" variant="secondary" className="shrink-0" onClick={translation.showOriginal}>
        <LanguagesIcon aria-hidden className="size-3" />
        {gt({ context: "button, show original untranslated text" })`Original`}
      </Button>
    );
  }

  return (
    <Button size="xs" variant="ghost-muted" className="shrink-0" onClick={translation.translate}>
      <LanguagesIcon aria-hidden className="size-3" />
      {gt({ context: "verb, translate text" })`Translate`}
    </Button>
  );
}

export function PanelTranslateStatus({
  translation,
  className,
}: {
  readonly translation: PanelTranslationController;
  readonly className?: string | undefined;
}) {
  const gt = useGT();

  if (translation.status === "loading" && translation.willUseCli) {
    return (
      <div
        role="status"
        className={cn(
          "mb-2 flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground",
          className,
        )}
      >
        <span className="min-w-0">
          {gt`No HTTP text generator configured; translating via CLI (slower and uses subscription quota).`}
        </span>
      </div>
    );
  }

  if (translation.status === "translated" && translation.truncated) {
    return (
      <p
        role="status"
        className={cn(
          "mb-2 rounded-md border border-border/60 bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground",
          className,
        )}
      >
        {gt`Content too long; only the first part was translated and the rest remains original.`}
      </p>
    );
  }

  if (translation.status === "error" && translation.error !== null) {
    return (
      <div
        role="alert"
        className={cn(
          "mb-2 flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive",
          className,
        )}
      >
        <span className="min-w-0 flex-1 break-words">{translation.error}</span>
        <Button size="xs" variant="ghost" className="shrink-0" onClick={translation.retry}>
          {gt`Retry`}
        </Button>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          className="shrink-0"
          aria-label={gt`Dismiss translation error`}
          onClick={translation.dismissError}
        >
          <XIcon aria-hidden className="size-3" />
        </Button>
      </div>
    );
  }

  return null;
}

export function translatedTextOrFallback(
  translation: PanelTranslationController | undefined,
  original: string,
  emptyFallback: string,
): string {
  const text = translation?.translatedBody ?? original;
  return text.trim().length > 0 ? text : emptyFallback;
}

export function PanelTranslateActions({
  translation,
  children,
}: {
  readonly translation: PanelTranslationController;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1">
      <PanelTranslateButton translation={translation} />
      {children}
    </div>
  );
}

export function TranslatableCommentBody({
  projectId,
  text,
  className,
  onEdit,
  editLabel,
  ...props
}: Omit<ComponentProps<typeof PullRequestCommentBody>, "className"> & {
  readonly className?: string | undefined;
  readonly projectId: string;
  readonly onEdit?: (() => void) | undefined;
  readonly editLabel?: string | undefined;
}) {
  const translation = usePanelTranslation({
    environmentId: props.environmentId,
    projectId,
    body: text,
  });
  return (
    <div className={cn("space-y-2", className)}>
      <PanelTranslateStatus translation={translation} className="mb-0" />
      <div className="flex items-start gap-1">
        <PullRequestCommentBody
          {...props}
          className="min-w-0 flex-1"
          text={translation.translatedBody ?? text}
        />
        <div className="flex shrink-0 items-center gap-0.5">
          <PanelTranslateButton translation={translation} />
          {onEdit ? (
            <PullRequestEditButton
              aria-label={editLabel ?? ""}
              onClick={() => {
                translation.reset();
                onEdit();
              }}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
