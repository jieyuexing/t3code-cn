import { Globe } from "lucide-react";

import { cn } from "~/lib/utils";

import { isXBookmark, type BrowserBookmark } from "./bookmarkLogic.cn";

/** The X logo from Simple Icons (CC0), matching the mobile X panel. */
function XSiteLogo({ className }: { readonly className?: string | undefined }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="currentColor"
      className={cn("size-3.5 shrink-0", className)}
    >
      <path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z" />
    </svg>
  );
}

export function BookmarkSiteIcon({
  bookmark,
  className,
}: {
  readonly bookmark: Pick<BrowserBookmark, "url" | "hosts">;
  readonly className?: string | undefined;
}) {
  if (isXBookmark(bookmark)) {
    return <XSiteLogo className={className} />;
  }
  return <Globe aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground", className)} />;
}
