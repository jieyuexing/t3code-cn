import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  noteKey,
  toggleTask,
  previewLines,
  createThreadNoteStorage,
  mobileThreadNoteCopy,
} from "@t3tools/client-runtime/thread-notes-cn";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { File, Paths } from "expo-file-system";
import { useMessages } from "gt-react-native";
import { useState } from "react";
import { Keyboard, Pressable, ScrollView, Text, View } from "react-native";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { KeyboardSheetBody } from "../../components/ui/KeyboardSheetBody";
import { Sheet } from "../../components/ui/Sheet";
import { writeFileAtomically } from "../../lib/atomic-file";
import { useThreadNote } from "./threadNoteModel.cn";

async function noteFile(key: string) {
  const digest = await digestStringAsync(CryptoDigestAlgorithm.SHA256, key);
  return new File(Paths.document, `thread-notes-v1-${digest}.txt`);
}

const storage = createThreadNoteStorage({
  read: async (key) => {
    const file = await noteFile(key);
    return file.exists ? file.text() : undefined;
  },
  write: async (key, text) => writeFileAtomically(await noteFile(key), text),
});

export function useThreadNotesMenu(thread: EnvironmentThreadShell | undefined) {
  const title = mobileThreadNoteCopy(useMessages()).title;
  const key = thread ? noteKey(thread.environmentId, thread.id) : null;
  const [openKey, setOpenKey] = useState<string | null>(null);
  if (openKey !== null && openKey !== key) setOpenKey(null);
  const item: AppBarMenuItem | null =
    key === null
      ? null
      : {
          id: "thread-notes",
          title,
          icon: "note.text",
          onPress: () => setOpenKey(key),
        };
  return {
    item,
    sheet:
      openKey !== null && openKey === key ? (
        <ThreadNotesSheet
          key={openKey}
          storageKey={openKey}
          onClose={() => setOpenKey((current) => (current === key ? null : current))}
        />
      ) : null,
  };
}

function ThreadNotesSheet(props: { readonly storageKey: string; readonly onClose: () => void }) {
  const t = mobileThreadNoteCopy(useMessages());
  const { note, save, retry } = useThreadNote(storage, props.storageKey);
  const [preview, setPreview] = useState(false);
  const blocked = note.status === "loading" || note.status === "unreadable";
  const problem = note.status === "unreadable" || note.status === "unsaved";

  return (
    <Sheet title={t.title} fullHeight onClose={props.onClose}>
      <KeyboardSheetBody>
        <View className="min-h-0 flex-1 gap-3">
          <View className="flex-row flex-wrap gap-2">
            <Button
              label={t.edit}
              tone={preview ? "secondary" : "primary"}
              size="compact"
              disabled={blocked}
              onPress={() => setPreview(false)}
            />
            <Button
              label={t.preview}
              tone={preview ? "primary" : "secondary"}
              size="compact"
              disabled={blocked}
              onPress={() => {
                Keyboard.dismiss();
                setPreview(true);
              }}
            />
          </View>
          <AppText className="text-sm text-foreground-muted" accessibilityLiveRegion="polite">
            {note.status === "ready" && note.text === "" ? t.privacy : t[note.status]}
          </AppText>
          {problem ? <Button label={t.retry} tone="text" size="compact" onPress={retry} /> : null}
          {blocked ? null : preview ? (
            <ScrollView className="min-h-0 flex-1" keyboardShouldPersistTaps="handled">
              {note.text === "" ? (
                <AppText className="text-foreground-muted">{t.empty}</AppText>
              ) : null}
              {previewLines(note.text).map(({ offset, item, indent, parts }, index) => {
                // AppText 自带字体和颜色，套在行内会盖掉标题的粗体和已完成待办的灰色。
                const body = parts.map(({ key, text, style }) =>
                  style === "plain" ? (
                    text
                  ) : (
                    <Text key={key} className={style === "bold" ? "font-t3-bold" : "font-mono"}>
                      {text}
                    </Text>
                  ),
                );
                return item.kind === "task" ? (
                  <Pressable
                    key={offset}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: item.checked }}
                    className="min-h-11 flex-row items-center gap-2"
                    style={{ marginStart: indent * 8 }}
                    onPress={() => save(toggleTask(note.text, index))}
                  >
                    <AppText className="text-lg">{item.checked ? "☑" : "☐"}</AppText>
                    <AppText
                      className={
                        item.checked ? "flex-1 text-foreground-muted line-through" : "flex-1"
                      }
                    >
                      {item.body ? body : t.task}
                    </AppText>
                  </Pressable>
                ) : (
                  <AppText
                    key={offset}
                    accessibilityRole={item.kind === "heading" ? "header" : undefined}
                    className={item.kind === "heading" ? "py-1 text-lg font-t3-bold" : "py-0.5"}
                    style={{ marginStart: indent * 8 }}
                  >
                    {item.kind === "bullet" ? "•  " : ""}
                    {item.body ? body : "\u00a0"}
                  </AppText>
                );
              })}
            </ScrollView>
          ) : (
            <AppTextInput
              className="min-h-0 flex-1"
              accessibilityLabel={t.title}
              placeholder={t.placeholder}
              multiline
              textAlignVertical="top"
              value={note.text}
              onChangeText={save}
            />
          )}
        </View>
      </KeyboardSheetBody>
    </Sheet>
  );
}
