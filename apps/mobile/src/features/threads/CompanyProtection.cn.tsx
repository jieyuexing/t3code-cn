// fork: 公司资料保护的只读标记。只读会话上持久保存的标记，不看分组、标题或项目。
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { carriesCompanyData } from "@t3tools/contracts/threadTags";
import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import {
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  Pressable,
  View,
} from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";

export interface CompanyProtectionNote {
  readonly title: string;
  readonly detail: string;
}

/** Anything that carries a thread's stored tags: a list row, a child's shell or a read projection. */
type ProtectedSource =
  | { readonly source: Pick<EnvironmentThreadShell["source"], "tags"> }
  | null
  | undefined;

/** For a list that draws its own rows, where a hook per row is not possible. */
export function useCompanyProtectionNotes(): (
  thread: ProtectedSource,
) => CompanyProtectionNote | null {
  const gt = useGT();
  return (thread) =>
    carriesCompanyData(thread?.source.tags ?? [])
      ? {
          title: gt`Company data protection is on`,
          detail: gt`Dispatching this thread to models and devices is restricted.`,
        }
      : null;
}

export function useCompanyProtectionNote(thread: ProtectedSource): CompanyProtectionNote | null {
  return useCompanyProtectionNotes()(thread);
}

interface RowAccessibility {
  readonly accessibilityActions: ReadonlyArray<AccessibilityActionInfo>;
  readonly onAccessibilityAction: (event: AccessibilityActionEvent) => void;
}

/** A row read as one element hides its shield, so the row offers the note as an action. */
export function companyProtectionAccessibility(
  note: CompanyProtectionNote | null,
  row?: RowAccessibility,
): RowAccessibility | undefined {
  if (note === null) return row;
  return {
    accessibilityActions: [
      ...(row?.accessibilityActions ?? []),
      { name: "companyProtection", label: note.title },
    ],
    onAccessibilityAction: (event) => {
      if (event.nativeEvent.actionName === "companyProtection") showCompanyProtectionNote(note);
      else row?.onAccessibilityAction(event);
    },
  };
}

export function showCompanyProtectionNote(note: CompanyProtectionNote) {
  Dialog.alert(note.title, note.detail);
}

/** A title with the shield beside it for a protected thread; any other title as it is. */
export function CompanyProtectedTitle(props: {
  readonly note: CompanyProtectionNote | null;
  readonly tintColorClassName: string;
  /** Height of the title's first line, which the shield centers on. */
  readonly lineHeight?: number;
  readonly children: ReactNode;
}) {
  const { note } = props;
  if (note === null) return props.children;
  return (
    <View className="flex-row items-start gap-1">
      <View className="shrink">{props.children}</View>
      <View
        className="justify-center"
        style={props.lineHeight === undefined ? undefined : { height: props.lineHeight }}
      >
        <CompanyProtectionShield note={note} tintColorClassName={props.tintColorClassName} />
      </View>
    </View>
  );
}

/** The shield's own press target. */
export function CompanyProtectionShield(props: {
  readonly note: CompanyProtectionNote;
  readonly tintColorClassName: string;
}) {
  const { note } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={note.title}
      accessibilityHint={note.detail}
      hitSlop={8}
      onPress={() => showCompanyProtectionNote(note)}
      // Keeps a long press on the shield from also opening the thread on release.
      onLongPress={() => undefined}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <SymbolView
        name="checkmark.shield"
        size={13}
        tintColorClassName={props.tintColorClassName}
        type="monochrome"
      />
    </Pressable>
  );
}
