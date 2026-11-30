/**
 * Whether the /dashboard?m=<text> deep link may send its text without a click.
 *
 * The auto-send is for anonymous trial guests: /try creates the guest session
 * and adds trial=1, so a visitor from the marketing site sees the AI answer
 * straight away. Anyone else only gets the text pre-filled and presses Send,
 * because an outside page or email could otherwise make a signed-in user's
 * chat send a message (and run its tools) without them clicking anything.
 */
export function shouldAutoSendDeepLink({
  trial,
  isAnonymous,
}: {
  /** The `trial` query parameter. */
  trial: string | null | undefined;
  /** The session user's `isAnonymous` flag. */
  isAnonymous: boolean | null | undefined;
}): boolean {
  return trial === "1" && isAnonymous === true;
}
