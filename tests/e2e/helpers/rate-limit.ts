import { test as base, expect } from "@playwright/test";

// Every authed spec signs in as the same user (tests/e2e/.auth/user.json), and the API routes
// count against that user's `authenticated` budget of 100 requests a minute, a sliding window
// (apps/web/lib/rate-limit.ts). CI runs the specs one after another on one worker, so the specs
// before a test can use the budget up, and one dashboard page load spends about 8 requests of it.
// A 429 there means "wait", not "broken": these helpers wait it out. They never raise or bypass
// the limit. A spec that calls the API imports `test` from here (its `request` waits out a 429);
// a spec that loads a dashboard page runs that flow in `retryOnceAfterRateLimit`.

/** The limiter's window. The longest Retry-After honoured, so a wait never runs past it. */
export const MAX_RETRY_AFTER_MS = 60_000;
/**
 * Added to every wait. Retry-After frees only the oldest request's slot; a few seconds more free
 * the slots of the requests sent right after it too.
 */
export const RATE_LIMIT_MARGIN_MS = 5_000;
/**
 * The longest a helper waits in all: one window plus the margin. By then every request sent
 * before the first 429 has left the window, so the whole budget is free again.
 */
export const RATE_LIMIT_WAIT_MS = MAX_RETRY_AFTER_MS + RATE_LIMIT_MARGIN_MS;
/** Playwright's default test timeout (playwright.config.ts sets none). */
export const DEFAULT_TEST_TIMEOUT_MS = 30_000;
/** Timeout for a test whose page flow runs in `retryOnceAfterRateLimit`: two runs and one wait. */
export const PAGE_FLOW_TEST_TIMEOUT_MS = 2 * DEFAULT_TEST_TIMEOUT_MS + RATE_LIMIT_WAIT_MS;

export type Sleep = (ms: number) => Promise<void>;

export interface RateLimitOptions {
  /** Waits `ms`. The helpers' own tests pass one that records the wait instead. */
  sleep?: Sleep;
}

const sleepFor: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The parts of an API response the helper reads (Playwright's `APIResponse` has them). */
interface RateLimitedResponse {
  status(): number;
  headers(): { [name: string]: string };
}

/** The parts of a browser response the helper reads (Playwright's `Response` has them). */
interface PageResponse {
  status(): number;
  url(): string;
  request(): { method(): string };
}

/** The parts of a page the helper uses (Playwright's `Page` has them). */
export interface RateLimitPage {
  on(event: "response", listener: (res: PageResponse) => void): unknown;
  off(event: "response", listener: (res: PageResponse) => void): unknown;
  goto(url: string): Promise<unknown>;
}

/**
 * How long to wait after one 429: its Retry-After (whole seconds, as the limiter sends it),
 * capped at the window, plus the margin. A missing or malformed Retry-After waits the cap.
 */
function retryAfterWaitMs(retryAfter: string | undefined): number {
  const value = retryAfter?.trim() ?? "";
  const retryAfterMs = /^\d+$/.test(value) ? Number(value) * 1000 : MAX_RETRY_AFTER_MS;
  return Math.min(retryAfterMs, MAX_RETRY_AFTER_MS) + RATE_LIMIT_MARGIN_MS;
}

async function waitOutRateLimit(reason: string, waitMs: number, sleep: Sleep) {
  base.info().annotations.push({
    type: "rate-limited",
    description: `${reason}; waited ${waitMs / 1000} s`,
  });
  await base.step(`wait ${waitMs / 1000} s for the rate limit (${reason})`, () => sleep(waitMs));
}

/**
 * Sends an API request. While it answers 429, waits out Retry-After (capped at the window, plus
 * the margin) and sends it again, for at most `RATE_LIMIT_WAIT_MS` in all: one window after the
 * first 429 the requests that used the budget up are gone, so a 429 after that comes from
 * something else and is returned for the test to fail on. Any other status returns at once.
 */
export async function sendWithRateLimitRetry<R extends RateLimitedResponse>(
  what: string,
  send: () => Promise<R>,
  { sleep = sleepFor }: RateLimitOptions = {},
): Promise<R> {
  let res = await send();
  let waitedMs = 0;
  while (res.status() === 429 && waitedMs < RATE_LIMIT_WAIT_MS) {
    const waitMs = Math.min(
      retryAfterWaitMs(res.headers()["retry-after"]),
      RATE_LIMIT_WAIT_MS - waitedMs,
    );
    await waitOutRateLimit(`429 from ${what}`, waitMs, sleep);
    waitedMs += waitMs;
    res = await send();
  }
  return res;
}

/** The `APIRequestContext` methods that send a request. */
const SEND_METHODS = new Set(["fetch", "get", "post", "put", "patch", "delete", "head"]);

type SendMethod = (
  urlOrRequest: string | { url(): string; method(): string },
  options?: { method?: string },
) => Promise<RateLimitedResponse>;

/**
 * `request` with each send (`get`, `post`, `put`, `patch`, `delete`, `head`, `fetch`) going
 * through `sendWithRateLimitRetry`; every other member (`dispose`, `storageState`) is its own.
 */
export function withRateLimitRetry<T extends object>(
  request: T,
  options: RateLimitOptions = {},
): T {
  return new Proxy(request, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop);
      if (typeof value !== "function") return value;
      if (typeof prop !== "string" || !SEND_METHODS.has(prop)) return value.bind(target);
      const send = value as SendMethod;
      return (...[urlOrRequest, init]: Parameters<SendMethod>) => {
        const url = typeof urlOrRequest === "string" ? urlOrRequest : urlOrRequest.url();
        const method =
          prop !== "fetch"
            ? prop
            : (init?.method ?? (typeof urlOrRequest === "string" ? "GET" : urlOrRequest.method()));
        return sendWithRateLimitRetry(
          `${method.toUpperCase()} ${url}`,
          () => send.call(target, urlOrRequest, init),
          options,
        );
      };
    },
  });
}

/**
 * Playwright's `test`, with a `request` fixture that waits out a 429 on every send
 * (`withRateLimitRetry`) and a test timeout one `RATE_LIMIT_WAIT_MS` longer to cover the wait.
 * The authed specs that call the API import `test` and `expect` from here.
 */
export const test = base.extend({
  request: async ({ request }, use, testInfo) => {
    if (testInfo.timeout > 0) testInfo.setTimeout(testInfo.timeout + RATE_LIMIT_WAIT_MS);
    await use(withRateLimitRetry(request));
  },
});

export { expect };

/**
 * Runs a browser flow, and runs it once more when it failed after any of the app's API calls
 * answered 429, the page's own calls included (the dashboard's profile check, whose 429 shows the
 * onboarding wizard instead of the page). A page load needs about 8 requests and Retry-After
 * frees one slot, so before the second run the page waits a whole `RATE_LIMIT_WAIT_MS` on
 * about:blank, where nothing polls: every request sent before it has then left the window. A
 * failure with no 429 behind it is thrown at once, and so is a second failure.
 */
export async function retryOnceAfterRateLimit(
  page: RateLimitPage,
  flow: () => Promise<void>,
  { sleep = sleepFor }: RateLimitOptions = {},
): Promise<void> {
  const limited = new Set<string>();
  const record = (res: PageResponse) => {
    const { pathname } = new URL(res.url());
    if (res.status() === 429 && pathname.startsWith("/api/")) {
      limited.add(`${res.request().method()} ${pathname}`);
    }
  };
  page.on("response", record);
  try {
    await flow();
    return;
  } catch (err) {
    if (limited.size === 0) throw err;
  } finally {
    page.off("response", record);
  }
  await page.goto("about:blank");
  await waitOutRateLimit(`429 from ${[...limited].join(", ")}`, RATE_LIMIT_WAIT_MS, sleep);
  await flow();
}
