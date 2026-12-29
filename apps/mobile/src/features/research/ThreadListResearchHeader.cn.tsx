import { useAtomValue } from "@effect/atom-react";
import { useLocale, useMessages } from "gt-react-native";
import { memo } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import { FOLDER_DOT_CLASS_NAME, useThreadRowMetrics } from "../threads/thread-list-items";
import {
  THREAD_LIST_GROUP_INSETS,
  THREAD_LIST_SIDEBAR_ROW_STYLE,
} from "../threads/thread-list-row-appearance";
import { researchActions, toggleResearch } from "./mobileResearch.cn";
import { researchCopy } from "@t3tools/client-runtime/mobile-research/copy";
import {
  keyOf,
  type ResearchHeadingRow,
  researchHeadingsAreEqual,
} from "@t3tools/client-runtime/mobile-research/threads";

/** 研究线相对主会话多缩进的距离，标题行和每条线共用。 */
export const RESEARCH_INDENT = 16;

/** 主会话下的“研究线”标题：点按收起或展开，右侧按钮汇总。 */
export const ThreadListResearchHeader = memo(
  function ThreadListResearchHeader(props: {
    readonly row: ResearchHeadingRow;
    readonly pane: "screen" | "sidebar";
  }) {
    const { row } = props;
    const copy = researchCopy(useLocale(), useMessages());
    const canOperate = useAtomValue(
      threadRowPermissionsAtom,
      (permissions) => permissions.get(row.main.environmentId)?.canOperateThread === true,
    );
    const { projectIconSize } = useThreadRowMetrics();
    const sidebarPane = props.pane === "sidebar";
    const mutedText = sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted";
    const mutedTint = sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted";
    return (
      <View
        className={cn(
          "flex-row items-center pr-3",
          !sidebarPane && THREAD_LIST_GROUP_INSETS.headingClassName,
        )}
        style={{
          marginLeft: THREAD_LIST_GROUP_INSETS.marginLeft + RESEARCH_INDENT,
          ...(sidebarPane ? { paddingLeft: THREAD_LIST_SIDEBAR_ROW_STYLE.paddingHorizontal } : {}),
        }}
      >
        <Pressable
          accessibilityLabel={`${copy.rowsOf(row.main.title)}, ${copy.rowsLabel(row.count)}`}
          accessibilityRole="button"
          accessibilityState={{ expanded: !row.collapsed }}
          className="min-h-[44px] min-w-0 flex-1 flex-row items-center gap-2 android:min-h-[48px]"
          onPress={() => toggleResearch(keyOf(row.main))}
          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          <View style={{ width: projectIconSize, alignItems: "flex-start" }}>
            <SymbolView
              name="chevron.down"
              size={12}
              tintColorClassName={mutedTint}
              type="monochrome"
              style={{ transform: [{ rotate: row.collapsed ? "-90deg" : "0deg" }] }}
            />
          </View>
          <Text className={cn("shrink text-sm font-t3-medium", mutedText)} numberOfLines={1}>
            {copy.rowsLabel(row.count)}
          </Text>
          {row.dot ? (
            <View className={cn("h-1.5 w-1.5 rounded-full", FOLDER_DOT_CLASS_NAME[row.dot])} />
          ) : null}
        </Pressable>
        {canOperate ? (
          <Pressable
            accessibilityLabel={copy.summarize}
            accessibilityRole="button"
            className="min-h-[44px] justify-center px-2 android:min-h-[48px]"
            onPress={() => researchActions.run("summary", row.main)}
            style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
          >
            <Text className={cn("text-sm font-t3-medium", mutedText)}>{copy.summarizeShort}</Text>
          </Pressable>
        ) : null}
      </View>
    );
  },
  (left, right) => left.pane === right.pane && researchHeadingsAreEqual(left.row, right.row),
);
