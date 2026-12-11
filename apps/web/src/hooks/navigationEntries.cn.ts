import {
  NAVIGATION_ENTRY_LABELS as UPSTREAM_LABELS,
  OPTIONAL_NAVIGATION_ENTRIES as UPSTREAM_ENTRIES,
} from "@t3tools/client-runtime/navigation-entries";
import { GlobeIcon } from "lucide-react";
import { msg } from "gt-react";

/** Upstream entries plus the fork's browser entry. Web only: phones keep the upstream list. */
export const WEB_NAVIGATION_ENTRIES = [...UPSTREAM_ENTRIES, "browser"] as const;

export const WEB_NAVIGATION_ENTRY_LABELS = { ...UPSTREAM_LABELS, browser: msg("Browser") };

export const CN_NAVIGATION_ENTRY_ICONS = { browser: GlobeIcon } as const;
