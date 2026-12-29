import { useMessages } from "gt-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { bookmarkProfileId, isXBookmark } from "~/browser/bookmarks/bookmarkLogic.cn";
import type { BrowserBookmark } from "~/browser/bookmarks/bookmarkLogic.cn";
import { BookmarkSiteIcon } from "~/browser/bookmarks/BookmarkSiteIcon.cn";
import { useBrowserDefaults } from "~/browser/browserDefaults";
import { browserProfileLabel } from "~/browser/profiles/profileLabels.cn";
import { useFaviconForThreadUrl } from "~/browserFaviconStore";
import { JiraIcon } from "~/components/Icons";
import { FaviconImage } from "~/components/preview/PreviewFaviconIcon";

import type { WebApp } from "./webApps.logic.cn";

/** Names the account a site app opens in, when it is not the one new tabs use. */
export function useWebAppAccounts(): (app: WebApp) => string | null {
  const resolve = useMessages();
  const { profiles, profileId: defaultProfileId } = useBrowserDefaults();
  return (app) => {
    if (app.kind !== "site") return null;
    const profileId = bookmarkProfileId(app.bookmark, defaultProfileId);
    return profileId === defaultProfileId
      ? null
      : browserProfileLabel(profiles, profileId, resolve);
  };
}

/** Only icons the browser already captured, so a pinned site is not reported to an icon service. */
function SiteIcon(props: { readonly owner: ScopedThreadRef; readonly bookmark: BrowserBookmark }) {
  const source = useFaviconForThreadUrl(props.owner, props.bookmark.url);
  if (isXBookmark(props.bookmark)) return <BookmarkSiteIcon bookmark={props.bookmark} />;
  return (
    <FaviconImage
      sources={[source]}
      fallback={
        <span aria-hidden className="text-xs font-semibold uppercase">
          {Array.from(props.bookmark.title)[0]}
        </span>
      }
      className="size-4 rounded-sm object-contain"
    />
  );
}

export function WebAppIcon(props: {
  readonly owner: ScopedThreadRef;
  readonly app: WebApp;
  readonly account: string | null;
}) {
  const { app, account } = props;
  if (app.kind === "jira") return <JiraIcon className="size-4" />;
  return (
    <>
      <SiteIcon owner={props.owner} bookmark={app.bookmark} />
      {account === null ? null : (
        <span
          aria-hidden
          data-web-app-account
          className="absolute -right-0.5 -bottom-0.5 rounded-sm bg-primary px-0.5 text-3xs leading-3 font-medium text-primary-foreground uppercase"
        >
          {Array.from(account)[0]}
        </span>
      )}
    </>
  );
}
