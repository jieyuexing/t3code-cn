import { useMessages } from "gt-react";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";

import { useBrowserDefaults } from "~/browser/browserDefaults";
import { Badge } from "~/components/ui/badge";

import { browserProfileLabel } from "./profileLabels.cn";

/** Names the account in a browser tab's header whenever it is not the default one. */
export function BrowserTabProfileBadge(props: { readonly profileId: string | undefined }) {
  const resolve = useMessages();
  const { profiles, profileId: defaultProfileId } = useBrowserDefaults();
  const profileId = props.profileId ?? DEFAULT_BROWSER_PROFILE_ID;
  if (profileId === defaultProfileId) return null;
  return (
    <Badge
      size="sm"
      variant={profileId === INCOGNITO_BROWSER_PROFILE_ID ? "warning" : "info"}
      className="ml-1 max-w-16 shrink-0"
      data-browser-tab-profile
    >
      <span className="truncate">{browserProfileLabel(profiles, profileId, resolve)}</span>
    </Badge>
  );
}
