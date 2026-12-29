import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useLocale, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, type TextInputInstance, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListSection } from "../../components/ui/ListSection";
import { SearchField } from "../../components/ui/SearchField";
import { Sheet } from "../../components/ui/Sheet";
import { Toast } from "../../components/ui/Toast";
import { cn } from "../../lib/cn";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadShells } from "../../state/threads";
import {
  companyProtectionAccessibility,
  CompanyProtectedTitle,
  useCompanyProtectionNotes,
} from "../threads/CompanyProtection.cn";
import {
  dismissResearchNotice,
  researchActions,
  researchNoticeAtom,
  researchRequestAtom,
} from "./mobileResearch.cn";
import { researchCopy } from "@t3tools/client-runtime/mobile-research/copy";
import {
  initialResearchPicks,
  refOf,
  type ResearchRequest,
  researchSheet,
  type ResearchSheetRow,
} from "@t3tools/client-runtime/mobile-research/threads";

const close = () => appAtomRegistry.set(researchRequestAtom, null);

/** 关联、汇总的弹窗，和带按钮的提示。菜单可能来自列表或会话页，所以挂在应用根上。 */
export function ResearchHost() {
  const request = useAtomValue(researchRequestAtom);
  return (
    <>
      {request ? (
        <ResearchSheet
          key={`${request.kind}:${scopedThreadKey(request.threadRef)}`}
          request={request}
        />
      ) : null}
      <ResearchNotice />
    </>
  );
}

function ResearchNotice() {
  const notice = useAtomValue(researchNoticeAtom);
  const insets = useSafeAreaInsets();
  if (notice === null) return null;
  const { action } = notice;
  return (
    <View
      className="absolute inset-x-3 z-[100]"
      style={{ top: insets.top + 56 }}
      pointerEvents="box-none"
    >
      <Toast
        message={notice.message}
        {...(action
          ? {
              action: {
                label: action.label,
                onPress: () => {
                  dismissResearchNotice();
                  action.run();
                },
              },
            }
          : {})}
        dismissMode="swipe"
        onDismiss={() => {
          // 滑走的动画还没结束时，可能已经换成了新的提示。
          if (appAtomRegistry.get(researchNoticeAtom) === notice) dismissResearchNotice();
        }}
      />
    </View>
  );
}

function ResearchSheet({ request }: { readonly request: ResearchRequest }) {
  const copy = researchCopy(useLocale(), useMessages());
  const insets = useSafeAreaInsets();
  const searchRef = useRef<TextInputInstance | null>(null);
  const threads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const listed = useAtomValue(environmentThreadShells.navigationThreadShellsAtom);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(() => initialResearchPicks(request, threads, listed));
  const protectionOf = useCompanyProtectionNotes();
  const sheet = researchSheet({ request, threads, listed, query, picked, copy });
  const gone = sheet === null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 别的设备可以在弹窗开着时隐藏或归档来源会话；请求存在全局，不清掉的话会话恢复时弹窗会带着旧勾选自己冒出来
  useEffect(() => {
    if (!gone) return;
    close();
    Dialog.alert(copy.menu, copy.listChanged);
  }, [gone, copy]);
  if (sheet === null) return null;

  const { kind, threadRef } = request;
  const choose = (row: ResearchSheetRow) => {
    if (kind === "attach") {
      close();
      void researchActions.link([threadRef], refOf(row.thread));
      return;
    }
    setPicked((current) => {
      const next = new Set(current);
      if (!next.delete(row.key)) next.add(row.key);
      return next;
    });
  };
  const submit = () => {
    close();
    if (kind === "summary") return void researchActions.summarize(threadRef, picked);
    const children = listed.map(refOf).filter((ref) => picked.has(scopedThreadKey(ref)));
    void researchActions.link(children, threadRef);
  };
  const canSubmit = kind === "summary" ? sheet.rows.some((row) => row.checked) : picked.size > 0;

  return (
    <Sheet
      title={sheet.title}
      onClose={close}
      {...(sheet.submit === null
        ? {}
        : { confirm: { label: sheet.submit, disabled: !canSubmit, onPress: submit } })}
    >
      <ScrollView
        nestedScrollEnabled
        className="flex-1 bg-sheet-solid"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 p-5"
        contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
        keyboardShouldPersistTaps="handled"
      >
        <Text className="font-sans text-sm leading-5 text-foreground-muted">
          {sheet.description}
        </Text>
        {kind === "summary" ? null : (
          <View className="flex-row">
            <SearchField
              inputRef={searchRef}
              autoFocus={false}
              accessibilityLabel={copy.search}
              clearAccessibilityLabel={copy.cancel}
              placeholder={copy.search}
              value={query}
              onChangeText={setQuery}
            />
          </View>
        )}
        {sheet.rows.length === 0 ? (
          <Text className="font-sans text-sm leading-5 text-foreground-muted">
            {copy.noMatches}
          </Text>
        ) : (
          <ListSection separated>
            {sheet.rows.map((row) => {
              const protection = protectionOf(row.thread);
              return (
                <Pressable
                  key={row.key}
                  accessibilityRole={kind === "attach" ? "button" : "checkbox"}
                  accessibilityLabel={[row.thread.title, protection?.title, row.note]
                    .filter(Boolean)
                    .join(", ")}
                  {...companyProtectionAccessibility(protection)}
                  accessibilityState={
                    kind === "attach"
                      ? { disabled: row.disabled }
                      : { checked: row.checked, disabled: row.disabled }
                  }
                  className="min-h-12 flex-row items-center gap-3 px-4 py-3 active:opacity-70"
                  disabled={row.disabled}
                  onPress={() => choose(row)}
                >
                  <View className="min-w-0 flex-1 gap-0.5">
                    <CompanyProtectedTitle
                      note={protection}
                      tintColorClassName="accent-icon-subtle"
                    >
                      <Text
                        className={cn("text-base", row.disabled && "text-foreground-muted")}
                        numberOfLines={2}
                      >
                        {row.thread.title}
                      </Text>
                    </CompanyProtectedTitle>
                    {row.note ? (
                      <Text className="text-sm text-foreground-muted">{row.note}</Text>
                    ) : null}
                  </View>
                  {kind === "attach" ? null : (
                    <View
                      className={cn(
                        "size-5 items-center justify-center rounded-full",
                        row.checked ? "bg-primary" : "border border-input-border",
                      )}
                    >
                      {row.checked ? (
                        <SymbolView
                          name="checkmark"
                          size={13}
                          tintColorClassName="accent-primary-foreground"
                        />
                      ) : null}
                    </View>
                  )}
                </Pressable>
              );
            })}
          </ListSection>
        )}
      </ScrollView>
    </Sheet>
  );
}
