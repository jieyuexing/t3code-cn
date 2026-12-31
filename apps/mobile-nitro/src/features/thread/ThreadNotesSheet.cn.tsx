import {
  noteKey,
  toggleTask,
  previewLines,
  createThreadNoteStorage,
  mobileThreadNoteCopy,
} from "@t3tools/client-runtime/thread-notes-cn";
import * as Hex from "effect/encoding/Hex";
import { useRoute } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useThreadNote } from "../../../../mobile/src/features/threadNotes/threadNoteModel.cn.ts";
import { useMessages } from "../../i18n/messages.ts";
import { t3Platform, toArrayBuffer } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { Button } from "../../ui/Button.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { dismissKeyboard } from "../../ui/uikit.ts";

function filename(key: string) {
  const bytes = new TextEncoder().encode(key);
  const digest = new Uint8Array(t3Platform().digest("SHA-256", toArrayBuffer(bytes)));
  return `thread-notes-v1-${Hex.encode(digest)}.txt`;
}

const storage = createThreadNoteStorage({
  read: async (key) => t3Platform().readDocumentFile(filename(key)),
  write: async (key, text) => t3Platform().writeDocumentFile(filename(key), text),
});

export function ThreadNotesSheet() {
  const { environmentId, threadId } = useRoute().params as DetailRoutes["ThreadNotes"];
  const storageKey = noteKey(environmentId, threadId);
  return <ThreadNotesEditor key={storageKey} storageKey={storageKey} />;
}

function ThreadNotesEditor({ storageKey }: { readonly storageKey: string }) {
  const theme = useTheme();
  const t = mobileThreadNoteCopy(useMessages());
  const { note, save, retry } = useThreadNote(storage, storageKey);
  const [preview, setPreview] = useState(false);
  const blocked = note.status === "loading" || note.status === "unreadable";
  const problem = note.status === "unreadable" || note.status === "unsaved";

  return (
    <ScrollPage
      lazy
      gap={12}
      paddingTop={16}
      paddingBottom={24}
      paddingHorizontal={16}
      background={theme.sheet}
    >
      <View key="mode" layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button
          label={t.edit}
          tone={preview ? "secondary" : "primary"}
          compact
          disabled={blocked}
          onPress={() => setPreview(false)}
        />
        <Button
          label={t.preview}
          tone={preview ? "primary" : "secondary"}
          compact
          disabled={blocked}
          onPress={() => {
            dismissKeyboard();
            setPreview(true);
          }}
        />
      </View>
      <Text key="status" fontSize={13} color={problem ? theme.danger : theme.secondary}>
        {note.status === "ready" && note.text === "" ? t.privacy : t[note.status]}
      </Text>
      {problem ? <Button key="retry" label={t.retry} tone="text" onPress={retry} /> : null}
      {blocked || preview ? null : (
        <TextInput
          key="editor"
          multiline
          defaultValue={note.text}
          placeholder={t.placeholder}
          onTextChanged={({ text }) => save(text)}
          layout={{
            height: undefined,
            minHeight: 240,
            maxHeight: 420,
            paddingLeft: 12,
            paddingRight: 12,
            paddingTop: 8,
            paddingBottom: 8,
          }}
          style={{ background: theme.groupedCard, cornerRadius: 16 }}
        />
      )}
      {preview && note.text === "" ? (
        <Text key="empty" color={theme.secondary}>
          {t.empty}
        </Text>
      ) : null}
      {preview
        ? previewLines(note.text).map(({ offset, item, indent, parts }, index) => {
            // Nitro 的文本组件接受纯文本。保留其行内内容，避免进入会加载链接和图片的 Markdown 渲染器。
            const text = parts.map((part) => part.text).join("");
            if (item.kind === "task") {
              return (
                <Pressable
                  key={`line-${offset}`}
                  accessibilityTitle={`${text || t.task}, ${item.checked ? t.taskDone : t.taskOpen}`}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    minHeight: 44,
                    marginLeft: indent * 8,
                  }}
                  onPress={() => save(toggleTask(note.text, index))}
                >
                  <Text fontSize={19} color={theme.primary}>
                    {item.checked ? "☑" : "☐"}
                  </Text>
                  <Text
                    numberOfLines={0}
                    color={item.checked ? theme.secondary : theme.foreground}
                    layout={{ flex: 1 }}
                  >
                    {text || t.task}
                  </Text>
                </Pressable>
              );
            }
            return (
              <Text
                key={`line-${offset}`}
                numberOfLines={0}
                fontSize={item.kind === "heading" ? 22 - item.level * 2 : 15}
                fontWeight={item.kind === "heading" ? "bold" : "regular"}
                color={theme.foreground}
                layout={{ marginLeft: indent * 8 }}
              >
                {(item.kind === "bullet" ? "•  " : "") + (text || "\u00a0")}
              </Text>
            );
          })
        : null}
    </ScrollPage>
  );
}
