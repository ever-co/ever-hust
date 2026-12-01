import { test, expect } from "@playwright/test";
import { db, jobs } from "@ever-hust/db";
import { eq } from "drizzle-orm";
import { PAGE_FLOW_TEST_TIMEOUT_MS, retryOnceAfterRateLimit } from "../helpers/rate-limit";

test.use({ storageState: "tests/e2e/.auth/user.json" });

// jobs.id is a Postgres integer (int4). The job page read the id with Number() and checked only
// isNaN, so 1.5, Infinity and 2147483648 reached Postgres, which refused them: the page threw and
// the error page showed instead of "Job Not Found". 1e0 is Number() 1, so it opened job 1.
test.describe("Authenticated — job page ids that are not a job id", () => {
  // Every authed spec shares one user's rate-limit budget. When a 429 from the page's API calls
  // breaks the flow (the dashboard's profile check shows the onboarding wizard), it runs once more
  // after the budget is free again.
  test.describe.configure({ timeout: PAGE_FLOW_TEST_TIMEOUT_MS });

  for (const id of ["1.5", "Infinity", "2147483648", "1e0"]) {
    test(`/jobs/${id} shows Job Not Found`, async ({ page }) => {
      await retryOnceAfterRateLimit(page, async () => {
        await page.goto(`/jobs/${id}`);
        await expect(page.getByRole("heading", { name: "Job Not Found" })).toBeVisible();
        await expect(page).toHaveTitle("Job Not Found");
        await expect(
          page.getByRole("heading", { name: "Could not load job details" }),
        ).toHaveCount(0);
      });
    });
  }

  test("a seeded job id still opens the job", async ({ page }) => {
    // Job 1 exists from the seeded corpus.
    const [job] = await db
      .select({ title: jobs.title })
      .from(jobs)
      .where(eq(jobs.id, 1))
      .limit(1);
    await retryOnceAfterRateLimit(page, async () => {
      await page.goto("/jobs/1");
      await expect(page.getByRole("heading", { level: 1, name: job!.title })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Job Not Found" })).toHaveCount(0);
    });
  });
});
