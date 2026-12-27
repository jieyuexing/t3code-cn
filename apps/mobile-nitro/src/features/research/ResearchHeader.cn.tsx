import { useAtomValue } from "@effect/atom-react";
import { Text, View } from "nitro-ui-renderer";

import { researchCopy } from "@t3tools/client-runtime/mobile-research/copy";
import { keyOf, type ResearchHeadingRow } from "@t3tools/client-runtime/mobile-research/threads";
import { useLocale } from "../../i18n/messages.ts";
import { environmentOperateScopesAtom } from "../../state/threadList.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import {
  FOLDER_DOT_COLOR,
  GROUP_CHEVRON_LAYOUT,
  GROUP_DOT_LAYOUT,
  GROUP_HEADER_MIN_HEIGHT,
} from "../home/ThreadListParts.tsx";
import { researchActions, toggleResearch } from "./nitroResearch.cn";

/** 研究线相对主会话多缩进的距离，标题行和每条线共用。 */
export const RESEARCH_INDENT = 16;

/** 主会话下的“研究线”标题：点按收起或展开，右侧按钮汇总。 */
export function ResearchHeader(props: {
  readonly row: ResearchHeadingRow;
  readonly sidebarPane: boolean;
}) {
  const { row, sidebarPane } = props;
  const theme = useTheme();
  const copy = researchCopy(useLocale());
  const canOperate = useAtomValue(
    environmentOperateScopesAtom,
    (scopes) => scopes.get(row.main.environmentId)?.canOperate === true,
  );
  const color = sidebarPane ? theme.drawerForegroundMuted : theme.muted;
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        paddingLeft: 20 + RESEARCH_INDENT,
        paddingRight: 12,
      }}
    >
      <Pressable
        onPress={() => toggleResearch(keyOf(row.main))}
        layout={{
          flex: 1,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          minHeight: GROUP_HEADER_MIN_HEIGHT,
        }}
      >
        <View layout={GROUP_CHEVRON_LAYOUT}>
          <Icon name={row.collapsed ? "chevron.right" : "chevron.down"} size={12} color={color} />
        </View>
        <Text
          fontSize={14}
          fontWeight="medium"
          color={color}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {copy.rowsLabel(row.count)}
        </Text>
        {row.dot === null ? null : (
          <View
            layout={GROUP_DOT_LAYOUT}
            style={{ background: FOLDER_DOT_COLOR[row.dot](theme), cornerRadius: 3 }}
          />
        )}
      </Pressable>
      {canOperate ? (
        <Pressable
          onPress={() => researchActions.run("summary", row.main)}
          layout={{ minHeight: GROUP_HEADER_MIN_HEIGHT, justifyContent: "center", paddingLeft: 8 }}
        >
          <Text fontSize={14} fontWeight="medium" color={color} numberOfLines={1}>
            {copy.summarizeShort}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
