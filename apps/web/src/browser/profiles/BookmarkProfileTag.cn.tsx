import { useMessages } from "gt-react";
import { useBrowserDefaults } from "~/browser/browserDefaults";
import { bookmarkProfileId } from "~/browser/bookmarks/bookmarkLogic.cn";
import { Badge } from "~/components/ui/badge";

import { browserProfileLabel } from "./profileLabels.cn";

/** Tells same-site bookmarks apart by the account each one opens in. */
export function BookmarkProfileTag(props: { readonly profileId: string | undefined }) {
  const resolve = useMessages();
  const { profiles, profileId: defaultProfileId } = useBrowserDefaults();
  const profileId = bookmarkProfileId(props, defaultProfileId);
  if (profileId === defaultProfileId) return null;
  return (
    <Badge size="sm" variant="info" className="max-w-24 shrink-0" data-bookmark-profile>
      <span className="truncate">{browserProfileLabel(profiles, profileId, resolve)}</span>
    </Badge>
  );
}
