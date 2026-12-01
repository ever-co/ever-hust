/**
 * Referral links pointed at /signup, which the app does not have, so every
 * shared link opened the not-found page and no ref code was ever stored
 * (T-2974). The link now opens the login page in sign-up mode, the only page
 * that stores ?ref= for useReferralRedeem.
 */
import { buildReferralLink } from "../referral-link";
import { generateReferralCode } from "../referral-utils";

describe("buildReferralLink", () => {
  it("opens the login page in sign-up mode with the ref code", () => {
    expect(buildReferralLink("https://app.hust.so", "ABC123")).toBe(
      "https://app.hust.so/login?mode=signup&ref=ABC123",
    );
  });

  it("does not double the slash when the origin ends with one", () => {
    expect(buildReferralLink("http://localhost:8443/", "ABC123")).toBe(
      "http://localhost:8443/login?mode=signup&ref=ABC123",
    );
  });

  it("carries a generated code the login page accepts", () => {
    const code = generateReferralCode();
    const url = new URL(buildReferralLink("https://app.hust.so", code));
    expect(url.pathname).toBe("/login");
    expect(url.searchParams.get("mode")).toBe("signup");
    expect(url.searchParams.get("ref")).toBe(code);
    // The check app/(auth)/login/page.tsx runs before storing the code.
    expect(url.searchParams.get("ref")).toMatch(/^[A-Z0-9]+$/);
  });
});
