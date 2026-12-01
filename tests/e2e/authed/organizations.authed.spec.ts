import {
  test,
  expect,
  type APIRequestContext,
  type APIResponse,
  type Page,
  type Response,
} from "@playwright/test";

// Authenticated via the storage state produced by the `setup` project (auth.setup.ts).
test.use({ storageState: "tests/e2e/.auth/user.json" });

const INVITE_URL = /\/organizations\/invitations\/[0-9a-f-]{36}$/;

// Every authed spec signs in as the same user, and the org routes count against that user's
// `authenticated` budget of 100 requests a minute (apps/web/lib/rate-limit.ts). One dashboard page
// load spends about 8 of them, so the specs before this one can use the budget up. A 429 here means
// "wait", not "broken": the tests wait out Retry-After and retry once. They never raise or bypass
// the limit.

/** Longest Retry-After honoured: the limiter's window, so a wait never runs past it. */
const MAX_RETRY_AFTER_MS = 60_000;
/**
 * Added to Retry-After. The window slides: Retry-After frees only the oldest request's slot, and the
 * page needs several, so wait a few seconds longer.
 */
const RATE_LIMIT_MARGIN_MS = 5_000;
/** How long the org page may take to show its invite form (or the error state that replaces it). */
const ORG_PAGE_TIMEOUT_MS = 20_000;
/** Covers two rate-limit waits and two runs of the page flow, plus the default 30 s (240 s). */
const TEST_TIMEOUT_MS =
  2 * (MAX_RETRY_AFTER_MS + RATE_LIMIT_MARGIN_MS) + 2 * (ORG_PAGE_TIMEOUT_MS + 20_000) + 30_000;

interface RateLimited {
  /** What got the 429, e.g. "POST /api/organizations". */
  what: string;
  retryAfter: string | undefined;
}

/** Waits for the longest Retry-After among these 429s (capped), plus the margin. */
async function waitOutRateLimit(limited: RateLimited[]) {
  const retryAfterMs = limited.map(({ retryAfter }) => {
    const seconds = Number(retryAfter);
    const valid =
      retryAfter !== undefined && retryAfter.trim() !== "" && Number.isFinite(seconds) && seconds >= 0;
    return valid ? seconds * 1000 : MAX_RETRY_AFTER_MS;
  });
  const waitMs = Math.min(Math.max(...retryAfterMs), MAX_RETRY_AFTER_MS) + RATE_LIMIT_MARGIN_MS;
  const what = [...new Set(limited.map((l) => l.what))].join(", ");
  test.info().annotations.push({
    type: "rate-limited",
    description: `429 from ${what}; waited ${waitMs / 1000} s before the one retry`,
  });
  await test.step(`wait ${waitMs / 1000} s for the rate limit (429 from ${what})`, async () => {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  });
}

/** Sends an API request; after a 429 it waits out Retry-After (capped) and sends it once more. */
async function sendWithRateLimitRetry(what: string, send: () => Promise<APIResponse>) {
  const res = await send();
  if (res.status() !== 429) return res;
  await waitOutRateLimit([{ what, retryAfter: res.headers()["retry-after"] }]);
  return send();
}

/**
 * Runs a browser flow once more when it failed after the app's API answered 429. The wait happens
 * on a blank page, so the dashboard's polling does not spend the requests that free up. A failure
 * with no 429 behind it is thrown at once.
 */
async function retryOnceAfterRateLimit(page: Page, flow: () => Promise<void>) {
  const limited: RateLimited[] = [];
  const record = (res: Response) => {
    const { pathname } = new URL(res.url());
    if (res.status() === 429 && pathname.startsWith("/api/")) {
      limited.push({
        what: `${res.request().method()} ${pathname}`,
        retryAfter: res.headers()["retry-after"],
      });
    }
  };
  page.on("response", record);
  try {
    await flow();
    return;
  } catch (err) {
    if (limited.length === 0) throw err;
  } finally {
    page.off("response", record);
  }
  await page.goto("about:blank");
  await waitOutRateLimit(limited);
  await flow();
}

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
  const res = await sendWithRateLimitRetry("POST /api/organizations", () =>
    request.post("/api/organizations", {
      data: { name: `E2E Invite Org ${Date.now()}` },
    })
  );
  expect(res.status(), "POST /api/organizations").toBe(201);
  return ((await res.json()) as { organization: { id: number } }).organization.id;
}

test.describe("Authenticated — organization invitations", () => {
  test.describe.configure({ timeout: TEST_TIMEOUT_MS });

  test("POST members returns the invite URL and whether the email went out", async ({ request }) => {
    const orgId = await createOrg(request);

    const res = await sendWithRateLimitRetry(`POST /api/organizations/${orgId}/members`, () =>
      request.post(`/api/organizations/${orgId}/members`, {
        data: { email: `invitee.${Date.now()}@hust.test`, role: "member" },
      })
    );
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
