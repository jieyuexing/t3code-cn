import { useNavigate } from "@tanstack/react-router";
import {
  HAKEN_TRANSLATE_MAX_COMPOSE_CHARS,
  HAKEN_TRANSLATE_MAX_CONTEXT_CHARS,
  HAKEN_TRANSLATE_MAX_LOOKUP_CHARS,
  type DesktopHakenBridge,
  type HakenTranslateDirection,
  type HakenTranslateResult,
} from "@t3tools/contracts/hakenDesktop.cn";
import { CheckIcon, CopyIcon } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";

import type { HakenDesktopCopy } from "./copy.cn";
import { createRequestGate } from "./hakenDesktop.logic";

export function HakenTranslateTab(props: {
  readonly bridge: DesktopHakenBridge;
  readonly copy: HakenDesktopCopy;
}) {
  const { bridge, copy } = props;
  const navigate = useNavigate();

  const [direction, setDirection] = useState<HakenTranslateDirection>("zh_to_en");
  const [text, setText] = useState("");
  const [context, setContext] = useState("");
  const [loading, setLoading] = useState(false);
  const [staleWhileBusy, setStaleWhileBusy] = useState(false);
  const [result, setResult] = useState<HakenTranslateResult | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const requestGate = useRef(createRequestGate());
  const inFlightRef = useRef(false);

  const maxChars =
    direction === "zh_to_en" ? HAKEN_TRANSLATE_MAX_COMPOSE_CHARS : HAKEN_TRANSLATE_MAX_LOOKUP_CHARS;

  const clearStale = () => {
    requestGate.current.invalidate();
    if (inFlightRef.current) setStaleWhileBusy(true);
    setResult(null);
    setLocalError(null);
    setCopiedKey(null);
  };

  const handleDirectionChange = (next: HakenTranslateDirection) => {
    if (next === direction) return;
    clearStale();
    setDirection(next);
  };

  const handleTextChange = (next: string) => {
    clearStale();
    setText(next);
  };

  const handleContextChange = (next: string) => {
    clearStale();
    setContext(next);
  };

  const handleCopy = async (key: string, value: string) => {
    try {
      setLocalError(null);
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
    } catch {
      setLocalError(copy.copyFailed);
      setCopiedKey(null);
    }
  };

  const translatedText =
    result?.ok && result.result.direction === "en_to_zh" ? result.result.translation : null;
  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (inFlightRef.current) return;
    const trimmed = text.trim();
    if (trimmed.length === 0) {
      setResult(null);
      setLocalError(copy.translateEmpty);
      return;
    }
    if (trimmed.length > maxChars) {
      setResult(null);
      setLocalError(copy.translateTooLong(maxChars));
      return;
    }

    const token = requestGate.current.next();
    inFlightRef.current = true;
    setLoading(true);
    setStaleWhileBusy(false);
    setResult(null);
    setLocalError(null);
    setCopiedKey(null);

    const trimmedContext = context.trim();
    const response = await bridge
      .translate({
        direction,
        text: trimmed,
        ...(direction === "zh_to_en" && trimmedContext.length > 0
          ? { context: trimmedContext }
          : {}),
      })
      .catch(() => null);
    inFlightRef.current = false;
    setLoading(false);
    setStaleWhileBusy(false);
    if (!requestGate.current.isCurrent(token)) return;
    if (response === null) {
      setResult({
        ok: false,
        code: "command_failed",
        message: copy.translateErrors.command_failed,
      });
      return;
    }
    setResult(response);
  };

  return (
    <div className="space-y-4">
      <SettingsSection title={copy.tabTranslation}>
        <form onSubmit={(event) => void handleSubmit(event)} className="space-y-3 p-4">
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label={copy.directionLabel}
          >
            {(["zh_to_en", "en_to_zh"] as const).map((item) => (
              <Button
                key={item}
                type="button"
                size="sm"
                variant={direction === item ? "default" : "outline"}
                aria-pressed={direction === item}
                onClick={() => handleDirectionChange(item)}
              >
                {item === "zh_to_en" ? copy.directionZhToEn : copy.directionEnToZh}
              </Button>
            ))}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="haken-translate-input" className="text-xs font-medium">
              {copy.translateInputLabel}
            </label>
            <Textarea
              id="haken-translate-input"
              value={text}
              onChange={(event) => handleTextChange(event.target.value)}
              placeholder={
                direction === "zh_to_en" ? copy.translateZhPlaceholder : copy.translateEnPlaceholder
              }
              maxLength={maxChars}
              rows={3}
            />
          </div>

          {direction === "zh_to_en" ? (
            <div className="space-y-1.5">
              <label htmlFor="haken-translate-context" className="text-xs font-medium">
                {copy.translateContextLabel}
              </label>
              <Input
                id="haken-translate-context"
                value={context}
                onChange={(event) => handleContextChange(event.target.value)}
                placeholder={copy.translateContextPlaceholder}
                maxLength={HAKEN_TRANSLATE_MAX_CONTEXT_CHARS}
              />
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" type="submit" disabled={loading}>
              {loading ? copy.translating : copy.translateSubmit}
            </Button>
            {staleWhileBusy ? (
              <span className="text-xs text-muted-foreground" role="status">
                {copy.translateBusyNote}
              </span>
            ) : null}
          </div>

          {localError !== null ? (
            <Alert role="alert">
              <AlertDescription>{localError}</AlertDescription>
            </Alert>
          ) : null}

          {result !== null ? (
            !result.ok ? (
              <Alert role="alert">
                <AlertDescription>{copy.translateErrors[result.code]}</AlertDescription>
              </Alert>
            ) : result.result.direction === "zh_to_en" ? (
              <div className="space-y-3" role="status">
                {result.result.options.map((option) => {
                  const key = `opt-${option.tone}-${option.text}`;
                  return (
                    <div
                      key={key}
                      className="space-y-1.5 rounded-md border border-border bg-muted/40 p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <Badge variant="outline">{copy.tones[option.tone]}</Badge>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => void handleCopy(key, option.text)}
                        >
                          {copiedKey === key ? (
                            <CheckIcon className="me-1 size-3.5" />
                          ) : (
                            <CopyIcon className="me-1 size-3.5" />
                          )}
                          {copiedKey === key ? copy.copied : copy.copy}
                        </Button>
                      </div>
                      <p className="whitespace-pre-wrap break-words text-sm font-medium">
                        {option.text}
                      </p>
                      {option.noteZh ? (
                        <p className="text-xs text-muted-foreground">{option.noteZh}</p>
                      ) : null}
                    </div>
                  );
                })}
                {result.result.expressions.length > 0 ? (
                  <div className="space-y-1.5 border-t border-border pt-2">
                    <h4 className="text-xs font-medium text-muted-foreground">
                      {copy.expressionsHeading}
                    </h4>
                    <ul className="space-y-1">
                      {result.result.expressions.map((expr) => {
                        const key = `expr-${expr.en}-${expr.zh}`;
                        return (
                          <li
                            key={key}
                            className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-1.5 text-sm"
                          >
                            <span className="min-w-0 break-words">
                              <span className="font-medium">{expr.en}</span>
                              <span className="ms-2 text-xs text-muted-foreground">{expr.zh}</span>
                            </span>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => void handleCopy(key, expr.en)}
                            >
                              {copiedKey === key ? copy.copied : copy.copy}
                            </Button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : (
              <div
                className="space-y-3 rounded-md border border-border bg-muted/40 p-3"
                role="status"
              >
                {translatedText !== null ? (
                  <div className="flex items-start justify-between gap-2">
                    <p className="whitespace-pre-wrap break-words text-sm font-medium">
                      {result.result.translation}
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => void handleCopy("lookup-main", translatedText)}
                    >
                      {copiedKey === "lookup-main" ? (
                        <CheckIcon className="me-1 size-3.5" />
                      ) : (
                        <CopyIcon className="me-1 size-3.5" />
                      )}
                      {copiedKey === "lookup-main" ? copy.copied : copy.copy}
                    </Button>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">{copy.machineTranslationMissing}</p>
                )}

                {result.result.phonetics.length > 0 ? (
                  <div className="space-y-1">
                    <h4 className="text-xs font-medium text-muted-foreground">
                      {copy.phoneticsHeading}
                    </h4>
                    <div className="flex flex-wrap gap-2">
                      {result.result.phonetics.map((item) => (
                        <Badge key={`${item.accent}-${item.ipa}`} variant="secondary">
                          {item.accent !== "unknown" ? `${item.accent.toUpperCase()} ` : ""}
                          {item.ipa}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ) : null}

                {result.result.senses.length > 0 ? (
                  <div className="space-y-1">
                    <h4 className="text-xs font-medium text-muted-foreground">
                      {copy.sensesHeading}
                    </h4>
                    <ul className="space-y-1 text-sm">
                      {result.result.senses.map((sense) => (
                        <li key={JSON.stringify(sense)} className="break-words">
                          {sense.pos ? (
                            <span className="me-1.5 text-xs text-muted-foreground">
                              {sense.pos}
                            </span>
                          ) : null}
                          {sense.glossZh ? <span>{sense.glossZh}</span> : null}
                          {sense.glossEn ? (
                            <span className="ms-1.5 text-xs text-muted-foreground">
                              {sense.glossEn}
                            </span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {result.result.translation === null && result.result.dictionaryExcerpt !== null ? (
                  <div className="space-y-1">
                    <h4 className="text-xs font-medium text-muted-foreground">
                      {copy.dictionaryExcerptHeading}
                    </h4>
                    <p className="whitespace-pre-wrap break-words text-sm">
                      {result.result.dictionaryExcerpt}
                    </p>
                  </div>
                ) : null}
              </div>
            )
          ) : null}
        </form>
      </SettingsSection>

      <SettingsSection title={copy.browserStudyLinkLabel} hideTitle>
        <SettingsRow
          title={copy.browserStudyLinkLabel}
          control={
            <Button
              size="sm"
              variant="outline"
              onClick={() => void navigate({ to: "/settings/browser" })}
            >
              {copy.openBrowserSettings}
            </Button>
          }
        />
      </SettingsSection>
    </div>
  );
}
