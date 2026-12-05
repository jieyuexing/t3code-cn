/**
 * Wraps non-empty, non-slash mid-turn steer text in an explicit `<user_steer>` block
 * without altering the original text or trailing attachment path lines.
 */
export function wrapAntigravitySteerText(text: string): string {
  const trimmed = text.trimStart();
  if (trimmed.length === 0 || trimmed.startsWith("/")) {
    return text;
  }
  return [
    "<user_steer>",
    "Mid-turn steer from the user. Acknowledge receipt first, prioritize this instruction to adjust current work, then decide whether to continue prior steps.",
    text,
    "</user_steer>",
  ].join("\n");
}
