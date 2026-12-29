import { T, useGT } from "gt-react-native";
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
  const gt = useGT();
  return (
    <Sheet title={gt`Userscripts`} onClose={props.onDismiss}>
      <ScrollView contentContainerStyle={listStyle}>
        <ActionRow
          label={props.syncing ? gt`Syncing from computer…` : gt`Sync script library from computer`}
          onPress={() => !props.syncing && props.onSync()}
        />
        {props.notice ? (
          <Text className="text-xs text-foreground-muted">{props.notice}</Text>
        ) : null}
        {props.dirty ? (
          <ActionRow
            label={gt`Scripts changed. Tap to reload this page and apply the changes.`}
            onPress={props.onReload}
          />
        ) : null}
        {props.commands.length > 0 ? (
          <>
            <Text className="pt-1 text-xs text-foreground-muted">
              <T>Script commands for this page</T>
            </Text>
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
            ? gt`No scripts on this phone yet. Connect to your computer and tap Sync above.`
            : gt`Script library (shared with your computer)`}
        </Text>
        {props.library.scripts.map((meta) => {
          const enabled = isEnabled(props.library, meta);
          const hitsPage = patternsMatch(compilePatterns(meta), props.pageUrl);
          const notes = [
            versionLabel(meta),
            kib(meta.bytes),
            hitsPage ? gt`Matches this page` : null,
            meta.bytes > HEAVY_SCRIPT_BYTES
              ? gt`Large desktop script. Enable on mobile when needed.`
              : null,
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
                accessibilityLabel={gt`Enable ${{ name: meta.name }}`}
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
