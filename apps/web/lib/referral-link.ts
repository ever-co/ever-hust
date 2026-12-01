/**
 * The referral link a user shares: the login page in sign-up mode, with the
 * code in `ref`.
 *
 * The app has no /signup page. The login page (app/(auth)/login/page.tsx)
 * stores `?ref=` in localStorage and `?mode=signup` opens its sign-up form;
 * useReferralRedeem redeems the stored code after sign-in. next.config.ts
 * redirects /signup here for links sent before this change.
 */
export function buildReferralLink(
  origin: string,
  referralCode: string,
): string {
  const base = origin.replace(/\/+$/, "");
  return `${base}/login?mode=signup&ref=${encodeURIComponent(referralCode)}`;
}
