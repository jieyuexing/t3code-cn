import { webQuoteDisplay } from "@t3tools/shared/composerQuote";
import { isUserAuthoredReviewComment } from "@t3tools/shared/reviewCommentFormat";
import { Pressable, ScrollView, Text as NativeText, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { useAppearanceCodeSurface } from "../settings/appearance/useAppearanceCodeSurface";
import type { ReviewCommentColors } from "./reviewCommentColors.types";
import type { ReviewInlineComment } from "./reviewCommentSelection";

/** Card body for `quote:` items on mobile so links never render as file paths or diffs. */
export function WebQuoteCard(props: {
  readonly comment: ReviewInlineComment;
  readonly colors: ReviewCommentColors;
}) {
  const { codeSurface } = useAppearanceCodeSurface();
  const markdownStyles = useMarkdownPreviewStyles();
  const quote = webQuoteDisplay(props.comment);
  const body = props.comment.diff.trim();
  const showBody = body.length > 0 && body !== quote.url;
  const titleIsUrl = quote.url !== null && quote.title === quote.url;

  return (
    <View
      className="w-full overflow-hidden rounded-[16px] border border-continuous"
      style={{
        backgroundColor: props.colors.background,
        borderColor: props.colors.border,
      }}
    >
      <View
        className="flex-row items-center gap-2 border-b px-3 py-2"
        style={{ borderColor: props.colors.border }}
      >
        <View
          className="size-6 items-center justify-center rounded-[7px] border-continuous"
          style={{ backgroundColor: props.colors.mutedBackground }}
        >
          <SymbolView
            name="quote.bubble"
            size={13}
            tintColor={props.colors.mutedText}
            type="monochrome"
          />
        </View>
        <View className="min-w-0 flex-1 gap-0.5">
          {titleIsUrl && quote.url ? (
            <Pressable onPress={() => void tryOpenWebLink(quote.url!)}>
              <Text
                className="text-xs font-medium underline"
                numberOfLines={1}
                style={{ color: props.colors.text }}
              >
                {quote.url}
              </Text>
            </Pressable>
          ) : (
            <Text
              className="text-xs font-medium"
              numberOfLines={2}
              style={{ color: props.colors.text }}
            >
              {quote.title}
            </Text>
          )}
          {!titleIsUrl && quote.url ? (
            <Pressable onPress={() => void tryOpenWebLink(quote.url!)}>
              <Text
                className="text-xs underline"
                numberOfLines={1}
                style={{ color: props.colors.mutedText }}
              >
                {quote.url}
              </Text>
            </Pressable>
          ) : null}
          {quote.source.length > 0 ? (
            <Text className="text-xs" style={{ color: props.colors.mutedText }}>
              {quote.source}
            </Text>
          ) : null}
        </View>
      </View>
      {props.comment.text.length > 0 ? (
        <View className="px-3 py-3">
          <SelectableMarkdownText
            markdown={props.comment.text}
            userMessage={isUserAuthoredReviewComment(props.comment)}
            textStyle={markdownStyles.nativeTextStyle}
          />
        </View>
      ) : null}
      {showBody ? (
        <ScrollView
          nestedScrollEnabled
          showsVerticalScrollIndicator
          className="border-t"
          style={{
            backgroundColor: props.colors.codeBackground,
            borderColor: props.colors.border,
            maxHeight: 260,
          }}
          contentContainerStyle={{ padding: 10 }}
        >
          <NativeText
            selectable
            style={{
              color: props.colors.text,
              fontSize: codeSurface.fontSize,
              lineHeight: codeSurface.rowHeight,
            }}
          >
            {body}
          </NativeText>
        </ScrollView>
      ) : null}
    </View>
  );
}
