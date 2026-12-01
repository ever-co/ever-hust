// This `test` has a `request` that waits out a 429: every authed spec shares one rate-limit budget.
import { test, expect } from "../helpers/rate-limit";

test.use({ storageState: "tests/e2e/.auth/user.json" });

test.describe("Authenticated — approval gate (#6)", () => {
  test("deciding a non-existent gate returns 404 (authenticated, not 401)", async ({
    request,
  }) => {
    const res = await request.post("/api/approvals", {
      data: { gateId: 999999, decision: "approved" },
    });
    expect(res.status()).not.toBe(401);
    expect(res.status()).toBe(404);
  });

  test("rejects an invalid decision (400)", async ({ request }) => {
    const res = await request.post("/api/approvals", {
      data: { gateId: 1, decision: "maybe" },
    });
    expect(res.status()).toBe(400);
  });
});
