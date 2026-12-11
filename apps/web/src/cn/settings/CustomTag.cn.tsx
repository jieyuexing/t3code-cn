import { T } from "gt-react";

/** Marks a setting the fork added or changed. Search indexes titles, so the tag never matches. */
export function CustomTag() {
  return (
    <span
      data-cn-custom-tag
      className="inline-flex shrink-0 items-center rounded-sm bg-muted px-1 font-normal text-muted-foreground text-2xs leading-4"
    >
      <T context="tag marking a setting the fork customized">Custom</T>
    </span>
  );
}
