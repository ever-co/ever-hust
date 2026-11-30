import { test, expect, type Page } from "@playwright/test";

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

function uiMessageStream(): string {
  const chunks = [
    { type: "start", messageId: crypto.randomUUID() },
    { type: "start-step" },
    { type: "tool-input-start", toolCallId: TOOL_CALL_ID, toolName: "searchJobs" },
    {
      type: "tool-input-available",
      toolCallId: TOOL_CALL_ID,
      toolName: "searchJobs",
      input: { query: "platform engineer", isRemote: true, limit: 10 },
    },
    {
      type: "tool-output-available",
      toolCallId: TOOL_CALL_ID,
      output: { jobs: [CANNED_JOB], totalCount: 1, limit: 10, offset: 0, hasMore: false },
    },
    { type: "finish-step" },
    { type: "start-step" },
    { type: "text-start", id: "text-1" },
    { type: "text-delta", id: "text-1", delta: "I found one remote role for you." },
    { type: "text-end", id: "text-1" },
    { type: "finish-step" },
    { type: "finish" },
  ];
  return chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
}

async function stubChat(page: Page) {
  await page.route("**/api/ai/chat", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fulfill({
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        "x-vercel-ai-ui-message-stream": "v1",
      },
      body: uiMessageStream(),
    });
  });
}

test.describe("Authenticated — chat tool results on the jobs canvas", () => {
  test("a searchJobs result from the chat shows its job card on the canvas", async ({ page }) => {
    await stubChat(page);

    // The canvas loads jobs from the database on mount; let that land first so it cannot
    // replace the chat's results afterwards.
    const initialJobs = page.waitForResponse((res) => res.url().includes("/api/jobs/search"));
    await page.goto("/dashboard");
    await initialJobs;

    const input = page.locator("#chat-input");
    await input.fill("Find remote platform engineer jobs");
    await page.getByRole("button", { name: "Send message" }).click();

    // The reply streamed, so the whole canned turn (tool output included) was processed.
    await expect(page.getByText("I found one remote role for you.")).toBeVisible();

    const canvas = page.getByRole("region", { name: "Job listings" });
    await expect(canvas.getByText(JOB_TITLE)).toBeVisible();
    await expect(canvas.getByText("Showing 1 of 1 jobs")).toBeVisible();
  });
});
