/**
 * The settings card showed (and copied) `<origin>/signup?ref=CODE`, a page the
 * app does not have, so the link opened the not-found page (T-2974). It now
 * shows the login page in sign-up mode, which stores the ref code.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: {
      referralCode: "ABC123",
      referrals: [],
      credits: { balance: 0, totalEarned: 0, totalSpent: 0 },
    },
    isLoading: false,
  }),
  useMutation: () => ({ mutate: jest.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));
jest.mock("sonner", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));
// lucide-react's CJS build can't be require()d by this CJS Jest.
jest.mock("lucide-react", () => {
  const icon = () => null;
  return {
    Gift: icon,
    Copy: icon,
    Check: icon,
    Share2: icon,
    Loader2: icon,
    Users: icon,
    Coins: icon,
    Send: icon,
  };
});

import { ReferralProgramCard } from "@/components/settings/referral-program-card";

describe("ReferralProgramCard referral link", () => {
  const g = globalThis as { window?: unknown };

  afterEach(() => {
    delete g.window;
  });

  it("shows the sign-up link on the login page with the user's code", () => {
    // The card builds the link from window.location.origin in the browser.
    g.window = { location: { origin: "https://app.hust.so" } };
    const html = renderToStaticMarkup(createElement(ReferralProgramCard));
    expect(html).toContain(
      'value="https://app.hust.so/login?mode=signup&amp;ref=ABC123"',
    );
    expect(html).not.toContain("/signup?ref=");
  });
});
