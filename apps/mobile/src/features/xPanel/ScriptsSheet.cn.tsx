/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Sheet } from "../../components/ui/Sheet";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { isEnabled, type UserscriptLibrary } from "./userscriptStore.cn";
import { HEAVY_SCRIPT_BYTES, compilePatterns, patternsMatch, versionLabel } from "./userscripts.cn";

export interface PageMenuCommand {
  readonly scriptId: string;
  readonly id: string;
  readonly name: string;
}

const listStyle = { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32, gap: 8 } as const;

function ActionRow(props: { readonly label: string; readonly onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      className="rounded-xl border border-border px-3 py-2.5 active:opacity-75"
    >
      <Text className="text-sm text-foreground">{props.label}</Text>
    </Pressable>
  );
}

const kib = (bytes: number) => `${Math.round(bytes / 1024)} KB`;

export function ScriptsSheet(props: {
  readonly library: UserscriptLibrary;
  readonly pageUrl: string;
  readonly commands: ReadonlyArray<PageMenuCommand>;
  readonly syncing: boolean;
  readonly notice: string | null;
  readonly dirty: boolean;
  readonly onSync: () => void;
  readonly onToggle: (id: string, enabled: boolean) => void;
  readonly onCommand: (command: PageMenuCommand) => void;
  readonly onReload: () => void;
  readonly onDismiss: () => void;
}) {
  return (
    <Sheet title="油猴脚本" onClose={props.onDismiss}>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={listStyle}>
        <ActionRow
          label={props.syncing ? "正在从电脑同步…" : "从电脑同步脚本库"}
          onPress={() => !props.syncing && props.onSync()}
        />
        {props.notice ? (
          <Text className="text-xs text-foreground-muted">{props.notice}</Text>
        ) : null}
        {props.dirty ? (
          <ActionRow label="脚本或开关有更新，点此刷新本页生效" onPress={props.onReload} />
        ) : null}
        {props.commands.length > 0 ? (
          <>
            <Text className="pt-1 text-xs text-foreground-muted">本页脚本命令</Text>
            {props.commands.map((command) => (
              <ActionRow
                key={`${command.scriptId}:${command.id}`}
                label={command.name}
                onPress={() => props.onCommand(command)}
              />
            ))}
          </>
        ) : null}
        <Text className="pt-1 text-xs text-foreground-muted">
          {props.library.scripts.length === 0
            ? "手机上还没有脚本，连上电脑后点上面的同步。"
            : "脚本库（与电脑同一份）"}
        </Text>
        {props.library.scripts.map((meta) => {
          const enabled = isEnabled(props.library, meta);
          const hitsPage = patternsMatch(compilePatterns(meta), props.pageUrl);
          const notes = [
            versionLabel(meta),
            kib(meta.bytes),
            hitsPage ? "命中本页" : null,
            meta.bytes > HEAVY_SCRIPT_BYTES ? "桌面重型脚本，手机按需开启" : null,
          ].filter((note): note is string => note !== null);
          return (
            <View
              key={meta.id}
              className="flex-row items-center gap-3 rounded-xl border border-border px-3 py-2.5"
            >
              <View className="min-w-0 flex-1">
                <Text numberOfLines={1} className="text-sm font-medium text-foreground">
                  {meta.name}
                </Text>
                {meta.description ? (
                  <Text numberOfLines={2} className="mt-0.5 text-xs text-foreground-muted">
                    {meta.description}
                  </Text>
                ) : null}
                <Text numberOfLines={1} className="mt-0.5 text-xs text-foreground-muted">
                  {notes.join(" · ")}
                </Text>
                <Text numberOfLines={1} className="mt-0.5 text-xs text-foreground-muted">
                  {meta.matches.join("  ")}
                </Text>
              </View>
              <ThemedSwitch
                accessibilityLabel={`启用 ${meta.name}`}
                value={enabled}
                onValueChange={(value) => props.onToggle(meta.id, value)}
              />
            </View>
          );
        })}
      </ScrollView>
    </Sheet>
  );
}
