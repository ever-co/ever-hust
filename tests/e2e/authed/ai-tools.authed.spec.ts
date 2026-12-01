import { test, expect } from "@playwright/test";
import { freeFallbackWithoutToolCall, skipIfProviderFailed } from "../helpers/live-llm";

// Real-LLM E2E: exercises the orchestrator + tools end-to-end against a live model.
// Gated on an LLM key so the suite stays green where no key is configured; lights up in CI
// once OPENROUTER_API_KEY (or ANTHROPIC_API_KEY) is set as a secret. A test whose model call the
// provider failed (e.g. OpenRouter's free-model daily cap, or "Provider returned error" after the
// AI SDK's retries) is skipped, not failed.
const HAS_LLM = !!process.env.OPENROUTER_API_KEY || !!process.env.ANTHROPIC_API_KEY;

test.use({ storageState: "tests/e2e/.auth/user.json" });

// Each live request below allows up to 90 s. A request cannot outlive its test, so the test
// timeout (Playwright default: 30 s) must cover the request timeout plus margin. Scoped to
// this describe block only; the global timeout for other specs is unchanged.
const LIVE_LLM_REQUEST_TIMEOUT_MS = 90_000;
const LIVE_LLM_TEST_TIMEOUT_MS = 120_000;

test.describe("AI tools — real LLM", () => {
  test.describe.configure({ timeout: LIVE_LLM_TEST_TIMEOUT_MS });

  test.skip(
    !HAS_LLM,
    "Set OPENROUTER_API_KEY (or ANTHROPIC_API_KEY) to run real-LLM E2E."
  );

  test("chat streams a response and invokes searchJobs for a job query", async ({
    request,
  }) => {
    const res = await request.post("/api/ai/chat", {
      data: {
        messages: [
          {
            id: "1",
            role: "user",
            content: "Search for software engineer jobs",
            parts: [{ type: "text", text: "Search for software engineer jobs" }],
          },
        ],
      },
      timeout: LIVE_LLM_REQUEST_TIMEOUT_MS,
    });
    expect(res.status()).toBe(200);
    const body = await res.text();
    skipIfProviderFailed(body);
    expect(body.length).toBeGreaterThan(0);
    // When Hust's credits ran out, the free fallback (aiFallback "free-models") answers, and it may
    // ask for a location and a role before searching. Since #221 that reply is honest, so it is no
    // Hust failure, and CI retries would only spend more free quota. No toolChoice is forced. A
    // stream error on the free models is not skipped here: it still fails the test below.
    test.skip(
      freeFallbackWithoutToolCall(body, "searchJobs"),
      "Free fallback answered without a tool call (aiFallback free-models, no searchJobs call); " +
        "the paid model must still call searchJobs.",
    );
    // The model should pick the searchJobs tool for a job-search request.
    expect(body).toContain("searchJobs");
  });

  test("chat streams an end-to-end response for an evaluation request", async ({ request }) => {
    const res = await request.post("/api/ai/chat", {
      data: {
        messages: [
          {
            id: "1",
            role: "user",
            content: "Is job number 1 a good fit for me? Use the evaluation tool.",
            parts: [
              {
                type: "text",
                text: "Is job number 1 a good fit for me? Use the evaluation tool.",
              },
            ],
          },
        ],
      },
      timeout: LIVE_LLM_REQUEST_TIMEOUT_MS,
    });
    expect(res.status()).toBe(200);
    const body = await res.text();
    skipIfProviderFailed(body);
    // The real model may call evaluateJob or answer conversationally — tool choice is
    // non-deterministic, so assert the orchestrator streamed a real SSE response rather than
    // requiring a specific tool. (searchJobs above covers deterministic tool invocation.)
    expect(body.length).toBeGreaterThan(0);
    expect(body).toMatch(/"type"\s*:/);
  });
});
