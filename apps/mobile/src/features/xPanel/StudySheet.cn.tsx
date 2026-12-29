import { msg, T, useGT, useMessages, type Msg } from "gt-react-native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Speech from "expo-speech";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Sheet } from "../../components/ui/Sheet";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { hubJson } from "./browserHub.cn";
import {
  composeScreen,
  explainView,
  isMainlyChinese,
  lookupView,
  markdownBlocks,
  parseStudyOutcome,
  quickCompose,
  resolveStudyNotice,
  type ComposeResult,
  type StudyOutcome,
} from "./studyLogic.cn";

export interface StudyRequest {
  readonly mode: "lookup" | "compose";
  readonly text: string;
  readonly context: string | undefined;
  readonly pageUrl: string;
  readonly pageTitle: string;
}

const LOOKUP_TIMEOUT_MS = 15_000;
const MODEL_TIMEOUT_MS = 100_000;
const QUICK_TIMEOUT_MS = 6_000;

async function study(
  environmentId: EnvironmentId | null,
  command: "lookup" | "explain" | "vocab" | "compose" | "compose-quick",
  body: Record<string, unknown>,
): Promise<StudyOutcome | null> {
  const timeoutMs =
    command === "compose-quick"
      ? QUICK_TIMEOUT_MS
      : command === "lookup" || command === "vocab"
        ? LOOKUP_TIMEOUT_MS
        : MODEL_TIMEOUT_MS;
  return parseStudyOutcome(
    await hubJson(environmentId, `/browser/study/${command}`, { method: "POST", body, timeoutMs }),
  );
}

function SmallButton(props: { readonly label: string; readonly onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      className="h-8 items-center justify-center rounded-lg border border-border px-3 active:opacity-75"
    >
      <Text className="text-xs font-medium text-foreground">{props.label}</Text>
    </Pressable>
  );
}

// 结果记下它属于哪次请求和哪个环境，换选区或换环境后旧结果不会串进来。
type Keyed<T> = {
  readonly request: StudyRequest;
  readonly environmentId: EnvironmentId | null;
  readonly value: T;
};

export const STUDY_MODE_LABELS = {
  lookup: msg({ context: "browser selection toolbar" })`Look up`,
  compose: msg({ context: "browser selection toolbar" })`To English`,
};

export function StudySheet(props: {
  readonly request: StudyRequest;
  readonly environmentId: EnvironmentId | null;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { request, environmentId } = props;
  const [loaded, setLoaded] = useState<Keyed<StudyOutcome | null> | null>(null);
  const [quick, setQuick] = useState<Keyed<ComposeResult | null> | null>(null);
  const [explained, setExplained] = useState<StudyOutcome | null | "loading" | undefined>();
  const [saved, setSaved] = useState<ReadonlyMap<string, string | Msg>>(new Map());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the paired computer's haken once per opened request
  useEffect(() => {
    let active = true;
    const body = {
      text: request.text,
      pageUrl: request.pageUrl,
      pageTitle: request.pageTitle,
      ...(request.context ? { context: request.context } : {}),
    };
    let fullShown = false;
    void study(environmentId, request.mode, body).then((value) => {
      fullShown = request.mode === "compose" && composeScreen(value, null).result !== null;
      if (active) setLoaded({ request, environmentId, value });
    });
    // 本机直译只管中转英，不带语境，与完整版并行，谁也不等谁；完整版成功后才到的直译不再插入，免得首项跳动。
    if (request.mode === "compose" && isMainlyChinese(request.text)) {
      void study(environmentId, "compose-quick", {
        text: request.text,
        pageUrl: request.pageUrl,
        pageTitle: request.pageTitle,
      }).then((outcome) => {
        if (active && !fullShown)
          setQuick({ request, environmentId, value: quickCompose(outcome) });
      });
    }
    return () => {
      active = false;
    };
  }, [environmentId, request]);

  const saveVocab = async (
    key: string,
    word: string,
    translation: string | null,
    note?: string,
  ) => {
    setSaved((prev) => new Map(prev).set(key, msg({ context: "saving vocabulary" })`Saving…`));
    const outcome = await study(environmentId, "vocab", {
      word,
      translation,
      pageUrl: request.pageUrl,
      ...(note ? { note } : {}),
    });
    const text =
      outcome?.status === "ok"
        ? msg("Added to vocabulary")
        : outcome === null
          ? msg("Can’t reach the computer. Nothing was saved.")
          : outcome.status === "error"
            ? msg`Couldn’t save: ${{ reason: outcome.message || outcome.code }}`
            : msg("Vocabulary can’t be saved from this page");
    setSaved((prev) => new Map(prev).set(key, text));
  };

  const belongs = (entry: Keyed<unknown> | null) =>
    entry?.request === request && entry.environmentId === environmentId;
  const outcome = loaded !== null && belongs(loaded) ? loaded.value : undefined;
  const quickResult = quick !== null && belongs(quick) ? quick.value : null;
  const title = m(STUDY_MODE_LABELS[request.mode]);

  return (
    <Sheet title={title} onClose={props.onDismiss}>
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32, gap: 12 }}
      >
        <Text numberOfLines={3} className="text-sm text-foreground-muted">
          {request.text}
        </Text>
        {request.mode === "compose" ? (
          (() => {
            const screen = composeScreen(outcome, quickResult);
            const { result } = screen;
            const notice = screen.notice === null ? null : resolveStudyNotice(screen.notice, m);
            return (
              <View className="gap-3">
                {result === null ? (
                  <Text className="text-sm text-foreground">
                    {screen.loading ? gt`Generating…` : notice}
                  </Text>
                ) : null}
                {result?.options.map((option) => (
                  <View key={option.text} className="gap-1.5 rounded-xl border border-border p-3">
                    <Text className="text-xs text-foreground-muted">
                      {option.toneLabel ? m(option.toneLabel) : ""}
                    </Text>
                    <Text selectable className="text-sm text-foreground">
                      {option.text}
                    </Text>
                    {option.note ? (
                      <Text className="text-xs text-foreground-muted">{option.note}</Text>
                    ) : null}
                    <View className="flex-row gap-2">
                      <SmallButton
                        label={gt`Copy`}
                        onPress={() => void tryCopyTextWithHaptic(option.text)}
                      />
                      <SmallButton
                        label={gt`Read aloud`}
                        onPress={() => {
                          void Speech.stop();
                          Speech.speak(option.text, { language: "en-US" });
                        }}
                      />
                    </View>
                  </View>
                ))}
                {result !== null && screen.loading ? (
                  <Text className="text-sm text-foreground-muted">
                    <T>Generating more suggestions…</T>
                  </Text>
                ) : null}
                {result !== null && notice !== null ? (
                  <Text className="text-sm text-foreground">{notice}</Text>
                ) : null}
                {result?.changes.length ? (
                  <Text className="text-xs font-semibold text-foreground-muted">
                    <T>Changes</T>
                  </Text>
                ) : null}
                {result?.changes.map((change) => (
                  <Text key={`${change.from}→${change.to}`} className="text-sm text-foreground">
                    {change.from} → {change.to}
                    {change.why ? `：${change.why}` : ""}
                  </Text>
                ))}
                {result?.expressions.length ? (
                  <Text className="text-xs font-semibold text-foreground-muted">
                    <T>Natural expressions</T>
                  </Text>
                ) : null}
                {result?.expressions.map((expression) => (
                  <View key={expression.en} className="flex-row items-center gap-2">
                    <Text className="min-w-0 flex-1 text-sm text-foreground">
                      {expression.en}
                      {expression.zh ? `　${expression.zh}` : ""}
                    </Text>
                    <SmallButton
                      label={m(saved.get(expression.en) ?? msg("Save expression"))}
                      onPress={() =>
                        void saveVocab(expression.en, expression.en, expression.zh, expression.note)
                      }
                    />
                  </View>
                ))}
              </View>
            );
          })()
        ) : outcome === undefined ? (
          <Text className="text-sm text-foreground-muted">
            <T>Looking up…</T>
          </Text>
        ) : (
          (() => {
            const view = lookupView(outcome, m);
            if ("notice" in view)
              return (
                <Text className="text-sm text-foreground">
                  {resolveStudyNotice(view.notice, m)}
                </Text>
              );
            const { card } = view;
            const vocabState = saved.get("word");
            return (
              <View className="gap-2.5">
                <Text className="text-lg font-semibold text-foreground">{card.text}</Text>
                {card.phonetics ? (
                  <Text className="text-sm text-foreground-muted">{card.phonetics}</Text>
                ) : null}
                {card.senses.map((sense, index) => (
                  // oxlint-disable-next-line react/no-array-index-key -- senses come in haken's order and have no ids
                  <Text key={index} className="text-sm text-foreground">
                    {sense.pos ? `${sense.pos}. ` : ""}
                    {sense.zh}
                    {sense.en ? `（${sense.en}）` : ""}
                  </Text>
                ))}
                <Text className="text-base text-foreground">
                  {card.translation ??
                    (card.translationNotice === null
                      ? null
                      : resolveStudyNotice(card.translationNotice, m))}
                </Text>
                <View className="flex-row flex-wrap gap-2">
                  <SmallButton
                    label={gt`Read aloud`}
                    onPress={() => {
                      void Speech.stop();
                      Speech.speak(card.text, { language: "en-US" });
                    }}
                  />
                  <SmallButton
                    label={gt`Explain`}
                    onPress={() => {
                      setExplained("loading");
                      void study(environmentId, "explain", {
                        text: card.text,
                        ...(request.context ? { context: request.context } : {}),
                      }).then(setExplained);
                    }}
                  />
                  <SmallButton
                    label={m(vocabState ?? msg("Add to vocabulary"))}
                    onPress={() => void saveVocab("word", card.text, card.translation)}
                  />
                </View>
                {explained === undefined ? null : explained === "loading" ? (
                  <Text className="text-sm text-foreground-muted">
                    <T>Generating an explanation. This may take a few seconds…</T>
                  </Text>
                ) : (
                  (() => {
                    const explanation = explainView(explained);
                    if ("notice" in explanation)
                      return (
                        <Text className="text-sm text-foreground">
                          {resolveStudyNotice(explanation.notice, m)}
                        </Text>
                      );
                    return markdownBlocks(explanation.markdown).map((block, index) => (
                      <Text
                        // oxlint-disable-next-line react/no-array-index-key -- lines of one fixed explanation
                        key={index}
                        className={
                          block.type === "heading"
                            ? "pt-1 text-sm font-semibold text-foreground"
                            : "text-sm text-foreground"
                        }
                      >
                        {block.type === "item" ? `· ${block.text}` : block.text}
                      </Text>
                    ));
                  })()
                )}
              </View>
            );
          })()
        )}
      </ScrollView>
    </Sheet>
  );
}
