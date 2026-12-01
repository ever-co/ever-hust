import { test, expect, type Page } from "@playwright/test";
import { PAGE_FLOW_TEST_TIMEOUT_MS, retryOnceAfterRateLimit } from "../helpers/rate-limit";

// Authenticated via the storage state produced by the `setup` project (auth.setup.ts).
test.use({ storageState: "tests/e2e/.auth/user.json" });

/**
 * A chat tool's result reaches the jobs canvas. The chat used to forward the tool call's input
 * (the model's arguments, available before the server runs the tool) instead of its output, so a
 * searchJobs call from the chat emptied the canvas (T-2925).
 *
 * POST /api/ai/chat is stubbed with a canned UI message stream (AI SDK 6 protocol): one
 * searchJobs call, its output, then a short reply. No model is called, so this runs in every CI.
 */

// Not in the seeded corpus, and never in the chat text below: only the canvas can show it.
const JOB_TITLE = "Canvas Sync Platform Engineer";
const COMPANY = "Stream Fixture Labs";

const CANNED_JOB = {
  id: 2_000_925,
  externalId: "e2e-t-2925",
  title: JOB_TITLE,
  companyName: COMPANY,
  companyLogo: null,
  companyUrl: null,
  jobUrl: "https://jobs.example.com/e2e-t-2925",
  applyUrl: null,
  locationCity: "Remote",
  locationState: null,
  locationCountry: "US",
  isRemote: true,
  jobType: ["fulltime"],
  salaryMin: "150000",
  salaryMax: "190000",
  salaryCurrency: "USD",
  salaryInterval: "yearly",
  description: "Build the platform.",
  skills: ["TypeScript", "Kubernetes"],
  site: "linkedin",
  datePosted: new Date().toISOString(),
  jobLevel: "senior",
  companyIndustry: "Technology",
  latitude: null,
  longitude: null,
};

const TOOL_CALL_ID = "call-e2e-search";
const SEARCH_OUTPUT = { jobs: [CANNED_JOB], totalCount: 1, limit: 10, offset: 0, hasMore: false };
const SEARCH_REPLY = "I found one remote role for you.";
/** How long /dashboard may take to load the canvas's jobs (the onboarding wizard never does). */
const INITIAL_JOBS_TIMEOUT_MS = 20_000;

function uiMessageStream(
  toolCallId = TOOL_CALL_ID,
  output: unknown = SEARCH_OUTPUT,
  reply = SEARCH_REPLY,
): string {
  const chunks = [
    { type: "start", messageId: crypto.randomUUID() },
    { type: "start-step" },
    { type: "tool-input-start", toolCallId, toolName: "searchJobs" },
    {
      type: "tool-input-available",
      toolCallId,
      toolName: "searchJobs",
      input: { query: "platform engineer", isRemote: true, limit: 10 },
    },
    { type: "tool-output-available", toolCallId, output },
    { type: "finish-step" },
    { type: "start-step" },
    { type: "text-start", id: "text-1" },
    { type: "text-delta", id: "text-1", delta: reply },
    { type: "text-end", id: "text-1" },
    { type: "finish-step" },
    { type: "finish" },
  ];
  return chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
}

/**
 * Answers the chat's POSTs with `bodies` in order (the last one for any further turn). Replaces an
 * earlier stub, so a flow that runs again starts at the first body.
 */
async function stubChat(page: Page, bodies: string[] = [uiMessageStream()]) {
  let turn = 0;
  await page.unroute("**/api/ai/chat");
  await page.route("**/api/ai/chat", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = bodies[Math.min(turn++, bodies.length - 1)]!;
    await route.fulfill({
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        "x-vercel-ai-ui-message-stream": "v1",
      },
      body,
    });
  });
}

/**
 * Opens /dashboard and waits for the canvas's first load of jobs from the database, so it cannot
 * replace the chat's results afterwards. Throws when the dashboard never loads them (a 429 on its
 * profile check shows the onboarding wizard instead).
 */
async function openDashboard(page: Page) {
  const initialJobs = page.waitForResponse((res) => res.url().includes("/api/jobs/search"), {
    timeout: INITIAL_JOBS_TIMEOUT_MS,
  });
  await page.goto("/dashboard");
  await initialJobs;
}

test.describe("Authenticated — chat tool results on the jobs canvas", () => {
  // Every authed spec shares one user's rate-limit budget. When a 429 from the page's API calls
  // breaks the flow, it runs once more after the budget is free again.
  test.describe.configure({ timeout: PAGE_FLOW_TEST_TIMEOUT_MS });

  test("a searchJobs result from the chat shows its job card on the canvas", async ({ page }) => {
    await retryOnceAfterRateLimit(page, async () => {
      await stubChat(page);
      await openDashboard(page);

      const input = page.locator("#chat-input");
      await input.fill("Find remote platform engineer jobs");
      await page.getByRole("button", { name: "Send message" }).click();

      // The reply streamed, so the whole canned turn (tool output included) was processed.
      await expect(page.getByText(SEARCH_REPLY)).toBeVisible();

      const canvas = page.getByRole("region", { name: "Job listings" });
      await expect(canvas.getByText(JOB_TITLE)).toBeVisible();
      await expect(canvas.getByText("Showing 1 of 1 jobs")).toBeVisible();
    });
  });

  test("a refused searchJobs call (free-tier limit) leaves the jobs on the canvas", async ({ page }) => {
    // What the orchestrator's searchJobs wrapper returns once a free user used today's searches
    const limitOutput = {
      error: "The user has reached their free-tier search limit (5 searches/day).",
      limitType: "searches",
      remaining: 0,
      requiresUpgrade: true,
    };
    const limitReply = "You have used today's free searches.";

    await retryOnceAfterRateLimit(page, async () => {
      await stubChat(page, [
        uiMessageStream(),
        uiMessageStream("call-e2e-search-limit", limitOutput, limitReply),
      ]);
      await openDashboard(page);

      const input = page.locator("#chat-input");
      const send = page.getByRole("button", { name: "Send message" });
      await input.fill("Find remote platform engineer jobs");
      await send.click();
      await expect(page.getByText(SEARCH_REPLY)).toBeVisible();
      const canvas = page.getByRole("region", { name: "Job listings" });
      await expect(canvas.getByText(JOB_TITLE)).toBeVisible();

      await input.fill("Find more like it");
      await send.click();
      await expect(page.getByText(limitReply)).toBeVisible();

      // The refused search has no jobs: the canvas keeps the ones it showed
      await expect(canvas.getByText(JOB_TITLE)).toBeVisible();
      await expect(canvas.getByText("Showing 1 of 1 jobs")).toBeVisible();
    });
  });
});
