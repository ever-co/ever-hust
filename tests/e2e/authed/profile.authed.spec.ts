// This `test` has a `request` that waits out a 429: every authed spec shares one rate-limit budget.
import { test, expect } from "../helpers/rate-limit";

test.use({ storageState: "tests/e2e/.auth/user.json" });

test.describe("Authenticated — profile", () => {
  test("GET profile returns 200 for the authenticated user", async ({ request }) => {
    const res = await request.get("/api/user/profile");
    expect(res.status()).toBe(200);
  });

  test("PATCH profile updates onboarding state", async ({ request }) => {
    const res = await request.patch("/api/user/profile", {
      data: { onboardingCompleted: true },
    });
    expect(res.status()).toBe(200);
  });
});
