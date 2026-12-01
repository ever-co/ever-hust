import { test } from "@playwright/test";

/**
 * A model provider's rate limit, as the chat stream reports it. The AI SDK passes the failed model
 * call's message through as the UI stream's `error` part. OpenRouter's free-model daily cap
 * (main CI, 2026-11-26):
 *
 *   data: {"type":"error","errorText":"Failed after 3 attempts. Last error: Rate limit exceeded: free-models-per-day-high-balance. "}
 *
 * Anthropic answers 429 with "... would exceed the rate limit ..." (`rate_limit_error`).
 * Only `error` parts are read: Hust's own caps (searches, cover letters) are tool results, and a
 * tool that throws becomes a tool output part, so neither can turn a Hust failure into a skip.
 */
const PROVIDER_RATE_LIMIT = /rate[ _-]?limit|too many requests/i;

/**
 * The provider's own error after the AI SDK's retries ran out. When the free models were
 * rate-limited upstream (ci-builds, 2026-12-01), OpenRouter answered 429 "temporarily rate-limited
 * upstream" (server log), which reaches the SDK as "Provider returned error", and the stream said:
 *
 *   data: {"type":"error","errorText":"Failed after 3 attempts. Last error: Provider returned error"}
 *
 * The SDK writes "Failed after N attempts. Last error:" only once every earlier attempt failed
 * with a retryable error (429, 5xx). "Failed after N attempts with non-retryable error: '...'",
 * a single failed attempt and every other error do not match, so the test still fails on them.
 */
const PROVIDER_ERROR_AFTER_RETRIES =
  /^Failed after \d+ attempts\. Last error: [\s\S]*Provider returned error$/;

/** The JSON object parts of a UI message stream (SSE) body, in order; other lines are skipped. */
function* streamParts(body: string): Generator<Record<string, unknown>> {
  for (const line of body.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice("data:".length).trim();
    if (payload === "" || payload === "[DONE]") continue;
    let part: unknown;
    try {
      part = JSON.parse(payload);
    } catch {
      continue;
    }
    if (typeof part === "object" && part !== null) yield part as Record<string, unknown>;
  }
}

/** The `errorText` of the first `error` part in a UI message stream (SSE) body, if it has one. */
export function streamErrorText(body: string): string | undefined {
  for (const part of streamParts(body)) {
    if (part.type === "error") {
      return typeof part.errorText === "string" ? part.errorText : "";
    }
  }
  return undefined;
}

/** The stream's error text when the model provider refused the call with a rate limit, else undefined. */
export function providerRateLimitError(body: string): string | undefined {
  const text = streamErrorText(body);
  return text !== undefined && PROVIDER_RATE_LIMIT.test(text) ? text : undefined;
}

/**
 * The stream's error text when the model provider failed the call (a rate limit, or the provider's
 * own error after the AI SDK's retries), else undefined.
 */
export function providerFailureError(body: string): string | undefined {
  const text = streamErrorText(body);
  if (text === undefined) return undefined;
  return PROVIDER_RATE_LIMIT.test(text) || PROVIDER_ERROR_AFTER_RETRIES.test(text.trim())
    ? text
    : undefined;
}

/**
 * The chat's `aiFallback` message metadata (`"free-models"` when Hust's credits ran out and the
 * free OpenRouter router answered; apps/web/app/api/ai/chat/route.ts), else undefined. The AI SDK
 * sends metadata as `message-metadata` parts and on the `start` and `finish` parts.
 */
export function streamAiFallback(body: string): string | undefined {
  for (const part of streamParts(body)) {
    const metadata = part.messageMetadata;
    if (typeof metadata !== "object" || metadata === null) continue;
    const fallback = (metadata as { aiFallback?: unknown }).aiFallback;
    if (typeof fallback === "string") return fallback;
  }
  return undefined;
}

/** The names of the tools the model called (tool input parts), each once, in order. */
export function streamToolNames(body: string): string[] {
  const names = new Set<string>();
  for (const part of streamParts(body)) {
    if (
      typeof part.type === "string" &&
      part.type.startsWith("tool-input-") &&
      typeof part.toolName === "string"
    ) {
      names.add(part.toolName);
    }
  }
  return [...names];
}

/**
 * True when the free fallback (`aiFallback` "free-models") answered without calling `toolName` and
 * the stream has no `error` part. The route sends the fallback metadata on an errored stream too
 * (`start`, `error`, `message-metadata`), so without the error check every error on the free models,
 * a non-retryable one included, would skip instead of failing. A provider failure has its own skip
 * (`skipIfProviderFailed`); every other error is left to the test's own assertions.
 */
export function freeFallbackWithoutToolCall(body: string, toolName: string): boolean {
  return (
    streamAiFallback(body) === "free-models" &&
    streamErrorText(body) === undefined &&
    !streamToolNames(body).includes(toolName)
  );
}

/**
 * Skip the running test, instead of failing it, when the model provider failed the chat call (a
 * rate limit, or the provider's error after the AI SDK's retries): a spent or throttled free-model
 * quota says nothing about Hust's code, and Playwright's CI retries would only spend more of it.
 * Any other stream error is left to the test's own assertions.
 */
export function skipIfProviderFailed(body: string): void {
  const error = providerFailureError(body);
  test.skip(error !== undefined, `Model provider failure, not a Hust failure: ${error?.trim()}`);
}
