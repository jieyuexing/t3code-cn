import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { researchCopy } from "@t3tools/client-runtime/mobile-research/copy";
import {
  initialResearchPicks,
  refOf,
  researchSheet,
  type ResearchSheetRow,
} from "@t3tools/client-runtime/mobile-research/threads";
import { useLocale, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { researchListedAtom } from "../../state/researchVisibility.cn.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { companyProtectionNote, CompanyProtectedTitle } from "../thread/CompanyProtection.cn.tsx";
import { researchActions } from "./nitroResearch.cn";

/** 关联已有会话、挂到主会话、选择研究线汇总，共用这一个弹窗。 */
export function ResearchSheet() {
  const theme = useTheme();
  const copy = researchCopy(useLocale());
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { kind, environmentId, threadId } = useRoute().params as DetailRoutes["ResearchThreads"];
  const threadRef = { environmentId, threadId };
  const request = { kind, threadRef };
  const threads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const listed = useAtomValue(researchListedAtom);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(() => initialResearchPicks(request, threads, listed));
  const [gone, setGone] = useState(false);
  const current = researchSheet({ request, threads, listed, query, picked, copy });
  // 来源会话消失过一次，勾选就作废，恢复后也不接着用。
  if (current === null && !gone) setGone(true);
  const sheet = gone ? null : current;

  const choose = (row: ResearchSheetRow) => {
    if (kind === "attach") {
      navigation.goBack();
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
    navigation.goBack();
    if (kind === "summary") return void researchActions.summarize(threadRef, picked);
    const children = listed.map(refOf).filter((ref) => picked.has(scopedThreadKey(ref)));
    void researchActions.link(children, threadRef);
  };
  const rows = sheet?.rows ?? [];
  const canSubmit = kind === "summary" ? rows.some((row) => row.checked) : picked.size > 0;

  return (
    <ScrollPage
      gap={16}
      paddingTop={16}
      paddingBottom={24}
      paddingHorizontal={20}
      background={theme.sheet}
      lazy
    >
      <Text key="intro" fontSize={14} color={theme.secondary} numberOfLines={0}>
        {sheet?.description ?? copy.listChanged}
      </Text>
      {sheet === null || kind === "summary" ? null : (
        <TextInput
          key="search"
          placeholder={copy.search}
          onTextChanged={({ text }) => setQuery(text)}
          layout={{ height: 44, paddingLeft: 12, paddingRight: 12, borderWidth: 1 }}
          style={{ cornerRadius: 10, borderColor: theme.borderSubtle }}
        />
      )}
      {sheet !== null && rows.length === 0 ? (
        <Text key="empty" fontSize={14} color={theme.secondary} numberOfLines={0}>
          {copy.noMatches}
        </Text>
      ) : null}
      {rows.length === 0 ? null : (
        <GroupedSection key="rows" separated>
          {rows.map((row) => (
            <Pressable
              key={row.key}
              disabled={row.disabled}
              onPress={() => choose(row)}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 12,
                minHeight: 48,
                paddingLeft: 14,
                paddingRight: 14,
                paddingTop: 12,
                paddingBottom: 12,
              }}
            >
              <View layout={{ flex: 1, gap: 4 }}>
                <CompanyProtectedTitle
                  note={companyProtectionNote(row.thread, m)}
                  color={theme.iconMuted}
                  lineHeight={20}
                >
                  <Text
                    fontSize={15}
                    fontWeight="medium"
                    color={row.disabled ? theme.muted : theme.foreground}
                    numberOfLines={2}
                  >
                    {row.thread.title}
                  </Text>
                </CompanyProtectedTitle>
                {row.note === null ? null : (
                  <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
                    {row.note}
                  </Text>
                )}
              </View>
              {kind === "attach" ? null : (
                <Icon
                  name={row.checked ? "checkmark.circle.fill" : "circle"}
                  size={20}
                  color={row.checked ? theme.primary : theme.iconMuted}
                />
              )}
            </Pressable>
          ))}
        </GroupedSection>
      )}
      {sheet === null || sheet.submit === null ? null : (
        <Button
          key="submit"
          label={sheet.submit}
          tone="primary"
          fullWidth
          disabled={!canSubmit}
          onPress={submit}
        />
      )}
    </ScrollPage>
  );
}
