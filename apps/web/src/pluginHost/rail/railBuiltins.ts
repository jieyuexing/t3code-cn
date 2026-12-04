/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { RAIL_BUILTIN_IDS, type RailBuiltinId } from "@t3tools/contracts";
import {
  FileDiff,
  Files,
  Globe2,
  MessagesSquare,
  Smartphone,
  TerminalSquare,
  type LucideIcon,
} from "lucide-react";
import type { ComponentType } from "react";

import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";

export type VisibleRailBuiltinId = Exclude<RailBuiltinId, "needsYou">;

export const VISIBLE_RAIL_BUILTIN_IDS: ReadonlyArray<VisibleRailBuiltinId> =
  RAIL_BUILTIN_IDS.filter((id): id is VisibleRailBuiltinId => id !== "needsYou");

export const RAIL_BUILTIN_LABELS: Readonly<
  Record<
    VisibleRailBuiltinId,
    { readonly label: string; readonly icon: LucideIcon | ComponentType<{ className?: string }> }
  >
> = {
  browser: { label: "Browser", icon: Globe2 },
  terminal: { label: "Terminal", icon: TerminalSquare },
  files: { label: "Files", icon: Files },
  diff: { label: "Diff", icon: FileDiff },
  pullRequest: { label: "Pull request", icon: PullRequestGlyph.pullRequest },
  pullRequests: { label: "Linked pull requests", icon: PullRequestGlyph.link },
  device: { label: "Device", icon: Smartphone },
  sideChat: { label: "Side chat", icon: MessagesSquare },
};
