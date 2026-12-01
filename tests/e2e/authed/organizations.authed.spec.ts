import type { APIRequestContext, Page } from "@playwright/test";
import {
  DEFAULT_TEST_TIMEOUT_MS,
  RATE_LIMIT_WAIT_MS,
  expect,
  retryOnceAfterRateLimit,
  test,
} from "../helpers/rate-limit";

// Authenticated via the storage state produced by the `setup` project (auth.setup.ts).
test.use({ storageState: "tests/e2e/.auth/user.json" });

const INVITE_URL = /\/organizations\/invitations\/[0-9a-f-]{36}$/;

// Every authed spec signs in as the same user and shares that user's rate-limit budget, so the
// specs before this one can use it up. A 429 here means "wait", not "broken": the requests (the
// helpers' `request` fixture) and the page flow wait it out through helpers/rate-limit.ts, which
// never raises or bypasses the limit.

/** How long the org page may take to show its invite form (or the error state that replaces it). */
const ORG_PAGE_TIMEOUT_MS = 20_000;
/**
 * Covers the page flow's rate-limit wait, two runs of the flow and the default 30 s; the `request`
 * fixture adds one more wait for the API calls (240 s in all).
 */
const TEST_TIMEOUT_MS =
  RATE_LIMIT_WAIT_MS + 2 * (ORG_PAGE_TIMEOUT_MS + 20_000) + DEFAULT_TEST_TIMEOUT_MS;

/** Opens the org page and waits for its invite form. Throws at once when the page cannot load. */
async function openOrgPage(page: Page, orgId: number) {
  await page.goto(`/organizations/${orgId}`);
  const inviteForm = page.getByLabel("Invitee email address");
  // Neither of these ever turns into the invite form: the page's error state ("Failed to load
  // organization" with Try again), and the onboarding wizard the dashboard shows instead of the page
  // when its profile check fails.
  const errorState = page
    .getByRole("alert")
    .filter({ has: page.getByRole("button", { name: "Try again" }) });
  const onboarding = page.getByRole("progressbar", { name: "Setup progress" });
  await expect(
    inviteForm.or(errorState).or(onboarding).first(),
    `/organizations/${orgId} did not load within ${ORG_PAGE_TIMEOUT_MS / 1000} s`
  ).toBeVisible({ timeout: ORG_PAGE_TIMEOUT_MS });
  if (await errorState.isVisible()) {
    const message = (await errorState.locator("p").first().innerText()).trim();
    throw new Error(
      `/organizations/${orgId} shows its error state instead of the invite form: "${message}"`
    );
  }
  if (await onboarding.isVisible()) {
    throw new Error(
      `/organizations/${orgId} shows the onboarding wizard: the dashboard's profile check failed`
    );
  }
}

async function createOrg(request: APIRequestContext) {
  const res = await request.post("/api/organizations", {
    data: { name: `E2E Invite Org ${Date.now()}` },
  });
  expect(res.status(), "POST /api/organizations").toBe(201);
  return ((await res.json()) as { organization: { id: number } }).organization.id;
}

test.describe("Authenticated — organization invitations", () => {
  test.describe.configure({ timeout: TEST_TIMEOUT_MS });

  test("POST members returns the invite URL and whether the email went out", async ({ request }) => {
    const orgId = await createOrg(request);

    const res = await request.post(`/api/organizations/${orgId}/members`, {
      data: { email: `invitee.${Date.now()}@hust.test`, role: "member" },
    });
    expect(res.status()).toBe(201);
    const body = (await res.json()) as {
      invitation: { id: number; token: string };
      emailSent: boolean;
      inviteUrl: string;
    };
    expect(typeof body.emailSent).toBe("boolean");
    expect(body.inviteUrl).toMatch(INVITE_URL);
    expect(body.inviteUrl.endsWith(`/organizations/invitations/${body.invitation.token}`)).toBe(true);
  });

  test("shows the invite link with a copy button when the email cannot be sent", async ({ page, request }) => {
    // CI runs without RESEND_API_KEY, so the send fails and the page must hand over the link.
    test.skip(!!process.env.RESEND_API_KEY, "Resend is configured: the email is sent instead");
    const orgId = await createOrg(request);

    await retryOnceAfterRateLimit(page, async () => {
      const email = `invitee.ui.${Date.now()}@hust.test`;
      await openOrgPage(page, orgId);
      await page.getByLabel("Invitee email address").fill(email);
      const [invited] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.request().method() === "POST" &&
            new URL(res.url()).pathname === `/api/organizations/${orgId}/members`,
          { timeout: 15_000 }
        ),
        page.getByRole("button", { name: "Invite", exact: true }).click(),
      ]);
      expect(invited.status(), "POST members from the invite form").toBe(201);

      const box = page.getByTestId("invite-link");
      await expect(box).toBeVisible();
      await expect(box).toContainText(email);
      const link = box.getByLabel(`Invite link for ${email}`);
      await expect(link).toHaveValue(INVITE_URL);
      await expect(box.getByRole("button", { name: "Copy link" })).toBeVisible();
      await expect(page.getByText(`Invitation sent to ${email}`)).toHaveCount(0);
    });
  });
});
