import { test, expect } from "@playwright/test";
import {
  freeFallbackWithoutToolCall,
  providerFailureError,
  providerRateLimitError,
  streamAiFallback,
  streamErrorText,
  streamToolNames,
} from "./helpers/live-llm";

// The parser behind the live-LLM specs' skips (helpers/live-llm.ts): a provider failure, and the
// free fallback answering without a tool call. No server or browser needed: these feed it chat
// stream bodies.

const sse = (...parts: object[]) =>
  parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join("") + "data: [DONE]\n\n";

// The body main CI got on 2026-11-26 when OpenRouter's free-model daily cap was spent.
const OPENROUTER_DAILY_CAP = sse(
  { type: "start" },
  {
    type: "error",
    errorText:
      "Failed after 3 attempts. Last error: Rate limit exceeded: free-models-per-day-high-balance. ",
  },
);

// The error ci-builds got on PRs #218, #219, #221 and #223 (2026-12-01) when the free models were
// rate-limited upstream: the server log shows OpenRouter's 429 "temporarily rate-limited
// upstream", which reaches the AI SDK as "Provider returned error", and the SDK's retries ran out.
const PROVIDER_ERROR_AFTER_RETRIES = sse(
  { type: "start" },
  { type: "error", errorText: "Failed after 3 attempts. Last error: Provider returned error" },
);

// The free fallback (aiFallback "free-models", chat route messageMetadata) answering the
// searchJobs spec's prompt with a question instead of a tool call. Honest since #221, but no
// searchJobs call. The AI SDK sends the metadata as message-metadata parts and on finish.
const FREE_FALLBACK_NO_TOOL_CALL = sse(
  { type: "start", messageId: "msg_1" },
  { type: "start-step" },
  { type: "message-metadata", messageMetadata: { aiFallback: "free-models" } },
  { type: "text-start", id: "t1" },
  {
    type: "text-delta",
    id: "t1",
    delta: "Happy to help. Which location, and what kind of software engineer role are you after?",
  },
  { type: "text-end", id: "t1" },
  { type: "finish-step" },
  { type: "finish", finishReason: "stop", messageMetadata: { aiFallback: "free-models" } },
);

// The paid model calling searchJobs: tool parts, and no message metadata at all.
const PAID_SEARCH = sse(
  { type: "start", messageId: "msg_2" },
  { type: "start-step" },
  { type: "tool-input-start", toolCallId: "call_1", toolName: "searchJobs" },
  {
    type: "tool-input-delta",
    toolCallId: "call_1",
    inputTextDelta: '{"query":"software engineer"}',
  },
  {
    type: "tool-input-available",
    toolCallId: "call_1",
    toolName: "searchJobs",
    input: { query: "software engineer" },
  },
  { type: "tool-output-available", toolCallId: "call_1", output: { jobs: [], total: 0 } },
  { type: "finish-step" },
  { type: "finish", finishReason: "tool-calls" },
);

test.describe("live-LLM stream helpers", () => {
  test("a provider rate limit is recognised", () => {
    expect(providerRateLimitError(OPENROUTER_DAILY_CAP)).toContain(
      "Rate limit exceeded: free-models-per-day-high-balance",
    );
    expect(
      providerRateLimitError(
        sse({
          type: "error",
          errorText:
            "This request would exceed the rate limit for your organization of 50 requests per minute.",
        }),
      ),
    ).toBeDefined();
    expect(
      providerRateLimitError(sse({ type: "error", errorText: "429 Too Many Requests" })),
    ).toBeDefined();
  });

  test("CRLF line endings are read too", () => {
    expect(providerRateLimitError(OPENROUTER_DAILY_CAP.replace(/\n/g, "\r\n"))).toBeDefined();
  });

  test("any other stream error is not a rate limit, so the test still fails", () => {
    const body = sse({ type: "error", errorText: "Invalid schema for function 'searchJobs'" });
    expect(streamErrorText(body)).toBe("Invalid schema for function 'searchJobs'");
    expect(providerRateLimitError(body)).toBeUndefined();
  });

  test("a rate-limit message outside an error part is ignored", () => {
    // Hust's own caps come back as tool results; the model may also just say the words.
    const body = sse(
      { type: "start" },
      {
        type: "tool-output-available",
        toolCallId: "call_1",
        output: { error: "Rate limit exceeded", limitType: "searches" },
      },
      { type: "text-delta", id: "t1", delta: "You hit the rate limit for searches today." },
      { type: "finish" },
    );
    expect(streamErrorText(body)).toBeUndefined();
    expect(providerRateLimitError(body)).toBeUndefined();
  });

  test("a body that is not a UI message stream has no error", () => {
    expect(streamErrorText("")).toBeUndefined();
    expect(streamErrorText("data: not json\n\n")).toBeUndefined();
    expect(streamErrorText('{"error":"Rate limit exceeded"}')).toBeUndefined();
  });

  test("a provider error after the AI SDK's retries counts as a provider failure", () => {
    expect(providerFailureError(PROVIDER_ERROR_AFTER_RETRIES)).toBe(
      "Failed after 3 attempts. Last error: Provider returned error",
    );
    expect(
      providerFailureError(PROVIDER_ERROR_AFTER_RETRIES.replace(/\n/g, "\r\n")),
    ).toBeDefined();
    expect(
      providerFailureError(
        sse({
          type: "error",
          errorText: "Failed after 2 attempts. Last error: Provider returned error ",
        }),
      ),
    ).toBeDefined();
    // A rate limit stays a provider failure.
    expect(providerFailureError(OPENROUTER_DAILY_CAP)).toContain(
      "Rate limit exceeded: free-models-per-day-high-balance",
    );
  });

  test("a non-retryable or unretried provider error still fails the test", () => {
    // The AI SDK's wording when the last attempt's error was not retryable.
    const nonRetryable = sse({
      type: "error",
      errorText: "Failed after 2 attempts with non-retryable error: 'Provider returned error'",
    });
    expect(providerFailureError(nonRetryable)).toBeUndefined();
    // A first attempt that failed is passed through without the retry prefix.
    expect(
      providerFailureError(sse({ type: "error", errorText: "Provider returned error" })),
    ).toBeUndefined();
    // Retried, but not the provider's error.
    expect(
      providerFailureError(
        sse({
          type: "error",
          errorText:
            "Failed after 3 attempts. Last error: Invalid schema for function 'searchJobs'",
        }),
      ),
    ).toBeUndefined();
    expect(
      providerFailureError(
        sse({ type: "error", errorText: "Invalid schema for function 'searchJobs'" }),
      ),
    ).toBeUndefined();
    // "Provider returned error" in the model's text is not an error part.
    expect(
      providerFailureError(
        sse({
          type: "text-delta",
          id: "t1",
          delta: "Failed after 3 attempts. Last error: Provider returned error",
        }),
      ),
    ).toBeUndefined();
  });

  test("the fallback reader finds free-models in the message metadata", () => {
    expect(streamAiFallback(FREE_FALLBACK_NO_TOOL_CALL)).toBe("free-models");
    expect(streamAiFallback(FREE_FALLBACK_NO_TOOL_CALL.replace(/\n/g, "\r\n"))).toBe(
      "free-models",
    );
    // Only on the finish part (the fallback started after every other part was sent).
    expect(
      streamAiFallback(
        sse(
          { type: "start" },
          { type: "finish", finishReason: "stop", messageMetadata: { aiFallback: "free-models" } },
        ),
      ),
    ).toBe("free-models");
  });

  test("the fallback reader returns undefined when the body has no metadata", () => {
    expect(streamAiFallback(PAID_SEARCH)).toBeUndefined();
    expect(streamAiFallback(OPENROUTER_DAILY_CAP)).toBeUndefined();
    expect(streamAiFallback("")).toBeUndefined();
    expect(
      streamAiFallback(sse({ type: "message-metadata", messageMetadata: { other: true } })),
    ).toBeUndefined();
    // The words in the model's text are not metadata.
    expect(
      streamAiFallback(
        sse({ type: "text-delta", id: "t1", delta: '{"aiFallback":"free-models"}' }),
      ),
    ).toBeUndefined();
  });

  test("tool calls are read from tool parts, not from the text", () => {
    expect(streamToolNames(PAID_SEARCH)).toEqual(["searchJobs"]);
    expect(streamToolNames(FREE_FALLBACK_NO_TOOL_CALL)).toEqual([]);
    expect(
      streamToolNames(
        sse({ type: "text-delta", id: "t1", delta: "I will call searchJobs once you answer." }),
      ),
    ).toEqual([]);
  });

  test("the free fallback without a tool call is skipped only when the stream has no error", () => {
    expect(freeFallbackWithoutToolCall(FREE_FALLBACK_NO_TOOL_CALL, "searchJobs")).toBe(true);
    // The paid model, and the free fallback that did call searchJobs, are not skipped.
    expect(freeFallbackWithoutToolCall(PAID_SEARCH, "searchJobs")).toBe(false);
    expect(
      freeFallbackWithoutToolCall(
        sse(
          { type: "start", messageId: "msg_3" },
          { type: "tool-input-start", toolCallId: "call_1", toolName: "searchJobs" },
          { type: "message-metadata", messageMetadata: { aiFallback: "free-models" } },
        ),
        "searchJobs",
      ),
    ).toBe(false);
    // An error on the free models: AI SDK 6.0.86 with the chat route's messageMetadata sends
    // start, error, then the fallback metadata. It must still fail the test, not skip it.
    const freeFallbackError = (errorText: string) =>
      sse(
        { type: "start", messageId: "msg_4" },
        { type: "error", errorText },
        { type: "message-metadata", messageMetadata: { aiFallback: "free-models" } },
      );
    expect(
      freeFallbackWithoutToolCall(freeFallbackError("Provider returned error"), "searchJobs"),
    ).toBe(false);
    expect(
      freeFallbackWithoutToolCall(
        freeFallbackError(
          "Failed after 2 attempts with non-retryable error: 'Provider returned error'",
        ),
        "searchJobs",
      ),
    ).toBe(false);
  });
});
