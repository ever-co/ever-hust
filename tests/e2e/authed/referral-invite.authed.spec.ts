import { test, expect } from "@playwright/test";

// Authenticated via the storage state produced by the `setup` project (auth.setup.ts).
test.use({
  storageState: "tests/e2e/.auth/user.json",
  permissions: ["clipboard-read", "clipboard-write"],
});

/**
 * Invite a Friend creates a referral code for the friend's email, and POST /api/referrals/invite
 * sends no email. The card used to drop the link the route returned and toast "Referral invite
 * created", so the friend never got it (T-3006). It now shows that link with Copy and Share.
 * Runs against the real route and database.
 */
test.describe("Authenticated — referral invite link", () => {
  test("Invite shows the friend's own link, and Copy copies it", async ({ page }) => {
    const email = `friend-${Date.now()}@example.com`;

    await page.goto("/referral");
    const ownLink = page.getByLabel("Referral link", { exact: true });
    await expect(ownLink).toHaveValue(/\/login\?mode=signup&ref=[A-Z0-9]+$/);

    await page.getByLabel("Friend's email address").fill(email);
    await page.getByRole("button", { name: "Invite", exact: true }).click();

    await expect(page.getByText(`Invite link for ${email} is ready to share`)).toBeVisible();
    const inviteLink = page.getByLabel(`Invite link for ${email}`);
    await expect(inviteLink).toHaveValue(/\/login\?mode=signup&ref=[A-Z0-9]+$/);
    // Every invite gets its own code, not the user's own link.
    const link = await inviteLink.inputValue();
    expect(link).not.toBe(await ownLink.inputValue());
    await expect(page.getByRole("button", { name: "Share invite link" })).toBeVisible();

    await page.getByRole("button", { name: "Copy invite link" }).click();
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
  });
});
