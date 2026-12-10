/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import type { EnvironmentId } from "@t3tools/contracts";
import * as Speech from "expo-speech";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Sheet } from "../../components/ui/Sheet";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { hubJson } from "./browserHub.cn";
import {
  composeView,
  explainView,
  lookupView,
  markdownBlocks,
  parseStudyOutcome,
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

async function study(
  environmentId: EnvironmentId | null,
  command: "lookup" | "explain" | "vocab" | "compose",
  body: Record<string, unknown>,
): Promise<StudyOutcome | null> {
  const timeoutMs =
    command === "lookup" || command === "vocab" ? LOOKUP_TIMEOUT_MS : MODEL_TIMEOUT_MS;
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

type Loaded = { readonly key: StudyRequest; readonly outcome: StudyOutcome | null };

export function StudySheet(props: {
  readonly request: StudyRequest;
  readonly environmentId: EnvironmentId | null;
  readonly onDismiss: () => void;
}) {
  const { request, environmentId } = props;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [explained, setExplained] = useState<StudyOutcome | null | "loading" | undefined>();
  const [saved, setSaved] = useState<ReadonlyMap<string, string>>(new Map());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the paired computer's haken once per opened request
  useEffect(() => {
    let active = true;
    const body = {
      text: request.text,
      pageUrl: request.pageUrl,
      pageTitle: request.pageTitle,
      ...(request.context ? { context: request.context } : {}),
    };
    void study(environmentId, request.mode, body).then((outcome) => {
      if (active) setLoaded({ key: request, outcome });
    });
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
    setSaved((prev) => new Map(prev).set(key, "保存中…"));
    const outcome = await study(environmentId, "vocab", {
      word,
      translation,
      pageUrl: request.pageUrl,
      ...(note ? { note } : {}),
    });
    const text =
      outcome?.status === "ok"
        ? "已加入生词本"
        : outcome === null
          ? "连不上电脑，没存上"
          : outcome.status === "error"
            ? `没存上：${outcome.message || outcome.code}`
            : "这个页面不存生词";
    setSaved((prev) => new Map(prev).set(key, text));
  };

  const outcome = loaded?.key === request ? loaded : null;
  const title = request.mode === "lookup" ? "查词翻译" : "中转英 / 改地道";

  return (
    <Sheet title={title} onClose={props.onDismiss}>
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32, gap: 12 }}
      >
        <Text numberOfLines={3} className="text-sm text-muted-foreground">
          {request.text}
        </Text>
        {outcome === null ? (
          <Text className="text-sm text-muted-foreground">
            {request.mode === "lookup" ? "查询中…" : "生成中，模型可能要十几秒…"}
          </Text>
        ) : request.mode === "lookup" ? (
          (() => {
            const view = lookupView(outcome.outcome);
            if ("notice" in view)
              return <Text className="text-sm text-foreground">{view.notice}</Text>;
            const { card } = view;
            const vocabState = saved.get("word");
            return (
              <View className="gap-2.5">
                <Text className="text-lg font-semibold text-foreground">{card.text}</Text>
                {card.phonetics ? (
                  <Text className="text-sm text-muted-foreground">{card.phonetics}</Text>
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
                  {card.translation ?? card.translationNotice}
                </Text>
                <View className="flex-row flex-wrap gap-2">
                  <SmallButton
                    label="朗读"
                    onPress={() => {
                      void Speech.stop();
                      Speech.speak(card.text, { language: "en-US" });
                    }}
                  />
                  <SmallButton
                    label="讲解"
                    onPress={() => {
                      setExplained("loading");
                      void study(environmentId, "explain", {
                        text: card.text,
                        ...(request.context ? { context: request.context } : {}),
                      }).then(setExplained);
                    }}
                  />
                  <SmallButton
                    label={vocabState ?? "加入生词本"}
                    onPress={() => void saveVocab("word", card.text, card.translation)}
                  />
                </View>
                {explained === undefined ? null : explained === "loading" ? (
                  <Text className="text-sm text-muted-foreground">讲解生成中，可能要十几秒…</Text>
                ) : (
                  (() => {
                    const explanation = explainView(explained);
                    if ("notice" in explanation)
                      return <Text className="text-sm text-foreground">{explanation.notice}</Text>;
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
        ) : (
          (() => {
            const view = composeView(outcome.outcome);
            if ("notice" in view)
              return <Text className="text-sm text-foreground">{view.notice}</Text>;
            const { result } = view;
            return (
              <View className="gap-3">
                {result.options.map((option) => (
                  <View key={option.text} className="gap-1.5 rounded-xl border border-border p-3">
                    <Text className="text-xs text-muted-foreground">{option.toneLabel}</Text>
                    <Text selectable className="text-sm text-foreground">
                      {option.text}
                    </Text>
                    {option.note ? (
                      <Text className="text-xs text-muted-foreground">{option.note}</Text>
                    ) : null}
                    <View className="flex-row gap-2">
                      <SmallButton
                        label="复制"
                        onPress={() => void tryCopyTextWithHaptic(option.text)}
                      />
                      <SmallButton
                        label="朗读"
                        onPress={() => {
                          void Speech.stop();
                          Speech.speak(option.text, { language: "en-US" });
                        }}
                      />
                    </View>
                  </View>
                ))}
                {result.changes.length > 0 ? (
                  <Text className="text-xs font-semibold text-muted-foreground">改动点</Text>
                ) : null}
                {result.changes.map((change) => (
                  <Text key={`${change.from}→${change.to}`} className="text-sm text-foreground">
                    {change.from} → {change.to}
                    {change.why ? `：${change.why}` : ""}
                  </Text>
                ))}
                {result.expressions.length > 0 ? (
                  <Text className="text-xs font-semibold text-muted-foreground">地道表达</Text>
                ) : null}
                {result.expressions.map((expression) => (
                  <View key={expression.en} className="flex-row items-center gap-2">
                    <Text className="min-w-0 flex-1 text-sm text-foreground">
                      {expression.en}
                      {expression.zh ? `　${expression.zh}` : ""}
                    </Text>
                    <SmallButton
                      label={saved.get(expression.en) ?? "存表达"}
                      onPress={() =>
                        void saveVocab(expression.en, expression.en, expression.zh, expression.note)
                      }
                    />
                  </View>
                ))}
              </View>
            );
          })()
        )}
      </ScrollView>
    </Sheet>
  );
}
