// fork: 公司资料保护的只读标记。只读会话上持久保存的标记，不看分组、标题或项目。
// 文案与 apps/mobile 的 features/threads/CompanyProtection.cn.tsx 共用词条。
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { carriesCompanyData } from "@t3tools/contracts/threadTags";
import { msg } from "gt-i18n";
import type { ReactNode } from "react";
import { View } from "nitro-ui-renderer";

import { type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { alert } from "../../ui/uikit.ts";

export interface CompanyProtectionNote {
  readonly title: string;
  readonly detail: string;
}

/** Anything that carries a thread's stored tags: a list row, a child's shell or a read projection. */
type ProtectedSource =
  | { readonly source: Pick<EnvironmentThreadShell["source"], "tags"> }
  | null
  | undefined;

export function companyProtectionNote(
  thread: ProtectedSource,
  m: MessageResolver,
): CompanyProtectionNote | null {
  if (!carriesCompanyData(thread?.source.tags ?? [])) return null;
  return {
    title: m(msg("Company data protection is on")),
    detail: m(msg("Dispatching this thread to models and devices is restricted.")),
  };
}

export function useCompanyProtectionNote(thread: ProtectedSource): CompanyProtectionNote | null {
  return companyProtectionNote(thread, useMessages());
}

export function showCompanyProtectionNote(note: CompanyProtectionNote): void {
  alert(note.title, note.detail);
}

// The margin takes back most of the padding, so the touch target grows without moving the row.
const TOUCH_LAYOUT = { padding: 8, margin: -6 } as const;

export function CompanyProtectionBadge(props: {
  readonly note: CompanyProtectionNote;
  readonly color: string;
}) {
  return (
    <Pressable
      onPress={() => showCompanyProtectionNote(props.note)}
      accessibilityTitle={props.note.title}
      alwaysPresses
      layout={TOUCH_LAYOUT}
    >
      <Icon name="checkmark.shield" size={13} color={props.color} />
    </Pressable>
  );
}

const ROW_LAYOUT = { flexDirection: "row", alignItems: "flex-start", gap: 4 } as const;
const GROW_ROW_LAYOUT = { ...ROW_LAYOUT, flex: 1 } as const;
const TITLE_LAYOUT = { flexShrink: 1 } as const;

/** A title with the shield beside it for a protected thread; any other title as it is. */
export function CompanyProtectedTitle(props: {
  readonly note: CompanyProtectionNote | null;
  readonly color: string;
  /** Height of the title's first line, which the shield centers on. */
  readonly lineHeight: number;
  /** Takes the title's share of a row. */
  readonly grow?: boolean;
  readonly children: ReactNode;
}) {
  const { note } = props;
  if (note === null) return props.children;
  return (
    <View layout={props.grow === true ? GROW_ROW_LAYOUT : ROW_LAYOUT}>
      <View layout={TITLE_LAYOUT}>{props.children}</View>
      <View layout={{ height: props.lineHeight, justifyContent: "center" }}>
        <CompanyProtectionBadge note={note} color={props.color} />
      </View>
    </View>
  );
}
